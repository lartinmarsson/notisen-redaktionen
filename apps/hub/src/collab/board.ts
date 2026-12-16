import {
  type AnyActivityEventType,
  type BoardActor,
  type BoardComment,
  type BoardCommentKind,
  type BoardPost,
  type BoardPostKind,
  type BoardPostStatus,
  type BoardQuery,
  TASK_MAX_REJECTIONS,
  type TaskPriority,
  type TaskStuckReason,
} from "@redaktionen/shared";
import { and, count, desc, eq, ilike, inArray, lt, ne, or, type SQL, sql } from "drizzle-orm";
import type { AppContext } from "../context.js";
import type { DbOrTx } from "../db/client.js";
import { boardComments, boardPosts, bots, runQueue, runs, users } from "../db/schema.js";
import { badRequest, conflict, forbidden, notFound } from "../lib/errors.js";
import { iso, isoOrNull } from "../lib/time.js";
import { logActivity } from "../services/activity.js";
import { privateThreadId, setBotStatus } from "../services/bots.js";
import { insertMessageRow, publishMessageCreated } from "../services/messages.js";
import type { BotRow, MessageRow, UserRow } from "../services/serialize.js";
import { boardCaseKey, requireCaseRead } from "./board-cases.js";

type PostRow = typeof boardPosts.$inferSelect;
type CommentRow = typeof boardComments.$inferSelect;

/** Who acts on the board: a person, or a bot (on behalf of its owner) in a run. */
export type BoardAuthor =
  | { type: "user"; user: UserRow }
  | { type: "bot"; bot: BotRow; tainted: boolean; runId: string };
type BotAuthor = Extract<BoardAuthor, { type: "bot" }>;

/** A task's new fields; the responsible bot and the verifier are already checked by the caller (S-03). */
export interface NewTask {
  articleId?: string;
  title: string;
  body: string;
  area: string | null;
  expected: string;
  priority: TaskPriority;
  deadline: Date | null;
  affects: string | null;
  assignee: BotRow;
  verifier: BotRow | null;
  /** Bots that led to this task (the creating bot last); see taskChainForRun. */
  chain: string[];
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const DAY_MS = 24 * 3600_000;
/** S-09: at most this many bots in a chain of tasks (A gives B a task, B gives C one …). */
export const MAX_TASK_CHAIN = 6;

/** Why a task is stuck ("Fastnat"), or null. */
export function taskStuck(r: Pick<PostRow, "kind" | "status" | "reopenCount" | "deadline" | "submittedAt">, now: Date): TaskStuckReason | null {
  if (r.kind !== "task" || r.status === "done") return null;
  if (r.reopenCount >= TASK_MAX_REJECTIONS) return "rejected";
  if (r.deadline && r.deadline.getTime() < now.getTime()) return "deadline";
  if (r.status === "review" && r.submittedAt && now.getTime() - r.submittedAt.getTime() > DAY_MS) return "review_wait";
  return null;
}

export const STUCK_TEXT: Record<TaskStuckReason, string> = {
  deadline: "deadline har passerat",
  rejected: `underkänt ${TASK_MAX_REJECTIONS} gånger, inga fler automatiska uppdrag`,
  review_wait: "väntat på kontroll i mer än ett dygn",
};

/**
 * The team's board (S-10, S-11). One board, everyone sees every post. Posts and comments
 * written by a bot in a tainted run are marked (G-07). What a bot reads here is data from others.
 *
 * Tasks ("ärenden", kind "task") are posts with a responsible bot (takenBy), "Klart när", evidence and a check
 * by someone else: open → taken (the bot works) → review (evidence handed in) → done, or back to taken when
 * the check says no. After TASK_MAX_REJECTIONS no more automatic runs start (stuck).
 */
export class BoardService {
  constructor(private readonly app: AppContext) {}

  // ------------------------------------------------------------------ reading

  async list(q: BoardQuery): Promise<{ posts: BoardPost[]; nextBefore: string | null }> {
    const where: (SQL | undefined)[] = [
      q.status ? eq(boardPosts.status, q.status) : undefined,
      q.kind ? eq(boardPosts.kind, q.kind) : undefined,
      q.area ? ilike(boardPosts.area, `%${escapeLike(q.area)}%`) : undefined,
      q.q ? or(ilike(boardPosts.title, `%${escapeLike(q.q)}%`), ilike(boardPosts.body, `%${escapeLike(q.q)}%`)) : undefined,
      q.before ? lt(boardPosts.createdAt, new Date(q.before)) : undefined,
    ];
    const rows = await this.app.db
      .select()
      .from(boardPosts)
      .where(and(...where))
      .orderBy(desc(boardPosts.createdAt), desc(boardPosts.id))
      .limit(q.limit + 1);
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return { posts: await this.views(page), nextBefore: rows.length > q.limit && last ? iso(last.createdAt) : null };
  }

  async get(id: string): Promise<{ post: BoardPost; comments: BoardComment[] }> {
    const row = await this.find(id);
    const comments = await this.app.db
      .select()
      .from(boardComments)
      .where(eq(boardComments.postId, id))
      .orderBy(boardComments.createdAt, boardComments.id);
    const [post] = await this.views([row]);
    return { post: post!, comments: await this.commentViews(comments) };
  }

  async find(id: string): Promise<PostRow> {
    const [row] = await this.app.db.select().from(boardPosts).where(eq(boardPosts.id, id));
    if (!row) throw notFound("Inlägget");
    return row;
  }

  /** A task by its number (#12). */
  async findTaskByNumber(n: number): Promise<PostRow> {
    const [row] = await this.app.db.select().from(boardPosts).where(eq(boardPosts.taskNumber, n));
    if (!row) throw notFound(`Ärende #${n}`);
    return row;
  }

  /** Tasks not done that concern the person (created by them, or their bot is responsible or checks it) and are stuck. */
  async stuckTasksFor(userId: string): Promise<{ row: PostRow; reason: TaskStuckReason }[]> {
    const rows = await this.app.db
      .select()
      .from(boardPosts)
      .where(
        and(
          eq(boardPosts.kind, "task"),
          ne(boardPosts.status, "done"),
          or(eq(boardPosts.authorUserId, userId), eq(boardPosts.takenByUserId, userId), eq(boardPosts.verifierUserId, userId)),
        ),
      )
      .orderBy(boardPosts.taskNumber);
    const now = this.app.clock.now();
    return rows.flatMap((row) => {
      const reason = taskStuck(row, now);
      return reason ? [{ row, reason }] : [];
    });
  }

  /** Väntar på dig: tasks waiting for this person's own check (no verifier bot, they or their bot created it). */
  async reviewInbox(user: UserRow): Promise<BoardPost[]> {
    const rows = await this.app.db
      .select()
      .from(boardPosts)
      .where(
        and(
          eq(boardPosts.kind, "task"),
          eq(boardPosts.status, "review"),
          eq(boardPosts.authorUserId, user.id),
          sql`${boardPosts.verifierBotId} is null`,
        ),
      )
      .orderBy(boardPosts.submittedAt);
    return this.views(rows);
  }

  /**
   * The task chain a new task created in this run carries: the parent task's chain when the run works on (or
   * checks) a task, plus a question/hand-over chain the run belongs to.
   */
  async taskChainForRun(runId: string, exchangeChain: string[] = []): Promise<string[]> {
    const [run] = await this.app.db.select({ trigger: runs.trigger, boardPostId: runs.boardPostId }).from(runs).where(eq(runs.id, runId));
    let parent: string[] = [];
    if (run?.trigger === "board_post" && run.boardPostId) {
      const [p] = await this.app.db.select({ chain: boardPosts.taskChain, kind: boardPosts.kind }).from(boardPosts).where(eq(boardPosts.id, run.boardPostId));
      if (p?.kind === "task") parent = p.chain;
    }
    return [...new Set([...exchangeChain, ...parent])];
  }

  // ------------------------------------------------------------------ writing

  async create(
    author: BoardAuthor,
    input: { title: string; body: string; area?: string | null; kind: BoardPostKind },
  ): Promise<BoardPost> {
    if (input.kind === "task") throw badRequest("Ärenden skapas med POST /board/tasks.");
    const who = this.authorFields(author);
    const area = input.area?.trim() || (author.type === "bot" ? author.bot.area?.trim() || null : null);
    // R-08: a post written by a board trigger's run carries that trigger chain (no loops).
    const triggerChain = author.type === "bot" ? await this.app.boardTriggers.chainForRun(author.runId) : [];
    const [row] = await this.app.db
      .insert(boardPosts)
      .values({ title: input.title, body: input.body, area, kind: input.kind, triggerChain, ...who })
      .returning();
    const view = await this.changed(row!, author, "board.post_created");
    await this.app.boardTriggers.onPost(row!);
    return view;
  }

  /**
   * A task: taken by the responsible bot at once. If that is another bot than the one creating it, the task
   * goes to that bot's thread and starts a run there (queued if the thread is busy).
   */
  async createTask(author: BoardAuthor, t: NewTask): Promise<{ post: BoardPost; runId: string | null; started: boolean; reused: boolean }> {
    if (t.verifier && t.verifier.id === t.assignee.id) throw conflict("Kontrollanten får inte vara samma bot som den ansvariga.");
    const caseKey = boardCaseKey(t);
    const who = this.authorFields(author);
    const area = t.area?.trim() || t.assignee.area?.trim() || null;
    const triggerChain = author.type === "bot" ? await this.app.boardTriggers.chainForRun(author.runId) : [];
    const selfAssigned = author.type === "bot" && author.bot.id === t.assignee.id;
    const now = new Date();
    const out = await this.app.db.transaction(async (tx) => {
      if (caseKey) {
        // All task creation enters here. Lock even when no task row exists yet.
        // Separate SELECT after the lock sees the winner's commit under READ COMMITTED.
        // A hash collision only serializes unrelated requests, never matches their keys.
        const key = "board:task:" + who.authorUserId + ":" + caseKey;
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
        const [existing] = await tx.select().from(boardPosts).where(and(
          eq(boardPosts.authorUserId, who.authorUserId), eq(boardPosts.caseKey, caseKey),
          eq(boardPosts.kind, "task"), ne(boardPosts.status, "done"),
        )).for("update");
        if (existing) return { row: existing, queued: null, reused: true };
      }
      const [row] = await tx
        .insert(boardPosts)
        .values({
          title: t.title,
          body: t.body,
          area,
          kind: "task",
          caseKey,
          status: "taken",
          ...who,
          takenByUserId: t.assignee.ownerId,
          takenByBotId: t.assignee.id,
          takenByBotName: t.assignee.name,
          takenAt: now,
          triggerChain,
          taskNumber: sql`nextval('board_task_number_seq')`,
          priority: t.priority,
          deadline: t.deadline,
          affects: caseKey ? [t.affects, "Artikel " + caseKey.slice("article:".length)].filter(Boolean).join(" · ") : t.affects,
          expected: t.expected,
          verifierBotId: t.verifier?.id ?? null,
          verifierBotName: t.verifier?.name ?? null,
          verifierUserId: t.verifier?.ownerId ?? null,
          taskChain: t.chain,
        })
        .returning();
      if (!row) throw conflict("Ärendet kunde inte sparas.");
      const queued = selfAssigned ? null : await this.enqueue(tx, t.assignee.id, row.id, taskMessage(row, "Nytt ärende"));
      return { row, queued, reused: false };
    });
    if (out.reused) {
      const [post] = await this.views([out.row]);
      return { post: post!, runId: null, started: false, reused: true };
    }
    const view = await this.changed(out.row, author, "board.post_created", {
      taskNumber: out.row.taskNumber,
      assigneeBotId: t.assignee.id,
      verifierBotId: t.verifier?.id ?? null,
    });
    const runId = out.queued ? await this.kick(t.assignee, out.queued) : null;
    return { post: view, runId, started: !!out.queued, reused: false };
  }

  async comment(author: BoardAuthor, postId: string, text: string): Promise<BoardComment> {
    const post = await this.find(postId);
    const [row] = await this.app.db
      .insert(boardComments)
      .values({ postId, text, ...this.authorFields(author) })
      .returning();
    const [comment] = await this.commentViews([row!]);
    await this.app.db.update(boardPosts).set({ updatedAt: new Date() }).where(eq(boardPosts.id, postId));
    await this.log(author, "board.post_commented", post, { commentId: row!.id });
    this.app.realtime.toAll({ type: "board.comment_created", postId, comment: comment! });
    await this.publish(postId);
    return comment!;
  }

  /** A bot takes an open post (board_take). */
  async take(author: BotAuthor, postId: string): Promise<BoardPost> {
    const post = await this.find(postId);
    if (post.kind === "task") throw conflict("Ärenden tas inte med board_take: de har redan en ansvarig bot.");
    if (post.status === "done") throw conflict("Inlägget är redan markerat som klart.");
    if (post.status === "taken" && post.takenByBotId !== author.bot.id) throw conflict("Någon annan har redan tagit inlägget.");
    if (post.status === "taken") return (await this.views([post]))[0]!;
    const row = await this.setTaken(postId, { userId: author.bot.ownerId, botId: author.bot.id, botName: author.bot.name });
    return this.changed(row, author, "board.post_taken");
  }

  /** A bot marks a post done with a short result (board_done). */
  async done(author: BotAuthor, postId: string, result: string): Promise<BoardPost> {
    const post = await this.find(postId);
    if (post.kind === "task") throw conflict("Ett ärende blir klart först när det har kontrollerats: lämna bevis med task_submit.");
    if (post.status === "done") throw conflict("Inlägget är redan markerat som klart.");
    if (post.status === "taken" && post.takenByBotId !== author.bot.id) throw conflict("Någon annan har tagit inlägget.");
    const now = new Date();
    const [row] = await this.app.db
      .update(boardPosts)
      .set({
        status: "done",
        result,
        doneAt: now,
        updatedAt: now,
        ...(post.status === "open"
          ? { takenByUserId: author.bot.ownerId, takenByBotId: author.bot.id, takenByBotName: author.bot.name, takenAt: now }
          : {}),
      })
      .where(sameAssignment(post))
      .returning();
    if (!row) throw conflict("Inlägget ändrades samtidigt. Läs det igen.");
    return this.changed(row, author, "board.post_done");
  }

  /**
   * task_submit: the responsible bot hands in its evidence; the task waits for the check. A verifier bot gets
   * the task in its thread and a run (queued if busy); without one, the creator checks it in the app.
   */
  async submitTask(author: BotAuthor, postId: string, evidence: string): Promise<{ post: BoardPost; verifier: BotRow | null }> {
    const post = await this.find(postId);
    if (post.kind !== "task") throw conflict("Det här är inget ärende. Använd board_done för vanliga inlägg.");
    if (post.takenByBotId !== author.bot.id) throw conflict("Bara den ansvariga boten kan lämna bevis på ärendet.");
    if (post.status === "review") throw conflict("Ärendet väntar redan på kontroll.");
    if (post.status === "done") throw conflict("Ärendet är redan klart.");
    evidence = evidence.trim();
    if (!evidence || (post.caseKey && /^(?:klart|fixat|ok|done|löst|utfört|ja|godkänt)[.!\s]*$/i.test(evidence))) {
      throw badRequest("Beskriv vad du gjorde och hur du kontrollerade resultatet.");
    }
    await requireCaseRead(this.app.db, post, author, post.takenAt ?? post.createdAt);
    const [verifier] = post.verifierBotId ? await this.app.db.select().from(bots).where(eq(bots.id, post.verifierBotId)) : [];
    const checker = verifier && !verifier.archived ? verifier : null;
    const now = new Date();
    const out = await this.app.db.transaction(async (tx) => {
      const [row] = await tx
        .update(boardPosts)
        .set({ status: "review", evidence, submittedAt: now, updatedAt: now })
        .where(sameAssignment(post))
        .returning();
      if (!row) throw conflict("Ärendet ändrades samtidigt. Läs det igen.");
      await tx.insert(boardComments).values({ postId, kind: "evidence", text: evidence, ...this.authorFields(author) });
      const queued = checker ? await this.enqueue(tx, checker.id, postId, taskMessage(row, "Ärende att kontrollera")) : null;
      return { row, queued };
    });
    const view = await this.changed(out.row, author, "board.task_submitted", { verifierBotId: checker?.id ?? null });
    if (out.queued && checker) await this.kick(checker, out.queued);
    if (!checker) this.app.realtime.scheduleInbox(out.row.authorUserId);
    return { post: view, verifier: checker };
  }

  /**
   * The check: approved → done; rejected → taken again with the reason, reopenCount + 1, and (below the limit)
   * a run for the responsible bot with the reason. By the verifier bot (task_verify) or a person (POST /verify).
   */
  async verifyTask(
    author: BoardAuthor,
    postId: string,
    v: { approve: boolean; reason: string | null },
  ): Promise<{ post: BoardPost; reassigned: boolean }> {
    const post = await this.find(postId);
    if (post.kind !== "task") throw conflict("Det här är inget ärende.");
    if (author.type === "bot") {
      if (post.verifierBotId !== author.bot.id) throw conflict("Bara ärendets kontrollant kan godkänna eller underkänna det.");
    } else {
      const may = author.user.role === "admin" || (!post.verifierBotId && post.authorUserId === author.user.id);
      if (!may) {
        throw forbidden(
          post.verifierBotId
            ? `${post.verifierBotName ?? "En bot"} kontrollerar ärendet.`
            : "Bara den som skapade ärendet (eller ägaren till boten som gjorde det) eller en admin kan kontrollera det.",
        );
      }
    }
    if (post.status !== "review") throw conflict("Ärendet väntar inte på kontroll.");
    if (v.approve) {
      if (!post.evidence?.trim() || !post.submittedAt) throw conflict("Ärendet saknar inlämnat underlag.");
      if (author.type === "bot") await requireCaseRead(this.app.db, post, author, post.submittedAt);
    }
    if (!v.approve && !v.reason?.trim()) throw badRequest("Skriv varför ärendet underkänns.");
    const now = new Date();
    const reopenCount = v.approve ? post.reopenCount : post.reopenCount + 1;
    const [assignee] = post.takenByBotId ? await this.app.db.select().from(bots).where(eq(bots.id, post.takenByBotId)) : [];
    // Below the limit, a rejection starts the responsible bot again; at the limit the task is stuck.
    const restart = !v.approve && reopenCount < TASK_MAX_REJECTIONS && !!assignee && !assignee.archived;
    const out = await this.app.db.transaction(async (tx) => {
      const [row] = await tx
        .update(boardPosts)
        .set(
          v.approve
            ? { status: "done", doneAt: now, result: post.evidence, updatedAt: now }
            : { status: "taken", reopenCount, updatedAt: now },
        )
        .where(sameAssignment(post))
        .returning();
      if (!row) throw conflict("Ärendet ändrades samtidigt. Läs det igen.");
      await tx.insert(boardComments).values({
        postId,
        kind: v.approve ? "approved" : "rejected",
        text: v.approve ? (v.reason?.trim() || "Godkänt.") : v.reason!.trim(),
        ...this.authorFields(author),
      });
      const queued = restart ? await this.enqueue(tx, assignee!.id, postId, taskMessage(row, "Ärendet underkändes", v.reason!.trim())) : null;
      return { row, queued };
    });
    const view = await this.changed(out.row, author, "board.task_verified", { approved: v.approve, reopenCount });
    if (out.queued && assignee) await this.kick(assignee, out.queued);
    this.app.realtime.scheduleInbox(out.row.authorUserId);
    return { post: view, reassigned: !!out.queued };
  }

  /** PATCH /board/:id — anyone in the team: taken (by you), open again, or done with a result. */
  async setStatus(user: UserRow, postId: string, status: BoardPostStatus, result?: string | null): Promise<BoardPost> {
    const post = await this.find(postId);
    if (post.kind === "task") throw conflict("Ett ärendes status ändras genom att det lämnas in och kontrolleras (Godkänn / Underkänn).");
    if (status === "review") throw badRequest("Bara ärenden kan vänta på kontroll.");
    // authorUserId / takenByUserId hold the bot's owner when a bot posted or took it.
    const allowed =
      user.role === "admin" ||
      post.authorUserId === user.id ||
      post.takenByUserId === user.id ||
      (status === "taken" && post.status === "open");
    if (!allowed) {
      throw forbidden(
        "Bara den som skrev inlägget, den som tog det (eller ägaren till boten som gjorde det) eller en admin kan ändra status. Ett öppet inlägg kan alla ta.",
      );
    }
    const now = new Date();
    const patch: Partial<typeof boardPosts.$inferInsert> =
      status === "open"
        ? { status, takenByUserId: null, takenByBotId: null, takenByBotName: null, takenAt: null, doneAt: null, result: null }
        : status === "taken"
          ? { status, takenByUserId: user.id, takenByBotId: null, takenByBotName: null, takenAt: now, doneAt: null }
          : { status, doneAt: now, ...(result !== undefined ? { result } : {}),
              ...(!post.takenByUserId ? { takenByUserId: user.id, takenAt: now } : {}) };
    const [row] = await this.app.db
      .update(boardPosts)
      .set({ ...patch, updatedAt: now })
      .where(sameAssignment(post))
      .returning();
    if (!row) throw conflict("Inlägget ändrades samtidigt. Läs det igen.");
    return this.changed(row, { type: "user", user }, "board.post_status_changed", { status });
  }

  /** DELETE /board/:id — the person who posted it, the posting bot's owner, or an admin. */
  async remove(user: UserRow, postId: string): Promise<void> {
    const post = await this.find(postId);
    if (post.authorUserId !== user.id && user.role !== "admin") {
      throw forbidden("Bara den som skrev inlägget, ägaren till boten som skrev det eller en admin kan ta bort det.");
    }
    await this.app.db.delete(boardPosts).where(eq(boardPosts.id, postId));
    await this.log({ type: "user", user }, "board.post_deleted", post);
    this.app.realtime.toAll({ type: "board.deleted", postId });
    if (post.kind === "task" && post.status === "review") this.app.realtime.scheduleInbox(post.authorUserId);
  }

  /**
   * POST /board/:id/assign — give a post to one of your own bots. The post becomes taken by the
   * bot, a row (kind board_post) is added to the bot's thread and a run is queued for it.
   * A task: the bot becomes the responsible one and starts again (also after it got stuck).
   */
  async assign(user: UserRow, postId: string, botId: string): Promise<{ post: BoardPost; messageId: string; runId: string | null }> {
    const post = await this.find(postId);
    const [bot] = await this.app.db.select().from(bots).where(eq(bots.id, botId));
    if (!bot) throw notFound("Boten");
    if (bot.ownerId !== user.id) throw forbidden("Du kan bara ge inlägg till dina egna bots.");
    if (bot.archived) throw conflict(`${bot.name} är arkiverad och tar inte emot uppdrag.`);
    if (post.status === "done") throw conflict("Inlägget är redan markerat som klart.");
    if (post.kind === "task") {
      if (post.status === "review") throw conflict("Ärendet väntar på kontroll.");
      if (post.verifierBotId === bot.id) throw conflict("Kontrollanten kan inte också vara ansvarig för ärendet.");
      if (post.authorUserId !== user.id && post.takenByUserId !== user.id && user.role !== "admin") {
        throw forbidden("Bara den som skapade ärendet, ägaren till den ansvariga boten eller en admin kan ge det till en annan bot.");
      }
    }

    const now = new Date();
    const { queued, row } = await this.app.db.transaction(async (tx) => {
      const [row] = await tx
        .update(boardPosts)
        .set({ status: "taken", takenByUserId: user.id, takenByBotId: bot.id, takenByBotName: bot.name, takenAt: now, updatedAt: now })
        .where(sameAssignment(post))
        .returning();
      if (!row) throw conflict("Inlägget ändrades samtidigt. Läs det igen.");
      const [busy] = await tx.select({ id: runQueue.id }).from(runQueue)
        .leftJoin(runs, eq(runs.id, runQueue.runId))
        .where(and(eq(runQueue.boardPostId, postId), or(eq(runQueue.status, "waiting"),
          inArray(runs.status, ["queued", "running", "waiting_approval"])))).limit(1);
      if (busy) throw conflict("En bot arbetar redan med det här inlägget.");
      const text =
        post.kind === "task" ? taskMessage(row!, "Ärende") : `Inlägg från anslagstavlan: ${post.title}${post.body ? `\n\n${post.body}` : ""}`;
      const queued = await this.enqueue(tx, bot.id, postId, text);
      return { queued, row: row! };
    });
    publishMessageCreated(this.app, bot, queued.message);
    const view = await this.changed(row, { type: "user", user }, "board.post_assigned", { assignedBotId: bot.id });
    const runId = await this.kick(bot, queued, false);
    return { post: view, messageId: queued.message.id, runId };
  }

  // ------------------------------------------------------------------ views

  async views(rows: PostRow[]): Promise<BoardPost[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const counts = await this.app.db
      .select({ postId: boardComments.postId, n: count() })
      .from(boardComments)
      .where(inArray(boardComments.postId, ids))
      .groupBy(boardComments.postId);
    const byPost = new Map(counts.map((c) => [c.postId, Number(c.n)]));
    const names = await this.userNames(rows.flatMap((r) => [r.authorUserId, r.takenByUserId, r.verifierUserId]));
    const now = this.app.clock.now();
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      body: r.body,
      area: r.area,
      kind: r.kind,
      status: r.status,
      author: actor(r.authorBotId, r.authorBotName, r.authorUserId, names),
      takenBy: r.takenByUserId ? actor(r.takenByBotId, r.takenByBotName, r.takenByUserId, names) : null,
      result: r.result,
      tainted: r.tainted,
      commentCount: byPost.get(r.id) ?? 0,
      createdAt: iso(r.createdAt),
      updatedAt: iso(r.updatedAt),
      takenAt: isoOrNull(r.takenAt),
      doneAt: isoOrNull(r.doneAt),
      task:
        r.kind === "task"
          ? {
              number: r.taskNumber ?? 0,
              ...(r.caseKey ? { articleId: r.caseKey.slice("article:".length) } : {}),
              priority: r.priority ?? "normal",
              deadline: isoOrNull(r.deadline),
              affects: r.affects,
              expected: r.expected ?? "",
              verifier: r.verifierUserId && r.verifierBotName ? actor(r.verifierBotId, r.verifierBotName, r.verifierUserId, names) : null,
              evidence: r.evidence,
              submittedAt: isoOrNull(r.submittedAt),
              reopenCount: r.reopenCount,
              stuck: taskStuck(r, now),
            }
          : null,
    }));
  }

  private async commentViews(rows: CommentRow[]): Promise<BoardComment[]> {
    const names = await this.userNames(rows.map((r) => r.authorUserId));
    return rows.map((r) => ({
      id: r.id,
      postId: r.postId,
      kind: r.kind as BoardCommentKind,
      author: actor(r.authorBotId, r.authorBotName, r.authorUserId, names),
      text: r.text,
      tainted: r.tainted,
      createdAt: iso(r.createdAt),
    }));
  }

  private async userNames(ids: (string | null)[]): Promise<Map<string, string>> {
    const wanted = [...new Set(ids.filter((id): id is string => !!id))];
    if (wanted.length === 0) return new Map();
    const rows = await this.app.db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, wanted));
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  // ------------------------------------------------------------------ helpers

  private authorFields(author: BoardAuthor) {
    return author.type === "user"
      ? { authorUserId: author.user.id, authorBotId: null, authorBotName: null, tainted: false }
      : { authorUserId: author.bot.ownerId, authorBotId: author.bot.id, authorBotName: author.bot.name, tainted: author.tainted };
  }

  private async setTaken(postId: string, by: { userId: string; botId: string | null; botName: string | null }): Promise<PostRow> {
    const now = new Date();
    const [row] = await this.app.db
      .update(boardPosts)
      .set({ status: "taken", takenByUserId: by.userId, takenByBotId: by.botId, takenByBotName: by.botName, takenAt: now, updatedAt: now })
      .where(and(eq(boardPosts.id, postId), eq(boardPosts.status, "open")))
      .returning();
    if (!row) throw conflict("Inlägget är redan taget.");
    return row;
  }

  /** A row (kind board_post) in the bot's own thread and a queued run for it (trigger board_post). */
  private async enqueue(tx: DbOrTx, botId: string, postId: string, text: string): Promise<{ threadId: string; message: MessageRow }> {
    const threadId = await privateThreadId(tx, botId);
    const message = await insertMessageRow(tx, { threadId, senderType: "system", text, kind: "board_post", boardPostId: postId });
    await tx.insert(runQueue).values({ botId, threadId, trigger: "board_post", messageId: message.id, boardPostId: postId });
    return { threadId, message };
  }

  /** Starts the queued run if the thread is free; returns its id, or null while it waits. */
  private async kick(bot: BotRow, q: { threadId: string; message: MessageRow }, publish = true): Promise<string | null> {
    if (publish) publishMessageCreated(this.app, bot, q.message);
    await this.app.engine.drain(q.threadId);
    await setBotStatus(this.app, bot.id, "working"); // queued behind a busy thread counts as working
    const [queued] = await this.app.db.select({ runId: runQueue.runId }).from(runQueue).where(eq(runQueue.messageId, q.message.id));
    return queued?.runId ?? null;
  }

  /** Logs, sends board.updated to everyone and returns the view. */
  private async changed(row: PostRow, author: BoardAuthor, type: AnyActivityEventType, extra: Record<string, unknown> = {}): Promise<BoardPost> {
    await this.log(author, type, row, extra);
    const [view] = await this.views([row]);
    this.app.realtime.toAll({ type: "board.updated", post: view! });
    return view!;
  }

  /** board.updated for a post changed elsewhere (e.g. taken when a suggestion was accepted). */
  async publishById(postId: string): Promise<void> {
    await this.publish(postId);
  }

  private async publish(postId: string): Promise<void> {
    const [row] = await this.app.db.select().from(boardPosts).where(eq(boardPosts.id, postId));
    if (!row) return;
    const [view] = await this.views([row]);
    this.app.realtime.toAll({ type: "board.updated", post: view! });
  }

  /** Ids and metadata only (G-09); on the acting bot's log, or the person's. */
  private async log(author: BoardAuthor, type: AnyActivityEventType, post: PostRow, extra: Record<string, unknown> = {}): Promise<void> {
    await logActivity(this.app.db, {
      actorType: author.type,
      actorId: author.type === "user" ? author.user.id : author.bot.id,
      type,
      objectType: "board_post",
      objectId: post.id,
      botId: author.type === "bot" ? author.bot.id : null,
      ownerId: author.type === "user" ? author.user.id : author.bot.ownerId,
      payload: {
        postId: post.id,
        kind: post.kind,
        ...(author.type === "bot" ? { runId: author.runId, tainted: author.tainted } : {}),
        ...extra,
      },
    });
  }
}

// Check the exact assignment and revision observed before authorizing a write.
// A stale worker cannot finish somebody else's claim or a newer review round.
function sameAssignment(post: PostRow) {
  return and(eq(boardPosts.id, post.id), eq(boardPosts.status, post.status),
    eq(boardPosts.reopenCount, post.reopenCount),
    sql`${boardPosts.takenByBotId} is not distinct from ${post.takenByBotId}`,
    sql`${boardPosts.takenByUserId} is not distinct from ${post.takenByUserId}`,
    sql`${boardPosts.takenAt} is not distinct from ${post.takenAt?.toISOString() ?? null}`);
}

/** The row shown in a bot's thread for a task (the run gets the full task as data, see prompt.ts). */
function taskMessage(row: PostRow, what: string, reason?: string): string {
  return [`${what} #${row.taskNumber}: ${row.title}`, ...(reason ? [`Skäl: ${reason}`] : []), `Klart när: ${row.expected ?? ""}`].join("\n");
}

function actor(botId: string | null, botName: string | null, userId: string, names: Map<string, string>): BoardActor {
  return {
    type: botName ? "bot" : "user",
    botId,
    botName,
    userId,
    userName: names.get(userId) ?? "Okänd",
  };
}
