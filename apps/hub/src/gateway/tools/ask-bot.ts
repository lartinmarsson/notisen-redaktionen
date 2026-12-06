import { z } from "zod";
import { defineTool, type RegisteredTool, ToolError } from "../types.js";

/**
 * Ask another bot in the team (S-01). Class read with no approval category: between one
 * person's own bots it runs without a card (S-02); colleagues' bots follow their owner's
 * permission (S-03). The gateway runs it as an exchange; `execute` is never called.
 */
export const askBotTool: RegisteredTool = {
  ...defineTool({
    name: "ask_bot",
    description:
      "Fråga en annan bot i teamet och vänta på svaret. Frågan ska gå att förstå utan samtalet; underlag i context.",
    schema: z.object({
      recipient: z.string().trim().min(1).max(200).describe("Botens namn, \"Namn (Ägare)\" eller id."),
      question: z.string().trim().min(1).max(4000),
      context: z.string().trim().max(12000).optional(),
    }),
    toolClass: "read",
    categories: [],
    statusLine: (a) => `Frågar ${a.recipient} …`,
    summarize: (a) => `Fråga ${a.recipient}: ${a.question}`,
    execute: () => {
      throw new ToolError("ask_bot körs av gatewayn.");
    },
  }),
  startsExchange: true,
};
