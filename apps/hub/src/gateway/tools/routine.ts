import type { RoutineSchedule } from "@redaktionen/shared";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { parseRoutineText, ROUTINE_EXAMPLES } from "../../automation/parse.js";
import { describeSchedule, nextOccurrence, nextRuns } from "../../automation/schedule.js";
import { bots, messages, routines, runs } from "../../db/schema.js";
import { routineAddition, routineSteps, stepSeparator } from "../../automation/routine-steps.js";
import { slackWatchTarget } from "../../automation/slack-preflight.js";
import { AppError } from "../../lib/errors.js";
import { formatStockholm } from "../../lib/time.js";
import { logActivity } from "../../services/activity.js";
import { findBot } from "../../services/bots.js";
import { routineBody } from "../routine-directive.js";
import { defineTool, type RegisteredTool, type ToolContext, ToolError } from "../types.js";

const DELIVERY = {
  thread: "i botens tråd",
  decision: "i tråden bara när du behöver fatta beslut",
  updates: "kort sammanfattning i tråden bara vid något nytt",
  board: "på anslagstavlan",
  email: "med mejl till dig",
} as const;

const schema = z.object({
  text: z.string().trim().min(3).max(4000),
  /** M6 step C: an optional short name, shown on the card (otherwise one is made from the task). */
  name: z.string().trim().min(1).max(40).optional(),
  // Delivery to Slack (M6 step B) needs a channel: the owner chooses it in the app, not the bot.
  delivery: z.enum(["thread", "decision", "updates", "board", "email"]).optional().describe(
    "decision bara vid beslut, updates vid nytt (Slack-bevakning), thread varje gång.",
  ),
  action: z.enum(["create", "update", "append"]).optional(),
});

type Proposal = z.infer<typeof schema>;

function describe(args: Proposal, preview = false) {
  if (args.action === "append") return args.text + "\nSchema och aviseringar behålls.";
  const update = args.action === "update";
  const label = update ? "Ändra befintlig rutin" : "Ny rutin";
  const p = parseRoutineText(args.text);
  if (!p.ok) return label + ": " + args.text;
  const lines = [
    `${label}: ${update ? p.name : args.name ?? p.name}`,
    `När: ${describeSchedule(p.schedule)}`,
    `Uppgift: ${p.task}`,
    `Leverans: ${DELIVERY[args.delivery ?? "thread"]}`,
  ];
  if (preview && !update) {
    const now = new Date();
    lines.push(`Nästa körningar: ${nextRuns(p.schedule, now, now).map(formatStockholm).join("; ")}`);
  }
  return lines.join("\n");
}

const same = (text: string) => text.normalize("NFC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("sv");

// Re-read the current order under the run lock. Lock the bot before resolving
// a unique recurring job so concurrent creates and repeated additions serialize.
async function appendStep(ctx: ToolContext, args: Proposal) {
  const { app, botId, ownerId } = ctx;
  const order = routineAddition(args.text);
  if (!order || args.delivery || args.name || !ctx.humanSourceMessageId) throw new ToolError("Ange bara rutin och nytt steg.");
  const { target, step } = order;
  const result = await app.db.transaction(async tx => {
    const [run] = await tx.select({ id: runs.id }).from(runs).where(and(eq(runs.id, ctx.runId), eq(runs.botId, botId),
      eq(runs.threadId, ctx.threadId), eq(runs.status, "running"), eq(runs.trigger, "message"))).for("update");
    const [last] = await tx.select().from(messages).where(and(eq(messages.runId, ctx.runId), eq(messages.senderType, "user")))
      .orderBy(desc(messages.createdAt), desc(messages.id)).limit(1);
    if (!run || !last || last.id !== ctx.humanSourceMessageId || last.senderUserId !== ownerId || last.superseded ||
        last.text.trim() !== args.text || last.replyToId || last.slack || last.files.length)
      throw new ToolError("Uppdraget har ändrats. Inget steg lades till.");
    const [bot] = await tx.select({ id: bots.id }).from(bots)
      .where(and(eq(bots.id, botId), eq(bots.ownerId, ownerId), eq(bots.archived, false))).for("update");
    if (!bot) throw new ToolError("Boten finns inte.");
    const all = await tx.select().from(routines).where(and(eq(routines.botId, botId), eq(routines.ownerId, ownerId),
      sql`${routines.schedule}->>'kind' <> 'once'`)).orderBy(routines.id).for("update");
    const matches = all.filter(r => !target || same(r.name) === same(target) ||
      (target.startsWith("#") && slackWatchTarget(r.task)?.label === same(target)));
    const [r] = matches;
    if (matches.length !== 1 || !r) {
      if (!all.length) return "Du har ingen återkommande rutin här. Jag har inte skapat någon.";
      return "Inget steg tillagt. Ange rutinens namn. " + all.map(x => "”" + x.name + "”").join(", ") + ".";
    }
    if (r.status !== "active" || r.newsMandate || r.reportMandate || r.slackWatchId || r.slackWatchTokenEnc ||
        !["thread", "decision", "updates"].includes(r.delivery) || r.slackChannelId)
      return "Jag har inte ändrat ”" + r.name + "”. Granska rutinen under Automatik → Ändra för att behålla kontroll över paus, behörigheter och leverans.";
    const prior = routineSteps(r.task);
    const norm = (v: string) => same(v).replace(/[.!]+$/u, "");
    if ([prior.base, ...prior.extra].some(part => norm(part) === norm(step)))
      return "Steget finns redan i ”" + r.name + "”. Schema och aviseringar är oförändrade.";
    const task = r.task + stepSeparator + step;
    if (task.length > 4000) return "Steget ryms inte i rutinen. Korta tillägget med minst " + (task.length - 4000) + " tecken.";
    const watch = slackWatchTarget(r.task);
    if (watch?.label === "#facebook-comments" && !slackWatchTarget(task))
      return "Steget passar inte i den här läsbevakningen. Inget ändrat.";
    ctx.signal.throwIfAborted();
    const [row] = await tx.update(routines).set({ task, updatedAt: new Date() })
      .where(and(eq(routines.id, r.id), eq(routines.botId, botId), eq(routines.ownerId, ownerId), eq(routines.task, r.task))).returning();
    if (!row) throw new ToolError("Rutinen har ändrats. Kontrollera uppgiften igen.");
    await logActivity(tx, { actorType: "bot", actorId: botId, type: "routine.updated", objectType: "routine", objectId: r.id,
      botId, ownerId, payload: { fields: ["task"], operation: "append", messageId: last.id, watchUpdated: row.updatedAt.getTime() } });
    return row;
  });
  if (typeof result === "string") return result;
  const routine = app.routines.toRoutine(result);
  app.realtime.toUser(ownerId, { type: "routine.updated", botId, routine });
  await app.improvements.refreshUndo(botId);
  return "Jag har lagt till steget i ”" + routine.name + "”. Schema och aviseringar är oförändrade.";
}

// Match by the owner's complete task, never an id, a channel substring or a
// model-selected name. Lock in the same order as create(), then compare the
// target again before writing. A delivery-only change keeps the next run.
async function updateWatch(ctx: ToolContext, args: Proposal, task: string, schedule: RoutineSchedule) {
  const { app, botId, ownerId } = ctx;
  const { delivery } = args;
  if (!delivery || delivery === "email" || delivery === "board") throw new ToolError("Ändringar kräver leverans i den privata tråden.");
  const row = await app.db.transaction(async (tx) => {
    const [bot] = await tx.select({ id: bots.id }).from(bots)
      .where(and(eq(bots.id, botId), eq(bots.ownerId, ownerId), eq(bots.archived, false))).for("update");
    if (!bot) throw new ToolError("Boten finns inte.");
    const matches = await tx.select({
      routine: routines, sameTime: sql<boolean>`${routines.schedule} = ${JSON.stringify(schedule)}::jsonb`,
    }).from(routines).where(and(
      eq(routines.botId, botId), eq(routines.ownerId, ownerId), sql`${routines.schedule}->>'kind' <> 'once'`,
      sql`lower(trim(${routines.task})) = lower(${task.trim()})`,
    )).limit(2).for("update");
    const match = matches[0];
    if (!match || matches.length !== 1) throw new ToolError("Ingen entydig match på hela uppgiften. Ingen rutin ändrad eller skapad.");
    const prior = match.routine;
    if (prior.status !== "active" || !["thread", "decision", "updates"].includes(prior.delivery) || prior.slackChannelId) {
      throw new ToolError("Bara en aktiv rutin med leverans i tråden kan ändras här.");
    }
    if (match.sameTime && prior.delivery === delivery) return prior;
    const now = app.clock.now();
    const [changed] = await tx.update(routines).set({
      delivery, sourceText: args.text, updatedAt: new Date(), newsMandate: null,
      ...(!match.sameTime && { schedule, anchorAt: now, nextRunAt: nextOccurrence(schedule, now, now) }),
    }).where(and(
      eq(routines.id, prior.id), eq(routines.ownerId, ownerId), eq(routines.botId, botId),
      eq(routines.status, "active"), eq(routines.delivery, prior.delivery), eq(routines.task, prior.task),
    )).returning();
    if (!changed) throw new ToolError("Rutinen har ändrats. Kontrollera uppgiften igen.");
    await logActivity(tx, {
      actorType: "bot", actorId: botId, type: "routine.updated", objectType: "routine", objectId: prior.id,
      botId, ownerId, payload: { fields: match.sameTime ? ["delivery"] : ["schedule", "delivery"] },
    });
    return changed;
  });
  const routine = app.routines.toRoutine(row);
  app.realtime.toUser(ownerId, { type: "routine.updated", botId, routine });
  await app.improvements.refreshUndo(botId);
  return routine;
}

/**
 * The gateway verifies a private owner order in free mode. Otherwise the
 * proposal requires an approval card and can be edited before execution.
 */
export const proposeRoutineTool: RegisteredTool = {
  ...defineTool({
    name: "propose_routine",
    description:
      'Rutin på svenska. append lägger till ett steg i en befintlig rutin med ägarens ord, utan schema, name eller delivery. update ändrar schema och leverans för samma uppgift.',
    schema,
    toolClass: "write",
    categories: [],
    alwaysAsk: true,
    statusLine: (args) => args.action === "append" ? "Lägger till ett steg …" : args.action === "update" ? "Ändrar rutinen …" : "Lägger upp en rutin …",
    summarize: (args) => describe(args),
    describeForApproval: async (args) => describe(args, true),
    async precheck(args) {
      if (args.action === "append") return null;
      const p = parseRoutineText(routineBody(args.text));
      return p.ok ? null : `Rutinen gick inte att tolka: ${p.reason} ${ROUTINE_EXAMPLES}`;
    },
    async execute(args, ctx) {
      if (args.action === "append") return appendStep(ctx, args);
      const p = parseRoutineText(args.text);
      if (!p.ok) throw new ToolError(`Rutinen gick inte att tolka: ${p.reason}`);
      try {
        if (args.action === "update") {
          const updated = await updateWatch(ctx, args, p.task, p.schedule);
          const next = updated.nextRunAt ? " Nästa körning: " + formatStockholm(new Date(updated.nextRunAt)) + "." : "";
          return `Rutinen "${updated.name}" är aktiv (${updated.description}), ${DELIVERY[args.delivery!]}.${next}`;
        }
        const bot = await findBot(ctx.app.db, ctx.botId);
        if (!bot || bot.ownerId !== ctx.ownerId) throw new ToolError("Boten finns inte.");
        const routine = await ctx.app.routines.create(
          bot,
          { name: args.name ?? p.name, task: p.task, schedule: p.schedule, sourceText: args.text, delivery: args.delivery ?? "thread" },
          { proposedByBot: true, actor: "bot" },
        );
        return `Rutinen "${routine.name}" är aktiv (${routine.description}), ${DELIVERY[args.delivery ?? "thread"]}. Första körningen: ${formatStockholm(new Date(routine.nextRunAt!))}.`;
      } catch (err) {
        if (err instanceof AppError) throw new ToolError(err.message);
        throw err;
      }
    },
  }),
  // A stored rule alone cannot create recurring work.
  defaultRule: "ask",
};
