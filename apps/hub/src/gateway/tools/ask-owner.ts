import { z } from "zod";
import { defineTool, type RegisteredTool, ToolRefusal } from "../types.js";

export const ASK_OWNER = "ask_owner";

/** A request to turn the last exchange into options, without another research run. */
export function buttonsOnly(text: string): boolean {
  const q = text.trim().replace(/\s+/gu, " ");
  return /^(?:kan du )?(?:ge|visa|skicka|gör)(?: mig)? (?:[234] |två |tre |fyra |några )?(?:knappar|svarsknappar|knapp ?(?:val|alternativ)|(?:svars)?alternativ (?:med|som) knappar)(?: (?:då|nu|tack))?[.!?]*$/iu.test(q);
}

/** Lengths are checked here, not described to the model (prompt size): one sentence, short background, short buttons. */
export const askOwnerSchema = z.object({
  fraga: z.string().trim().min(1).max(200),
  bakgrund: z.string().trim().min(1).max(600).optional(),
  alternativ: z
    .array(
      z.object({
        text: z.string().trim().min(1).max(40),
        verktyg: z.string().trim().min(1).max(200).optional(),
        argument: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .min(2)
    .max(4),
});
export type AskOwnerArgs = z.infer<typeof askOwnerSchema>;

// A free-mode owner can still choose an editorial direction. Do not offer
// arguments for an executable payload in that version of the tool.
export const directionSchema = askOwnerSchema.extend({
  alternativ: z.array(z.strictObject({ text: z.string().trim().min(1).max(40) })).min(2).max(4),
});

export function internalRoutingQuestion(question: string) {
  return /(?:lalle|legal|jurist(?:en)?|kollega(?:n)?)/iu.test(question) &&
    /(?:skickas?|lämna[st]? (?:vidare|över)|kontakta[rs]?|fråga[s]?|rådfråga[s]?|ta (?:det|den) med|lyfta[s]?|bedömas av)/iu.test(question);
}

/**
 * A question to the owner with 2–4 answers as buttons. The gateway parks the run on a choice card (reason
 * "choice") and never calls execute. An answer with `verktyg` runs that call once when chosen: through the
 * gateway's normal checks, with the click as its approval (ToolGateway.completeApproval).
 */
export const askOwnerTool: RegisteredTool = {
  ...defineTool({
    name: ASK_OWNER,
    description: "Fråga ägaren kort, 2–4 svarsknappar. Ett svar med verktyg+argument körs direkt när det väljs, utan nytt kort.",
    schema: askOwnerSchema,
    toolClass: "read",
    categories: [],
    allowedRules: ["allow", "block"],
    notInScan: true,
    notForOtherOwners: true,
    statusLine: () => "Väntar på ditt svar …",
    summarize: (a) => a.fraga,
    execute: async () => {
      throw new ToolRefusal("Frågan kunde inte ställas.");
    },
  }),
  asksOwner: true,
};
