import type { RoutineSchedule } from "@redaktionen/shared";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { parseRoutineText, ROUTINE_EXAMPLES } from "../../automation/parse.js";
import { describeSchedule, nextOccurrence, nextRuns } from "../../automation/schedule.js";
import { bots, routines } from "../../db/schema.js";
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
  text: z.string().trim().min(3).max(4000).describe('Schema och uppgift, t.ex. "varje minut: kontrollera kön" eller "var tionde minut: läs nyheter".'),
  /** M6 step C: an optional short name, shown on the card (otherwise one is made from the task). */
  name: z.string().trim().min(1).max(40).optional().describe("Kort namn, högst 40 tecken."),
  // Delivery to Slack (M6 step B) needs a channel: the owner chooses it in the app, not the bot.
  delivery: z.enum(["thread", "decision", "updates", "board", "email"]).optional().describe(
    "I tråden: thread normalt, decision bara vid behov av beslut, updates kort sammanfattning bara vid nytt.",
  ),
  action: z.enum(["create", "update"]).optional().describe("Standard create. update endast på ägarens uttryckliga ändringsorder med exakt befintlig uppgift, nytt schema och leverans i tråden."),
});

type Proposal = z.infer<typeof schema>;

function describe(args: Proposal, preview = false) {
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
      delivery, sourceText: args.text, updatedAt: new Date(),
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
      'Skapa en rutin eller ändra tid och leverans för en aktiv bevakning i tråden. Svensk tid, minst en minut. Tydlig privat order i Kör fritt verkställs direkt, annars krävs godkännande.',
    schema,
    toolClass: "write",
    categories: [],
    alwaysAsk: true,
    statusLine: (args) => args.action === "update" ? "Ändrar rutinen …" : "Lägger upp en rutin …",
    summarize: (args) => describe(args),
    describeForApproval: async (args) => describe(args, true),
    async precheck(args) {
      const p = parseRoutineText(routineBody(args.text));
      return p.ok ? null : `Rutinen gick inte att tolka: ${p.reason} ${ROUTINE_EXAMPLES}`;
    },
    async execute(args, ctx) {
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
