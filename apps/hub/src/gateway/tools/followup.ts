import { FOLLOWUP_MAX_PER_BOT, type Followup } from "@redaktionen/shared";
import { z } from "zod";
import {
  createFollowup,
  findPendingFollowup,
  followupTime,
  listFollowups,
  removeFollowup,
} from "../../automation/followups.js";
import { eq } from "drizzle-orm";
import { isOnce } from "../../automation/routines.js";
import { routines, runs } from "../../db/schema.js";
import { formatStockholm } from "../../lib/time.js";
import { findBot } from "../../services/bots.js";
import { defineTool, type ToolContext, ToolError } from "../types.js";

/** Shown first on the card when a tainted run books a follow-up (G-07). */
export const FOLLOWUP_TAINT_NOTE =
  "Uppdraget har läst innehåll utifrån (till exempel en webbsida eller ett mejl) innan boten ville boka en uppföljning. " +
  "Text utifrån får aldrig boka in sig själv, så jag frågar först – oavsett regel.";

/** First on the card (describeForApproval) when a follow-up's own run books another one (no follow-up rebooks itself forever). */
export const FOLLOWUP_CHAIN_NOTE =
  "Det här uppdraget är självt en uppföljning som boten bokade. En uppföljning får inte boka en ny utan ditt ja, " +
  "så att den inte flyttar sig själv framåt hur länge som helst.";

/** True when the run was started by a follow-up (a routine with schedule "once"). */
async function inFollowupRun(ctx: ToolContext): Promise<boolean> {
  const [row] = await ctx.app.db
    .select({ schedule: routines.schedule })
    .from(runs)
    .innerJoin(routines, eq(routines.id, runs.routineId))
    .where(eq(runs.id, ctx.runId));
  return !!row && isOnce(row.schedule);
}

function line(f: Followup): string {
  return `- ${f.name} – ${formatStockholm(new Date(f.dueAt))} (id ${f.id}): ${f.task.length > 200 ? `${f.task.slice(0, 199)}…` : f.task}`;
}

function listText(list: Followup[]): string {
  return list.length ? `Dina bokade uppföljningar (${list.length} av högst ${FOLLOWUP_MAX_PER_BOT}):\n${list.map(line).join("\n")}` : "Du har inga bokade uppföljningar.";
}

const scheduleSchema = z.object({
  nar: z.string().trim().min(1).max(100).describe('Svensk tid: "om 14 dagar", "i morgon 9", "måndag 8:00", "2026-12-28 10:00".'),
  vad: z.string().trim().min(1).max(1000).describe("Vad du ska göra då."),
  namn: z.string().trim().min(1).max(60).optional(),
});

/**
 * The bot books a run for itself later (a reminder to itself changes nothing outside the system):
 * no card, except after outside content (taintNote), so a page cannot book itself in.
 */
export const scheduleFollowupTool = defineTool({
  name: "schedule_followup",
  description: "Boka en uppföljning åt dig själv: vid tiden får du ett meddelande i din tråd och gör det du skrev.",
  schema: scheduleSchema,
  toolClass: "write",
  categories: [],
  defaultRule: "allow",
  taintNote: FOLLOWUP_TAINT_NOTE,
  // In a follow-up's own run the owner says yes on a card first, whatever the rule.
  async approvalPolicy(_a, ctx) {
    return (await inFollowupRun(ctx)) ? { mode: "ask" } : { mode: "rule" };
  },
  statusLine: () => "Bokar en uppföljning …",
  summarize: (a) => `Boka en uppföljning (${a.nar}): ${a.namn ? `${a.namn} – ` : ""}${a.vad}`,
  async describeForApproval(a, ctx) {
    const t = followupTime(a.nar, ctx.app.clock.now());
    return [
      ...((await inFollowupRun(ctx)) ? [FOLLOWUP_CHAIN_NOTE, ""] : []),
      `Boka en uppföljning åt boten själv${a.namn ? `: ${a.namn}` : ""}`,
      `När: ${t.ok ? formatStockholm(t.at) : a.nar}`,
      `Vad boten ska göra då: ${a.vad}`,
    ].join("\n");
  },
  async precheck(a, ctx) {
    const t = followupTime(a.nar, ctx.app.clock.now());
    if (!t.ok) return t.reason;
    const list = await listFollowups(ctx.app, ctx.botId);
    return list.length >= FOLLOWUP_MAX_PER_BOT
      ? `Du har redan ${FOLLOWUP_MAX_PER_BOT} bokade uppföljningar, vilket är taket. Ta bort en med cancel_followup först.`
      : null;
  },
  async execute(a, ctx) {
    const bot = await findBot(ctx.app.db, ctx.botId);
    if (!bot) throw new ToolError("Boten finns inte.");
    const out = await createFollowup(ctx.app, bot, { nar: a.nar, vad: a.vad, namn: a.namn, runId: ctx.runId });
    if (!out.ok) throw new ToolError(out.reason);
    const list = await listFollowups(ctx.app, ctx.botId);
    return `Bokat: "${out.followup.name}" ${formatStockholm(new Date(out.followup.dueAt))} (id ${out.followup.id}).\n${listText(list)}`;
  },
});

/**
 * One tool for both, to keep the prompt small: without an argument it lists the bot's pending
 * follow-ups (time, id, what), with one it removes that follow-up (id or name) and lists the rest.
 */
export const cancelFollowupTool = defineTool({
  name: "cancel_followup",
  description: "Avboka en engångsuppföljning med id eller namn. Utan argument visas bara engångsuppföljningar. Återkommande rutiner visas separat.",
  schema: z.object({ followup: z.string().trim().min(1).max(100).optional() }),
  toolClass: "write",
  categories: [],
  defaultRule: "allow",
  statusLine: (a) => (a.followup ? "Tar bort en uppföljning …" : "Läser uppföljningarna …"),
  summarize: (a) => (a.followup ? `Ta bort uppföljningen ${a.followup}` : "Visa bokade uppföljningar"),
  async execute(a, ctx) {
    if (!a.followup) return listText(await listFollowups(ctx.app, ctx.botId));
    const row = await findPendingFollowup(ctx.app, ctx.botId, a.followup);
    if (row === "ambiguous") throw new ToolError(`Flera uppföljningar heter "${a.followup}". Ange id i stället.`);
    if (!row) throw new ToolError(`Du har ingen bokad uppföljning med id eller namn "${a.followup}".\n${listText(await listFollowups(ctx.app, ctx.botId))}`);
    if (!(await removeFollowup(ctx.app, row, "bot"))) throw new ToolError(`Uppföljningen "${row.name}" har redan startat.`);
    return `Borttagen: "${row.name}".\n${listText(await listFollowups(ctx.app, ctx.botId))}`;
  },
});
