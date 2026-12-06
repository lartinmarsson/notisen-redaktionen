import type {
  AnyActivityEventType,
  BoardActor,
  BoardComment,
  BoardPost,
  BoardPostKind,
  BoardPostStatus,
  BoardQuery,
} from "@redaktionen/shared";
import { and, count, desc, eq, ilike, inArray, lt, or, type SQL } from "drizzle-orm";
import type { AppContext } from "../context.js";
import { boardComments, boardPosts, bots, runQueue, users } from "../db/schema.js";
import { conflict, forbidden, notFound } from "../lib/errors.js";
import { iso, isoOrNull } from "../lib/time.js";
import { logActivity } from "../services/activity.js";
import { privateThreadId, setBotStatus } from "../services/bots.js";
import { insertMessageRow, publishMessageCreated } from "../services/messages.js";
import type { BotRow, UserRow } from "../services/serialize.js";

type PostRow = typeof boardPosts.$inferSelect;
type CommentRow = typeof boardComments.$inferSelect;

/** Who acts on the board: a person, or a bot (on behalf of its owner) in a run. */
export type BoardAuthor =
  | { type: "user"; user: UserRow }
  | { type: "bot"; bot: BotRow; tainted: boolean; runId: string };

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * The team's board (S-10, S-11). One board, everyone sees every post. Posts and comments
 * written by a bot in a tainted run are marked (G-07). What a bot reads here is data from others.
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

  // ------------------------------------------------------------------ writing

  async create(
    author: BoardAuthor,
    input: { title: string; body: string; area?: string | null; kind: BoardPostKind },
  ): Promise<BoardPost> {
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
  async take(author: Extract<BoardAuthor, { type: "bot" }>, postId: string): Promise<BoardPost> {
    const post = await this.find(postId);
    if (post.status === "done") throw conflict("Inlägget är redan markerat som klart.");
    if (post.status === "taken" && post.takenByBotId !== author.bot.id) throw conflict("Någon annan har redan tagit inlägget.");
    const row = await this.setTaken(postId, { userId: author.bot.ownerId, botId: author.bot.id, botName: author.bot.name });
    return this.changed(row, author, "board.post_taken");
  }

  /** A bot marks a post done with a short result (board_done). */
  async done(author: Extract<BoardAuthor, { type: "bot" }>, postId: string, result: string): Promise<BoardPost> {
    const post = await this.find(postId);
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
      .where(eq(boardPosts.id, postId))
      .returning();
    return this.changed(row!, author, "board.post_done");
  }

  /** PATCH /board/:id — anyone in the team: taken (by you), open again, or done with a result. */
  async setStatus(user: UserRow, postId: string, status: BoardPostStatus, result?: string | null): Promise<BoardPost> {
    const post = await this.find(postId);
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
          : { status, doneAt: now, ...(result !== undefined ? { result } : {}) };
    const [row] = await this.app.db
      .update(boardPosts)
      .set({ ...patch, updatedAt: now })
      .where(eq(boardPosts.id, postId))
      .returning();
    // Done without anyone having taken it: the person who closed it.
    let out = row!;
    if (status === "done" && !out.takenByUserId) {
      [out] = await this.app.db
        .update(boardPosts)
        .set({ takenByUserId: user.id, takenAt: now })
        .where(eq(boardPosts.id, postId))
        .returning() as [PostRow];
    }
    return this.changed(out, { type: "user", user }, "board.post_status_changed", { status });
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
  }

  /**
   * POST /board/:id/assign — give a post to one of your own bots. The post becomes taken by the
   * bot, a row (kind board_post) is added to the bot's thread and a run is queued for it.
   */
  async assign(user: UserRow, postId: string, botId: string): Promise<{ post: BoardPost; messageId: string; runId: string | null }> {
    const post = await this.find(postId);
    const [bot] = await this.app.db.select().from(bots).where(eq(bots.id, botId));
    if (!bot) throw notFound("Boten");
    if (bot.ownerId !== user.id) throw forbidden("Du kan bara ge inlägg till dina egna bots.");
    if (bot.archived) throw conflict(`${bot.name} är arkiverad och tar inte emot uppdrag.`);
    if (post.status === "done") throw conflict("Inlägget är redan markerat som klart.");

    const threadId = await privateThreadId(this.app.db, bot.id);
    const now = new Date();
    const { message, row } = await this.app.db.transaction(async (tx) => {
      const [row] = await tx
        .update(boardPosts)
        .set({ status: "taken", takenByUserId: user.id, takenByBotId: bot.id, takenByBotName: bot.name, takenAt: now, updatedAt: now })
        .where(eq(boardPosts.id, postId))
        .returning();
      const message = await insertMessageRow(tx, {
        threadId,
        senderType: "system",
        text: `Inlägg från anslagstavlan: ${post.title}${post.body ? `\n\n${post.body}` : ""}`,
        kind: "board_post",
        boardPostId: postId,
      });
      await tx.insert(runQueue).values({ botId: bot.id, threadId, trigger: "board_post", messageId: message.id, boardPostId: postId });
      return { message, row: row! };
    });
    publishMessageCreated(this.app, bot, message);
    const view = await this.changed(row, { type: "user", user }, "board.post_assigned", { assignedBotId: bot.id });
    await this.app.engine.drain(threadId);
    await setBotStatus(this.app, bot.id, "working"); // queued behind a busy thread counts as working
    const [queued] = await this.app.db
      .select({ runId: runQueue.runId })
      .from(runQueue)
      .where(eq(runQueue.messageId, message.id));
    return { post: view, messageId: message.id, runId: queued?.runId ?? null };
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
    const names = await this.userNames(rows.flatMap((r) => [r.authorUserId, r.takenByUserId]));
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
    }));
  }

  private async commentViews(rows: CommentRow[]): Promise<BoardComment[]> {
    const names = await this.userNames(rows.map((r) => r.authorUserId));
    return rows.map((r) => ({
      id: r.id,
      postId: r.postId,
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
      .where(eq(boardPosts.id, postId))
      .returning();
    return row!;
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

function actor(botId: string | null, botName: string | null, userId: string, names: Map<string, string>): BoardActor {
  return {
    type: botName ? "bot" : "user",
    botId,
    botName,
    userId,
    userName: names.get(userId) ?? "Okänd",
  };
}
