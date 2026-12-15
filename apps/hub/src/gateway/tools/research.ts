import { z } from "zod";
import { defineTool, type RegisteredTool, ToolRefusal } from "../types.js";

/** Most and fewest parts one delegate_research call may have. */
export const MIN_PARTS = 2;
export const MAX_PARTS = 5;

export const RESEARCH_ONLY_RESULT = "Deluppgifter kan bara startas i ägarens egna uppdrag i botens tråd, aldrig inifrån en deluppgift.";

/**
 * R5: a big collection or research task split into independent parts. The engine runs each part as an
 * isolated loop of the same bot at the same time (engine/research.ts); the model gets back only the parts'
 * compact summaries. The summaries derive from web content, so the result taints the run (G-07), and its
 * cited links count as read only with matching evidence. Never parks: only "allow" or "block" can be stored as its rule.
 */
export const delegateResearchTool: RegisteredTool = {
  ...defineTool({
    name: "delegate_research",
    description: "Kör 2–5 delar parallellt. Ger sammandrag med källor.",
    schema: z.object({
      uppdrag: z.string().trim().min(1).max(2000).describe("Hela målet"),
      delar: z
        .array(z.object({
          uppgift: z.string().trim().min(1).max(1000),
          typ: z.enum(["insamling", "analys"]).optional().describe("Enkla uppslag får använda Lätt."),
        }))
        .min(MIN_PARTS)
        .max(MAX_PARTS),
    }),
    toolClass: "read",
    categories: [],
    returnsExternalContent: true,
    allowedRules: ["allow", "block"],
    statusLine: (a) => `Söker i ${a.delar.length} delar …`,
    summarize: (a) => `Dela upp i ${a.delar.length} delar: ${a.uppdrag}`,
    execute: async (args, ctx) => {
      if (!ctx.research) throw new ToolRefusal(RESEARCH_ONLY_RESULT);
      return { ...await ctx.research(args, ctx.signal), imageIds: [] };
    },
  }),
  runsResearch: true,
};
