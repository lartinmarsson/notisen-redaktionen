import { z } from "zod";
import { parseRoutineText, ROUTINE_EXAMPLES } from "../../automation/parse.js";
import { describeSchedule, nextRuns } from "../../automation/schedule.js";
import { AppError } from "../../lib/errors.js";
import { formatStockholm } from "../../lib/time.js";
import { findBot } from "../../services/bots.js";
import { defineTool, type RegisteredTool, ToolError } from "../types.js";

const DELIVERY = { thread: "i botens tråd", board: "på anslagstavlan", email: "med mejl till dig" } as const;

const schema = z.object({
  text: z
    .string()
    .trim()
    .min(3)
    .max(4000)
    .describe('När, kolon, vad. T.ex. "varje fredag 15:00: sammanställ veckans annonsintäkter".'),
  /** M6 step C: an optional short name, shown on the card (otherwise one is made from the task). */
  name: z.string().trim().min(1).max(40).optional().describe("Kort namn, högst 40 tecken."),
  // Delivery to Slack (M6 step B) needs a channel: the owner chooses it in the app, not the bot.
  delivery: z
    .enum(["thread", "board", "email"])
    .optional()
    .describe("Var svaret hamnar (standard thread)."),
});

/**
 * R-05: a bot may propose scheduled work, never create it. The proposal is a card the owner
 * confirms (or edits); only then is the routine saved.
 */
export const proposeRoutineTool: RegisteredTool = {
  ...defineTool({
    name: "propose_routine",
    description:
      'Föreslå en rutin (en uppgift på ett schema, svensk tid), t.ex. "vardagar kl 8: …" eller "var 30:e minut: …". Sparas först när ägaren säger ja.',
    schema,
    toolClass: "write",
    categories: [],
    alwaysAsk: true,
    statusLine: () => "Föreslår en rutin …",
    summarize(args) {
      const p = parseRoutineText(args.text);
      if (!p.ok) return `Ny rutin: ${args.text}`;
      return [
        `Ny rutin: ${args.name ?? p.name}`,
        `När: ${describeSchedule(p.schedule)}`,
        `Uppgift: ${p.task}`,
        `Leverans: ${DELIVERY[args.delivery ?? "thread"]}`,
      ].join("\n");
    },
    async describeForApproval(args) {
      const p = parseRoutineText(args.text);
      if (!p.ok) return `Ny rutin: ${args.text}`;
      const now = new Date();
      return [
        `Ny rutin: ${args.name ?? p.name}`,
        `När: ${describeSchedule(p.schedule)}`,
        `Uppgift: ${p.task}`,
        `Leverans: ${DELIVERY[args.delivery ?? "thread"]}`,
        `Nästa körningar: ${nextRuns(p.schedule, now, now).map(formatStockholm).join("; ")}`,
      ].join("\n");
    },
    async precheck(args) {
      const p = parseRoutineText(args.text);
      return p.ok ? null : `Rutinen gick inte att tolka: ${p.reason} ${ROUTINE_EXAMPLES}`;
    },
    async execute(args, ctx) {
      const p = parseRoutineText(args.text);
      if (!p.ok) throw new ToolError(`Rutinen gick inte att tolka: ${p.reason}`);
      const bot = await findBot(ctx.app.db, ctx.botId);
      if (!bot) throw new ToolError("Boten finns inte.");
      try {
        const routine = await ctx.app.routines.create(
          bot,
          { name: args.name ?? p.name, task: p.task, schedule: p.schedule, sourceText: args.text, delivery: args.delivery ?? "thread" },
          { proposedByBot: true, actor: "bot" },
        );
        return `Ägaren godkände rutinen "${routine.name}" (${routine.description}). Första körningen: ${formatStockholm(new Date(routine.nextRunAt!))}.`;
      } catch (err) {
        if (err instanceof AppError) throw new ToolError(err.message);
        throw err;
      }
    },
  }),
  // Shown as "ask" in the tool list: it always is (alwaysAsk), whatever rule is stored.
  defaultRule: "ask",
};
