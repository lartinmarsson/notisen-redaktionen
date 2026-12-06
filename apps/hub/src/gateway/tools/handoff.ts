import { z } from "zod";
import { HANDOFF_MAX_FILES } from "../../collab/handoff-files.js";
import { defineTool, type RegisteredTool, ToolError, ToolRefusal } from "../types.js";

/**
 * Hand a task over to another bot (S-07). Class write with no approval category: between one
 * person's own bots it runs without a card; a colleague's bot follows its owner's permission
 * (S-03). The gateway runs it as an exchange of kind "handoff"; `execute` is never called and
 * the run does not wait.
 */
export const handOffTool: RegisteredTool = {
  ...defineTool({
    name: "hand_off",
    description:
      "Lämna över en uppgift till en annan bot; den tar den i sin egen tråd och du väntar inte. Sammanfattningen ska vara fristående.",
    schema: z.object({
      recipient: z.string().trim().min(1).max(200).describe("Botens namn, \"Namn (Ägare)\" eller id."),
      summary: z.string().trim().min(1).max(4000).describe("Uppgiften och vad som är gjort."),
      remaining: z.string().trim().max(4000).optional(),
      files: z
        .array(z.string().trim().min(1).max(500))
        .max(HANDOFF_MAX_FILES)
        .optional()
        .describe(`Filer i arbetsytan som följer med (högst ${HANDOFF_MAX_FILES}).`),
    }),
    toolClass: "write",
    categories: [],
    statusLine: (a) => `Lämnar över till ${a.recipient} …`,
    summarize: (a) =>
      `Lämna över till ${a.recipient}: ${a.summary}${a.remaining ? `\nÅterstår: ${a.remaining}` : ""}${a.files?.length ? `\nFiler: ${a.files.join(", ")}` : ""}`,
    execute: () => {
      throw new ToolError("hand_off körs av gatewayn.");
    },
  }),
  startsHandoff: true,
};

const notOpen = () =>
  new ToolRefusal("Överlämningen är redan kvitterad, avböjd eller avslutad.", "handoff_not_open");

/** Receipt: the recipient takes the handed-over task. Only offered in a hand-over's run. */
export const handoffAcceptTool: RegisteredTool = {
  ...defineTool({
    name: "handoff_accept",
    description: "Kvittera överlämningen: du tar uppgiften. Avsändarens ägare ser att du har tagit den.",
    schema: z.object({}),
    toolClass: "read",
    categories: [],
    statusLine: () => "Kvitterar överlämningen …",
    summarize: () => "Ta överlämningen",
    async execute(_args, ctx) {
      if (ctx.exchange?.kind !== "handoff") throw notOpen();
      const row = await ctx.app.exchanges.acceptHandoff(ctx.exchange.exchangeId, ctx.runId);
      if (!row) throw notOpen();
      return "Kvitterat: du har tagit uppgiften. Gör den nu och berätta för din ägare vad du gör.";
    },
  }),
  onlyInHandoff: true,
};

/** Receipt: the recipient declines with a reason; the run ends. Only offered in a hand-over's run. */
export const handoffDeclineTool: RegisteredTool = {
  ...defineTool({
    name: "handoff_decline",
    description:
      "Avböj överlämningen med ett kort skäl, till exempel att uppgiften ligger utanför ditt område. Skälet går till " +
      "avsändarens ägare. Uppdraget avslutas direkt.",
    schema: z.object({ reason: z.string().trim().min(1).max(1000).describe("Kort skäl.") }),
    toolClass: "read",
    categories: [],
    statusLine: () => "Avböjer överlämningen …",
    summarize: (a) => `Avböj överlämningen: ${a.reason}`,
    async execute(args, ctx) {
      if (ctx.exchange?.kind !== "handoff") throw notOpen();
      const row = await ctx.app.exchanges.declineHandoff(ctx.exchange.exchangeId, ctx.runId, args.reason);
      if (!row) throw notOpen();
      return "Avböjt. Avsändarens ägare får ditt skäl. Uppdraget avslutas.";
    },
  }),
  onlyInHandoff: true,
  endsRun: true,
};
