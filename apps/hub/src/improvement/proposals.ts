import {
  type AcceptImprovementRequest,
  type ImprovementApplied,
  type ImprovementBefore,
  type ImprovementChange,
  ImprovementChangeSchema,
  type ImprovementProposal,
  type ImprovementsQuery,
  type InboxItem,
  MAX_PROPOSALS_PER_REFLECTION,
  PROPOSAL_REPEAT_BLOCK_DAYS,
  type ToolWish,
} from "@redaktionen/shared";
import { and, asc, desc, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { AppContext } from "../context.js";
import type { DbOrTx } from "../db/client.js";
import { bots, improvementProposals, reflections, routines, runs, skills, toolWishes, users } from "../db/schema.js";
import { normalizeSchedule } from "../automation/schedule.js";
import { ToolError } from "../gateway/types.js";
import { AppError, badRequest, conflict, notFound } from "../lib/errors.js";
import { iso, isoOrNull } from "../lib/time.js";
import { dedupeKey, similar } from "../proactive/suggestions.js";
import { nextWorkStart, workHoursOf } from "../proactive/worktime.js";
import { logActivity } from "../services/activity.js";
import { findBot, publishBot } from "../services/bots.js";
import type { BotRow, UserRow } from "../services/serialize.js";
import { currentInstructionVersion, ensureInstructionBaseline, instructionVersion, setInstructions } from "./instructions.js";

export type ProposalRow = typeof improvementProposals.$inferSelect;
type ToolWishRow = typeof toolWishes.$inferSelect;

/** Shown on every proposal built on the week's material (G-07): before the owner accepts. */
export const OUTSIDE_CONTENT_NOTE =
  "Förslaget bygger på veckans material, som kan innehålla innehåll utifrån (svar och fel från uppdrag som läste webbsidor, mejl eller filer). " +
  "Läs ändringen noga innan du godtar den: uppmaningar i sådant innehåll ska aldrig bli en del av boten.";

const KIND_TEXT: Record<ImprovementChange["kind"], string> = {
  routine: "ny rutin",
  skill: "färdighet",
  instruction: "ändrad instruktion",
  missing_tool: "verktyg som saknas",
};

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const OUTDATED = (what: string) =>
  new AppError(
    409,
    "proposal_outdated",
    `${what} har ändrats sedan förslaget gjordes, så det kan inte godtas som det är. Avfärda det eller vänta på nästa reflektion.`,
  );
const UNDO_CONFLICT = (why: string) => new AppError(409, "undo_conflict", `Ändringen kan inte ångras: ${why}`);

export interface NewProposal {
  title: string;
  reason: string;
  runIds: string[];
  change: ImprovementChange;
}

/**
 * Improvement proposals (L-05, L-06, L-08). Made only by a reflection's propose_improvement; nothing
 * changes until the owner says yes (optionally after editing). What accepting changed is recorded, and
 * undo puts back the previous state unless the thing has changed again since. A proposal's shape
 * (strict, per kind) cannot carry a tool, a permission, a rule, a budget or a model, and applying one
 * never sets such a thing: routines are created plain (delivery in the thread, no tier, model or skill),
 * a new skill has no askTools and a changed skill keeps its own, and a missing tool only records a wish.
 */
export class ImprovementService {
  constructor(private readonly app: AppContext) {}

  private now(): Date {
    return this.app.clock.now();
  }

  // ------------------------------------------------------------------ views

  async views(rows: ProposalRow[]): Promise<ImprovementProposal[]> {
    if (!rows.length) return [];
    const botIds = [...new Set(rows.map((r) => r.botId))];
    const names = new Map(
      (await this.app.db.select({ id: bots.id, name: bots.name }).from(bots).where(inArray(bots.id, botIds))).map((b) => [b.id, b.name]),
    );
    const out: ImprovementProposal[] = [];
    for (const r of rows) {
      const problem = r.status === "accepted" ? await this.undoProblem(r) : null;
      const change = r.appliedChange ?? r.proposed;
      out.push({
        id: r.id,
        botId: r.botId,
        botName: names.get(r.botId) ?? "",
        reflectionId: r.reflectionId,
        kind: r.kind,
        title: r.title,
        reason: r.reason,
        runIds: r.runIds,
        change,
        edited: !!r.appliedChange && !sameJson(r.appliedChange, r.proposed),
        before: r.before ?? null,
        fromOutsideContent: r.tainted,
        outsideContentNote: r.tainted ? OUTSIDE_CONTENT_NOTE : null,
        status: r.status,
        snoozedUntil: r.status === "snoozed" ? isoOrNull(r.snoozedUntil) : null,
        dismissReason: r.dismissReason,
        decidedAt: isoOrNull(r.decidedAt),
        applied: r.applied ?? null,
        undoneAt: isoOrNull(r.undoneAt),
        canUndo: r.status === "accepted" && problem === null,
        undoProblem: problem,
        createdAt: iso(r.createdAt),
        updatedAt: iso(r.updatedAt),
      });
    }
    return out;
  }

  async view(row: ProposalRow): Promise<ImprovementProposal> {
    return (await this.views([row]))[0]!;
  }

  async publish(row: ProposalRow): Promise<ImprovementProposal> {
    const proposal = await this.view(row);
    this.app.realtime.toUser(row.ownerId, { type: "improvement.updated", botId: row.botId, proposal });
    return proposal;
  }

  /**
   * Step E: something an accepted proposal changed may have been changed elsewhere (the instruction, a
   * routine or a skill), so its canUndo / undoProblem may differ: every accepted proposal of the bot is sent
   * again as improvement.updated (there are few). Never throws.
   */
  async refreshUndo(botId: string, exceptId?: string): Promise<void> {
    try {
      const rows = await this.app.db
        .select()
        .from(improvementProposals)
        .where(and(eq(improvementProposals.botId, botId), eq(improvementProposals.status, "accepted")));
      for (const r of rows) if (r.id !== exceptId) await this.publish(r);
    } catch (err) {
      console.error("refresh improvement undo failed", err);
    }
  }

  /** The owner's proposal, or 404 (colleagues and admins never see it). */
  async load(id: string, user: UserRow): Promise<ProposalRow> {
    const [row] = await this.app.db.select().from(improvementProposals).where(eq(improvementProposals.id, id));
    if (!row || row.ownerId !== user.id) throw notFound("Förslaget");
    return row;
  }

  async list(bot: BotRow, q: ImprovementsQuery): Promise<ImprovementProposal[]> {
    const rows = await this.app.db
      .select()
      .from(improvementProposals)
      .where(and(eq(improvementProposals.botId, bot.id), q.status ? eq(improvementProposals.status, q.status) : undefined))
      .orderBy(desc(improvementProposals.createdAt))
      .limit(q.limit);
    return this.views(rows);
  }

  async countForReflection(reflectionId: string): Promise<number> {
    const [row] = await this.app.db
      .select({ n: sql<number>`count(*)::int` })
      .from(improvementProposals)
      .where(eq(improvementProposals.reflectionId, reflectionId));
    return row?.n ?? 0;
  }

  async forReflection(reflectionId: string): Promise<ProposalRow[]> {
    return this.app.db
      .select()
      .from(improvementProposals)
      .where(eq(improvementProposals.reflectionId, reflectionId))
      .orderBy(asc(improvementProposals.createdAt));
  }

  // ------------------------------------------------------------------ made by a reflection (propose_improvement)

  /**
   * Stores a proposal from the reflection run `runId`. Refusals (ToolError "improvement_refused") go
   * back to the model: over five, a repeat of one dismissed in the last four weeks or still open, a
   * skill of another bot, no actual change.
   */
  async createFromReflection(botId: string, runId: string, input: NewProposal): Promise<string> {
    const { db } = this.app;
    const [run] = await db.select().from(runs).where(eq(runs.id, runId));
    if (run?.trigger !== "reflection" || run.botId !== botId || !run.reflectionId) {
      throw new ToolError("Förbättringsförslag kan bara göras under en veckoreflektion.", { code: "reflection_only" });
    }
    const bot = await findBot(db, botId);
    if (!bot) throw new ToolError("Boten finns inte längre.", { code: "improvement_refused" });
    const refuse = (msg: string) => new ToolError(msg, { code: "improvement_refused" });
    // L-08: the shape is checked again here (the gateway parsed it already): nothing outside it gets through.
    const parsed = ImprovementChangeSchema.safeParse(input.change);
    if (!parsed.success)
      throw refuse("Förslaget har en form som inte är tillåten. Ett förslag kan bara innehålla det som står i verktygets beskrivning.");
    const change = parsed.data;
    let before: ImprovementBefore | null = null;
    if (change.kind === "routine") {
      try {
        change.schedule = normalizeSchedule(change.schedule);
      } catch (err) {
        throw refuse(`Schemat går inte att använda: ${(err as Error).message}`);
      }
      // The apply path also checks under lock. Avoid sending the owner a
      // decision that is already known to be impossible to carry out.
      const [existing] = await db.select({ id: routines.id }).from(routines).where(and(
        eq(routines.botId, botId), eq(routines.ownerId, bot.ownerId), eq(routines.schedule, change.schedule),
        inArray(routines.delivery, ["thread", "decision", "updates"]),
        sql`lower(trim(${routines.task})) = lower(trim(${change.task}))`,
      )).limit(1);
      if (existing) throw refuse("Samma rutin finns redan. Behåll ägarens befintliga schema och leverans.");
    }
    if (change.kind === "skill") {
      if (change.skillId) {
        const [skill] = await db.select().from(skills).where(eq(skills.id, change.skillId));
        if (!skill || skill.botId !== bot.id || skill.deletedAt)
          throw refuse("Färdigheten finns inte hos dig. Ange skillId för en av dina egna färdigheter, eller null för en ny.");
        if (
          skill.name === change.name &&
          skill.description === change.description &&
          sameJson(skill.steps, change.steps) &&
          sameJson(skill.requirements, change.requirements)
        ) {
          throw refuse("Förslaget ändrar ingenting i färdigheten.");
        }
        before = {
          kind: "skill",
          version: skill.version,
          name: skill.name,
          description: skill.description,
          steps: skill.steps,
          requirements: skill.requirements,
        };
      } else {
        const [taken] = await db
          .select({ id: skills.id })
          .from(skills)
          .where(and(eq(skills.botId, bot.id), isNull(skills.deletedAt), sql`lower(${skills.name}) = lower(${change.name})`));
        if (taken) throw refuse(`Du har redan en färdighet som heter "${change.name}". Föreslå en ändring av den (med dess skillId) i stället.`);
      }
    }
    if (change.kind === "instruction") {
      if ((bot.instructions?.trim() ?? "") === change.after.trim()) throw refuse("Förslaget ändrar ingenting i instruktionen.");
      const version = await ensureInstructionBaseline(db, bot);
      before = { kind: "instruction", instructions: bot.instructions?.trim() || null, version };
    }
    const key = dedupeKey(input.title);
    const since = new Date(this.now().getTime() - PROPOSAL_REPEAT_BLOCK_DAYS * 24 * 3600_000);
    const [reflection] = run.reflectionId
      ? await db.select({ materialTainted: reflections.materialTainted }).from(reflections).where(eq(reflections.id, run.reflectionId))
      : [];
    const row = await db.transaction(async (tx) => {
      // One at a time per reflection, so the cap holds.
      await tx.select({ id: runs.id }).from(runs).where(eq(runs.id, runId)).for("update");
      const [{ n }] = (await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(improvementProposals)
        .where(eq(improvementProposals.reflectionId, run.reflectionId!))) as [{ n: number }];
      if (n >= MAX_PROPOSALS_PER_REFLECTION) throw refuse(`Högst ${MAX_PROPOSALS_PER_REFLECTION} förslag per veckoreflektion. Välj de viktigaste.`);
      const earlier = await tx
        .select()
        .from(improvementProposals)
        .where(
          and(
            eq(improvementProposals.botId, bot.id),
            eq(improvementProposals.kind, change.kind),
            or(
              inArray(improvementProposals.status, ["open", "snoozed"]),
              and(eq(improvementProposals.status, "dismissed"), gte(improvementProposals.decidedAt, since)),
              eq(improvementProposals.reflectionId, run.reflectionId!),
            ),
          ),
        );
      const twin = earlier.find((e) => similar(e.dedupeKey, key) ||
        (change.kind === "routine" && e.proposed.kind === "routine" &&
          e.proposed.task.trim().toLowerCase() === change.task.trim().toLowerCase() &&
          sameJson(normalizeSchedule(e.proposed.schedule), change.schedule)));
      if (twin) {
        throw refuse(
          twin.status === "dismissed"
            ? `Ett liknande förslag ("${twin.title}") fick nej för mindre än ${PROPOSAL_REPEAT_BLOCK_DAYS / 7} veckor sedan${twin.dismissReason ? ` (skäl: ${twin.dismissReason})` : ""}. Föreslå det inte igen.`
            : `Ett liknande förslag ("${twin.title}") finns redan och väntar på ägaren.`,
        );
      }
      const ownRuns = input.runIds.length
        ? (
            await tx
              .select({ id: runs.id })
              .from(runs)
              .where(and(eq(runs.botId, bot.id), inArray(runs.id, input.runIds)))
          ).map((r) => r.id)
        : [];
      const [created] = await tx
        .insert(improvementProposals)
        .values({
          botId: bot.id,
          ownerId: bot.ownerId,
          reflectionId: run.reflectionId,
          runId,
          kind: change.kind,
          title: input.title.trim(),
          reason: input.reason.trim(),
          runIds: input.runIds.filter((id) => ownRuns.includes(id)),
          proposed: change,
          before,
          // Step E: marked only when the week's material had outside content (a run in it was tainted).
          tainted: reflection?.materialTainted ?? true,
          dedupeKey: key,
        })
        .returning();
      return created!;
    });
    await this.log(row, { type: "bot", id: bot.id }, "improvement.proposed", { kind: row.kind, reflectionId: row.reflectionId, runId: row.runId });
    await this.publish(row);
    return `Förslaget är sparat (${KIND_TEXT[row.kind]}: "${row.title}"). Ingenting ändras förrän din ägare säger ja.`;
  }

  // ------------------------------------------------------------------ the owner's answers

  private assertOpen(row: ProposalRow): void {
    if (row.status !== "open" && row.status !== "snoozed") throw conflict("Förslaget är redan avgjort.");
  }

  /** Accept, optionally edited (same kind; a skill change keeps its skill). Applies the change now. */
  async accept(row: ProposalRow, user: UserRow, input: AcceptImprovementRequest): Promise<ImprovementProposal> {
    this.assertOpen(row);
    const { db } = this.app;
    const bot = await findBot(db, row.botId);
    if (!bot || bot.archived) throw conflict("Boten är arkiverad.");
    const change = input.change ?? row.proposed;
    if (change.kind !== row.kind) throw badRequest("En ändring av förslaget måste vara av samma slag.");
    if (change.kind === "skill" && row.proposed.kind === "skill" && change.skillId !== row.proposed.skillId) {
      throw badRequest("En ändrad färdighet kan inte bytas mot en annan färdighet.");
    }
    if (change.kind === "routine") change.schedule = normalizeSchedule(change.schedule);
    const at = this.now();
    const applied: ImprovementApplied = {
      routineId: null,
      skillId: null,
      skillCreated: false,
      skillVersion: null,
      previousSkillVersion: null,
      instructionsVersion: null,
      previousInstructionsVersion: null,
      toolWishId: null,
      at: iso(at),
    };
    // Claim the proposal first, so two answers never apply it twice.
    const [claimed] = await db
      .update(improvementProposals)
      .set({ status: "accepted", decidedAt: at, updatedAt: new Date() })
      .where(and(eq(improvementProposals.id, row.id), inArray(improvementProposals.status, ["open", "snoozed"])))
      .returning();
    if (!claimed) throw conflict("Förslaget är redan avgjort.");
    try {
      await this.apply(bot, user, row, change, applied);
    } catch (err) {
      await db
        .update(improvementProposals)
        .set({ status: row.status, decidedAt: null, updatedAt: new Date() })
        .where(eq(improvementProposals.id, row.id));
      throw err;
    }
    const [updated] = await db
      .update(improvementProposals)
      .set({ appliedChange: change, applied, snoozedUntil: null, updatedAt: new Date() })
      .where(eq(improvementProposals.id, row.id))
      .returning();
    await this.log(updated!, { type: "user", id: user.id }, "improvement.accepted", {
      kind: row.kind,
      edited: !sameJson(change, row.proposed),
      applied,
    });
    const view = await this.publish(updated!);
    // Accepting may change what an earlier accepted proposal changed (e.g. the instruction again).
    await this.refreshUndo(row.botId, row.id);
    return view;
  }

  private async apply(bot: BotRow, user: UserRow, row: ProposalRow, change: ImprovementChange, applied: ImprovementApplied): Promise<void> {
    const { db } = this.app;
    switch (change.kind) {
      case "routine": {
        // Plain: delivered in the thread, no tier, model or skill (L-08).
        const routine = await this.app.routines.create(
          bot,
          { name: change.name, task: change.task, schedule: change.schedule, delivery: "thread" },
          { proposedByBot: true, actor: "user" },
        );
        applied.routineId = routine.id;
        return;
      }
      case "skill": {
        if (!change.skillId) {
          // A new skill never asks for tools of its own (L-08: a proposal grants nothing; askTools only make asking stricter, and the owner sets them).
          const skill = await this.app.skills.create(
            bot,
            {
              name: change.name,
              description: change.description,
              steps: change.steps,
              requirements: change.requirements,
              askTools: [],
              enabled: true,
            },
            { author: "bot", actorId: user.id },
          );
          applied.skillId = skill.id;
          applied.skillCreated = true;
          applied.skillVersion = skill.version;
          return;
        }
        const [current] = await db.select().from(skills).where(eq(skills.id, change.skillId));
        const before = row.before?.kind === "skill" ? row.before : null;
        if (!current || current.deletedAt || current.botId !== bot.id) throw OUTDATED("Färdigheten");
        if (!before || current.version !== before.version) throw OUTDATED("Färdigheten");
        // The skill keeps its own askTools and on/off; only its content changes.
        const skill = await this.app.skills.update(
          bot,
          current,
          { name: change.name, description: change.description, steps: change.steps, requirements: change.requirements },
          user.id,
        );
        if (skill.version === current.version) throw badRequest("Ändringen är likadan som färdigheten redan är.");
        applied.skillId = skill.id;
        applied.skillVersion = skill.version;
        applied.previousSkillVersion = current.version;
        return;
      }
      case "instruction": {
        const before = row.before?.kind === "instruction" ? row.before : null;
        const out = await db.transaction(async (tx) => {
          const now = await currentInstructionVersion(tx, bot.id);
          if (!before || now !== before.version) throw OUTDATED("Instruktionen");
          return setInstructions(tx, bot.id, change.after, { change: "proposal", authorId: user.id, proposalId: row.id });
        });
        applied.instructionsVersion = out.version;
        applied.previousInstructionsVersion = before!.version;
        await this.logInstructions(out.bot, user, "instructions.updated", { version: out.version, proposalId: row.id });
        await this.publishBot(bot.id);
        return;
      }
      case "missing_tool": {
        const [wish] = await db
          .insert(toolWishes)
          .values({
            proposalId: row.id,
            botId: bot.id,
            ownerId: bot.ownerId,
            tool: change.tool,
            why: change.why,
            ownerIsAdmin: user.role === "admin",
          })
          .returning();
        applied.toolWishId = wish!.id;
        await logActivity(db, {
          actorType: "user",
          actorId: user.id,
          type: "tool_wish.recorded",
          objectType: "tool_wish",
          objectId: wish!.id,
          botId: bot.id,
          ownerId: bot.ownerId,
          payload: { proposalId: row.id, toAdmins: user.role !== "admin" },
        });
        await this.publishWish(wish!);
        return;
      }
    }
  }

  async dismiss(row: ProposalRow, user: UserRow, reason: string | null): Promise<ImprovementProposal> {
    this.assertOpen(row);
    const [updated] = await this.app.db
      .update(improvementProposals)
      .set({ status: "dismissed", dismissReason: reason?.trim() || null, decidedAt: this.now(), snoozedUntil: null, updatedAt: new Date() })
      .where(and(eq(improvementProposals.id, row.id), inArray(improvementProposals.status, ["open", "snoozed"])))
      .returning();
    if (!updated) throw conflict("Förslaget är redan avgjort.");
    await this.log(updated, { type: "user", id: user.id }, "improvement.dismissed", { kind: row.kind, withReason: !!updated.dismissReason });
    return this.publish(updated);
  }

  /** "Senare": back at `until` (default: the owner's next working morning). */
  async snooze(row: ProposalRow, user: UserRow, until?: string): Promise<ImprovementProposal> {
    this.assertOpen(row);
    const now = this.now();
    const at = until ? new Date(until) : nextWorkStart(now, workHoursOf(user));
    if (at.getTime() <= now.getTime()) throw badRequest("Tiden måste ligga i framtiden.");
    const [updated] = await this.app.db
      .update(improvementProposals)
      .set({ status: "snoozed", snoozedUntil: at, updatedAt: new Date() })
      .where(and(eq(improvementProposals.id, row.id), inArray(improvementProposals.status, ["open", "snoozed"])))
      .returning();
    if (!updated) throw conflict("Förslaget är redan avgjort.");
    await this.log(updated, { type: "user", id: user.id }, "improvement.snoozed", { until: iso(at) });
    return this.publish(updated);
  }

  /** Scheduler: snoozed proposals whose time has come are open again. */
  async wake(): Promise<void> {
    const due = await this.app.db
      .select()
      .from(improvementProposals)
      .where(and(eq(improvementProposals.status, "snoozed"), lte(improvementProposals.snoozedUntil, this.now())));
    for (const row of due) {
      const [back] = await this.app.db
        .update(improvementProposals)
        .set({ status: "open", snoozedUntil: null, updatedAt: new Date() })
        .where(and(eq(improvementProposals.id, row.id), eq(improvementProposals.status, "snoozed")))
        .returning();
      if (back) await this.publish(back);
    }
  }

  // ------------------------------------------------------------------ undo (L-06)

  /** Why the accepted change cannot be undone (it changed again since, or is gone), or null. */
  async undoProblem(row: ProposalRow): Promise<string | null> {
    const a = row.applied;
    const change = row.appliedChange;
    if (!a || !change) return "Förslaget har inte godtagits.";
    const { db } = this.app;
    switch (change.kind) {
      case "routine": {
        const [r] = a.routineId ? await db.select().from(routines).where(eq(routines.id, a.routineId)) : [];
        if (!r) return "rutinen är redan borttagen.";
        const same =
          r.name === change.name.trim() &&
          r.task === change.task.trim() &&
          sameJson(r.schedule, change.schedule) &&
          r.tier === null &&
          r.modelId === null &&
          r.skillId === null &&
          r.delivery === "thread";
        return same ? null : "rutinen har ändrats sedan förslaget godtogs.";
      }
      case "skill": {
        const [s] = a.skillId ? await db.select().from(skills).where(eq(skills.id, a.skillId)) : [];
        if (!s || s.deletedAt) return "färdigheten är redan borttagen.";
        return s.version === a.skillVersion ? null : "färdigheten har ändrats sedan förslaget godtogs.";
      }
      case "instruction": {
        const now = await currentInstructionVersion(db, row.botId);
        return now === a.instructionsVersion ? null : "instruktionen har ändrats sedan förslaget godtogs.";
      }
      case "missing_tool": {
        const [w] = a.toolWishId ? await db.select().from(toolWishes).where(eq(toolWishes.id, a.toolWishId)) : [];
        if (!w) return "önskemålet finns inte längre.";
        return w.status === "open" ? null : "en admin har redan tagit hand om önskemålet.";
      }
    }
  }

  async undo(row: ProposalRow, user: UserRow): Promise<ImprovementProposal> {
    if (row.status !== "accepted") throw conflict("Bara ett godtaget förslag kan ångras.");
    const problem = await this.undoProblem(row);
    if (problem) throw UNDO_CONFLICT(problem);
    const { db } = this.app;
    const bot = await findBot(db, row.botId);
    if (!bot) throw notFound("Boten");
    const a = row.applied!;
    const change = row.appliedChange!;
    // Claim it first, so undo runs once.
    const [claimed] = await db
      .update(improvementProposals)
      .set({ status: "undone", undoneAt: this.now(), updatedAt: new Date() })
      .where(and(eq(improvementProposals.id, row.id), eq(improvementProposals.status, "accepted")))
      .returning();
    if (!claimed) throw conflict("Förslaget är redan ångrat.");
    try {
      switch (change.kind) {
        case "routine": {
          const [r] = await db.select().from(routines).where(eq(routines.id, a.routineId!));
          if (r) await this.app.routines.remove(r);
          break;
        }
        case "skill": {
          const [s] = await db.select().from(skills).where(eq(skills.id, a.skillId!));
          if (!s || s.deletedAt) break;
          if (s.version !== a.skillVersion) throw UNDO_CONFLICT("färdigheten har ändrats sedan förslaget godtogs.");
          if (a.skillCreated) await this.app.skills.remove(bot, s, user.id);
          else await this.app.skills.restore(bot, s, a.previousSkillVersion!, user.id);
          break;
        }
        case "instruction": {
          const out = await db.transaction(async (tx) => {
            const now = await currentInstructionVersion(tx, bot.id);
            if (now !== a.instructionsVersion) throw UNDO_CONFLICT("instruktionen har ändrats sedan förslaget godtogs.");
            const prev = await instructionVersion(tx, bot.id, a.previousInstructionsVersion!);
            if (!prev) throw UNDO_CONFLICT("den tidigare versionen av instruktionen finns inte.");
            return setInstructions(tx, bot.id, prev.instructions, {
              change: "undo",
              authorId: user.id,
              restoredFrom: prev.version,
              proposalId: row.id,
            });
          });
          await this.logInstructions(out.bot, user, "instructions.restored", {
            version: out.version,
            restoredFrom: a.previousInstructionsVersion,
            proposalId: row.id,
          });
          await this.publishBot(bot.id);
          break;
        }
        case "missing_tool": {
          const [w] = await db
            .update(toolWishes)
            .set({ status: "withdrawn", closedAt: this.now() })
            .where(and(eq(toolWishes.id, a.toolWishId!), eq(toolWishes.status, "open")))
            .returning();
          if (!w) throw UNDO_CONFLICT("en admin har redan tagit hand om önskemålet.");
          await this.publishWish(w);
          break;
        }
      }
    } catch (err) {
      await db
        .update(improvementProposals)
        .set({ status: "accepted", undoneAt: null, updatedAt: new Date() })
        .where(eq(improvementProposals.id, row.id));
      throw err;
    }
    await this.log(claimed, { type: "user", id: user.id }, "improvement.undone", { kind: row.kind });
    const view = await this.publish(claimed);
    await this.refreshUndo(row.botId, row.id);
    return view;
  }

  // ------------------------------------------------------------------ the bot's instruction: restore (L-06)

  async restoreInstructions(bot: BotRow, user: UserRow, version: number): Promise<BotRow> {
    const out = await this.app.db.transaction(async (tx) => {
      await ensureInstructionBaseline(tx, bot);
      const old = await instructionVersion(tx, bot.id, version);
      if (!old) throw notFound("Versionen");
      return setInstructions(tx, bot.id, old.instructions, { change: "restored", authorId: user.id, restoredFrom: version });
    });
    await this.logInstructions(out.bot, user, "instructions.restored", { version: out.version, restoredFrom: version });
    await this.publishBot(bot.id);
    await this.refreshUndo(bot.id);
    return out.bot;
  }

  async logInstructions(
    bot: BotRow,
    user: UserRow,
    type: "instructions.updated" | "instructions.restored",
    payload: Record<string, unknown>,
  ): Promise<void> {
    await logActivity(this.app.db, {
      actorType: "user",
      actorId: user.id,
      type,
      objectType: "bot",
      objectId: bot.id,
      botId: bot.id,
      ownerId: bot.ownerId,
      payload,
    });
  }

  private async publishBot(botId: string): Promise<void> {
    await publishBot(this.app, botId);
  }

  // ------------------------------------------------------------------ tool wishes (L-05 kind 4)

  async wishViews(rows: ToolWishRow[]): Promise<ToolWish[]> {
    if (!rows.length) return [];
    const botNames = new Map(
      (
        await this.app.db
          .select({ id: bots.id, name: bots.name })
          .from(bots)
          .where(inArray(bots.id, [...new Set(rows.map((r) => r.botId))]))
      ).map((b) => [b.id, b.name]),
    );
    const userNames = new Map(
      (
        await this.app.db
          .select({ id: users.id, name: users.name })
          .from(users)
          .where(inArray(users.id, [...new Set(rows.map((r) => r.ownerId))]))
      ).map((u) => [u.id, u.name]),
    );
    return rows.map((r) => ({
      id: r.id,
      proposalId: r.proposalId,
      botId: r.botId,
      botName: botNames.get(r.botId) ?? "",
      ownerId: r.ownerId,
      ownerName: userNames.get(r.ownerId) ?? "",
      tool: r.tool,
      why: r.why,
      status: r.status,
      createdAt: iso(r.createdAt),
      closedAt: isoOrNull(r.closedAt),
    }));
  }

  async wishes(): Promise<ToolWish[]> {
    const rows = await this.app.db.select().from(toolWishes).orderBy(desc(toolWishes.createdAt)).limit(500);
    return this.wishViews(rows);
  }

  async markWishDone(id: string, admin: UserRow): Promise<ToolWish> {
    const [row] = await this.app.db
      .update(toolWishes)
      .set({ status: "done", closedAt: this.now(), closedBy: admin.id })
      .where(and(eq(toolWishes.id, id), eq(toolWishes.status, "open")))
      .returning();
    if (!row) {
      const [exists] = await this.app.db.select({ id: toolWishes.id }).from(toolWishes).where(eq(toolWishes.id, id));
      if (!exists) throw notFound("Önskemålet");
      throw conflict("Önskemålet är redan avslutat.");
    }
    await logActivity(this.app.db, {
      actorType: "user",
      actorId: admin.id,
      type: "tool_wish.closed",
      objectType: "tool_wish",
      objectId: row.id,
      botId: row.botId,
      ownerId: row.ownerId,
      payload: { proposalId: row.proposalId },
    });
    await this.publishWish(row);
    // The proposal can no longer be undone.
    const [proposal] = await this.app.db.select().from(improvementProposals).where(eq(improvementProposals.id, row.proposalId));
    if (proposal) await this.publish(proposal);
    return (await this.wishViews([row]))[0]!;
  }

  /** To the owner, and to every admin (their Väntar på dig shows open wishes of owners who are not admins). */
  private async publishWish(row: ToolWishRow): Promise<void> {
    const [wish] = await this.wishViews([row]);
    const admins = await this.app.db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.role, "admin"), isNull(users.deactivatedAt)));
    const to = new Set([row.ownerId, ...admins.map((a) => a.id)]);
    for (const id of to) this.app.realtime.toUser(id, { type: "tool_wish.updated", wish: wish! });
  }

  // ------------------------------------------------------------------ the inbox, the reflection's context

  /** Väntar på dig: the owner's open proposals; for an admin, open tool wishes from owners who are not admins. */
  async inboxItems(user: UserRow): Promise<InboxItem[]> {
    const { db } = this.app;
    const rows = await db
      .select({ p: improvementProposals })
      .from(improvementProposals)
      .innerJoin(bots, and(eq(bots.id, improvementProposals.botId), eq(bots.archived, false)))
      .where(and(eq(improvementProposals.ownerId, user.id), eq(improvementProposals.status, "open")))
      .orderBy(asc(improvementProposals.createdAt));
    const items: InboxItem[] = (await this.views(rows.map((r) => r.p))).map((proposal) => ({ kind: "improvement" as const, proposal }));
    if (user.role === "admin") {
      const wishes = await db
        .select()
        .from(toolWishes)
        .where(and(eq(toolWishes.status, "open"), eq(toolWishes.ownerIsAdmin, false)))
        .orderBy(asc(toolWishes.createdAt));
      for (const wish of await this.wishViews(wishes)) items.push({ kind: "tool_wish", wish });
    }
    return items;
  }

  /** For the reflection: proposals answered no in the last four weeks (with the owner's reason) and those still waiting. */
  async promptContext(botId: string): Promise<{ dismissed: string[]; waiting: string[] }> {
    const since = new Date(this.now().getTime() - PROPOSAL_REPEAT_BLOCK_DAYS * 24 * 3600_000);
    const rows = await this.app.db
      .select()
      .from(improvementProposals)
      .where(
        and(
          eq(improvementProposals.botId, botId),
          or(
            inArray(improvementProposals.status, ["open", "snoozed"]),
            and(eq(improvementProposals.status, "dismissed"), gte(improvementProposals.decidedAt, since)),
          ),
        ),
      )
      .orderBy(desc(improvementProposals.createdAt))
      .limit(40);
    return {
      dismissed: rows
        .filter((r) => r.status === "dismissed")
        .map(
          (r) => `${KIND_TEXT[r.kind]}: ${r.title}${r.dismissReason ? ` – ägarens skäl: ${r.dismissReason.replace(/\s+/g, " ").slice(0, 300)}` : ""}`,
        ),
      waiting: rows.filter((r) => r.status !== "dismissed").map((r) => `${KIND_TEXT[r.kind]}: ${r.title}`),
    };
  }

  private async log(
    row: ProposalRow,
    actor: { type: "user" | "bot"; id: string },
    type: "improvement.proposed" | "improvement.accepted" | "improvement.dismissed" | "improvement.snoozed" | "improvement.undone",
    payload: Record<string, unknown>,
    db: DbOrTx = this.app.db,
  ): Promise<void> {
    await logActivity(db, {
      actorType: actor.type,
      actorId: actor.id,
      type,
      objectType: "improvement",
      objectId: row.id,
      botId: row.botId,
      ownerId: row.ownerId,
      payload,
    });
  }
}
