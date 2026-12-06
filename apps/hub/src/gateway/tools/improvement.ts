import { ImprovementChangeSchema } from "@redaktionen/shared";
import { z } from "zod";
import { defineTool, type RegisteredTool } from "../types.js";

/**
 * L-05: the weekly reflection's only writing tool. It stores an improvement proposal for the owner;
 * nothing changes until the owner says yes. Offered and allowed only in a reflection (the gateway's
 * lock). The change's shape is strict per kind, so a proposal can never carry a tool, a permission,
 * a rule, a budget or a model (L-08).
 */
export const proposeImprovementTool: RegisteredTool = {
  ...defineTool({
    name: "propose_improvement",
    description:
      "Föreslå en förbättring för din ägare utifrån veckan. Ingenting ändras förrän ägaren säger ja. Högst fem förslag per reflektion. " +
      "Slag (change.kind): routine (ny rutin: name, task, schedule), skill (ny eller ändrad färdighet: skillId null för en ny, annars den " +
      "befintligas id, och hela det nya innehållet: name, description, steps, requirements), instruction (din instruktion: after = hela den nya " +
      "instruktionen), missing_tool (ett verktyg eller en app som saknades: tool, why – det registrerar bara önskemålet). " +
      "Skriv en kort rubrik och ett skäl som pekar på vad som hände under veckan (vilka uppdrag, vilka rättelser) och ange uppdragens id i runIds. " +
      "Ett förslag kan aldrig ge verktyg, behörigheter, regler, budget eller modellbyten.",
    schema: z.object({
      title: z.string().trim().min(3).max(200).describe("Kort rubrik."),
      reason: z.string().trim().min(1).max(2000).describe("Varför: vad som hände under veckan som förslaget bygger på."),
      runIds: z.array(z.string().uuid()).max(20).optional().describe("Uppdragen skälet pekar på (id från underlaget)."),
      change: ImprovementChangeSchema.describe("Den exakta ändringen."),
    }),
    // It only stores a proposal for the owner; the reflection's one exception to read-only.
    toolClass: "write",
    categories: [],
    statusLine: () => "Skriver ett förbättringsförslag …",
    summarize: (a) => `Förbättringsförslag till ägaren: ${a.title}`,
    async execute(args, ctx) {
      return ctx.app.improvements.createFromReflection(ctx.botId, ctx.runId, {
        title: args.title,
        reason: args.reason,
        runIds: args.runIds ?? [],
        change: args.change,
      });
    },
  }),
  onlyInReflection: true,
  defaultRule: "allow",
};
