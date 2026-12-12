import { FOLLOWUP_MAX_DAYS, FOLLOWUP_MAX_PER_BOT, type Followup } from "@redaktionen/shared";
import { z } from "zod";
import {
  createFollowup,
  findPendingFollowup,
  followupTime,
  listFollowups,
  removeFollowup,
} from "../../automation/followups.js";
import { WHEN_EXAMPLES } from "../../automation/when.js";
import { formatStockholm } from "../../lib/time.js";
import { findBot } from "../../services/bots.js";
import { defineTool, ToolError } from "../types.js";

/** Shown first on the card when a tainted run books a follow-up (G-07). */
export const FOLLOWUP_TAINT_NOTE =
  "Uppdraget har läst innehåll utifrån (till exempel en webbsida eller ett mejl) innan boten ville boka en uppföljning. " +
  "Text utifrån får aldrig boka in sig själv, så jag frågar först – oavsett regel.";

function line(f: Followup): string {
  return `- ${f.name} – ${formatStockholm(new Date(f.dueAt))} (id ${f.id}): ${f.task.length > 200 ? `${f.task.slice(0, 199)}…` : f.task}`;
}

function listText(list: Followup[]): string {
  return list.length ? `Dina bokade uppföljningar (${list.length} av högst ${FOLLOWUP_MAX_PER_BOT}):\n${list.map(line).join("\n")}` : "Du har inga bokade uppföljningar.";
}

const scheduleSchema = z.object({
  nar: z.string().trim().min(1).max(100).describe(`När, svensk tid. T.ex. ${WHEN_EXAMPLES}. Dag utan klockslag = kl. 09.`),
  vad: z.string().trim().min(1).max(1000).describe("Vad du ska göra då, så att du förstår det utan sammanhang."),
  namn: z.string().trim().min(1).max(60).optional().describe("Kort namn."),
});

/**
 * The bot books a run for itself later (a reminder to itself changes nothing outside the system):
 * no card, except after outside content (taintNote), so a page cannot book itself in.
 */
export const scheduleFollowupTool = defineTool({
  name: "schedule_followup",
  description: `Boka en uppföljning åt dig själv: vid tiden får du ett meddelande i din egen tråd och gör det du skrev. Minst 5 minuter, högst ${FOLLOWUP_MAX_DAYS} dagar fram.`,
  schema: scheduleSchema,
  toolClass: "write",
  categories: [],
  defaultRule: "allow",
  taintNote: FOLLOWUP_TAINT_NOTE,
  statusLine: () => "Bokar en uppföljning …",
  summarize: (a) => `Boka en uppföljning (${a.nar}): ${a.namn ? `${a.namn} – ` : ""}${a.vad}`,
  async describeForApproval(a, ctx) {
    const t = followupTime(a.nar, ctx.app.clock.now());
    return [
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

export const listFollowupsTool = defineTool({
  name: "list_followups",
  description: "Visa dina bokade uppföljningar (tid, id och vad).",
  schema: z.object({}),
  toolClass: "read",
  categories: [],
  statusLine: () => "Läser uppföljningarna …",
  summarize: () => "Visa bokade uppföljningar",
  async execute(_a, ctx) {
    return listText(await listFollowups(ctx.app, ctx.botId));
  },
});

export const cancelFollowupTool = defineTool({
  name: "cancel_followup",
  description: "Ta bort en av dina bokade uppföljningar, med id eller namn.",
  schema: z.object({ followup: z.string().trim().min(1).max(100).describe("Uppföljningens id eller namn.") }),
  toolClass: "write",
  categories: [],
  defaultRule: "allow",
  statusLine: () => "Tar bort en uppföljning …",
  summarize: (a) => `Ta bort uppföljningen ${a.followup}`,
  async execute(a, ctx) {
    const row = await findPendingFollowup(ctx.app, ctx.botId, a.followup);
    if (row === "ambiguous") throw new ToolError(`Flera uppföljningar heter "${a.followup}". Ange id i stället.`);
    if (!row) throw new ToolError(`Du har ingen bokad uppföljning med id eller namn "${a.followup}".\n${listText(await listFollowups(ctx.app, ctx.botId))}`);
    if (!(await removeFollowup(ctx.app, row, "bot"))) throw new ToolError(`Uppföljningen "${row.name}" har redan startat.`);
    return `Borttagen: "${row.name}".\n${listText(await listFollowups(ctx.app, ctx.botId))}`;
  },
});
