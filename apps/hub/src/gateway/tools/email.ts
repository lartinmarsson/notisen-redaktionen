import { z } from "zod";
import { defineTool } from "../types.js";

export const sendEmailTool = defineTool({
  name: "send_email",
  description:
    "Skicka ett mejl i ägarens namn. Kräver normalt ägarens godkännande innan det skickas; " +
    "ägaren kan också ändra mottagare, ämne och text innan hen godkänner.",
  schema: z.object({
    to: z.email({ error: "Ogiltig e-postadress" }).describe("Mottagarens e-postadress."),
    subject: z.string().trim().min(1).max(200),
    body: z.string().min(1).max(20000),
  }),
  toolClass: "write",
  categories: ["send_external"],
  statusLine: (a) => `Skickar mejl till ${a.to} …`,
  summarize: (a) => `Skicka mejl till ${a.to}\nÄmne: ${a.subject}\n\n${a.body}`,
  async execute(args, ctx) {
    await ctx.app.email.send({
      userId: ctx.ownerId,
      botId: ctx.botId,
      runId: ctx.runId,
      to: args.to,
      subject: args.subject,
      body: args.body,
    });
    return `Mejlet till ${args.to} med ämnet "${args.subject}" är skickat.`;
  },
});
