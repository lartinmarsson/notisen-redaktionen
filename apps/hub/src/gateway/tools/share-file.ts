import { z } from "zod";
import { attachments } from "../../files/workspace.js";
import { AppError } from "../../lib/errors.js";
import { privateThreadId } from "../../services/bots.js";
import { insertMessageRow, publishMessageCreated } from "../../services/messages.js";
import { defineTool, ToolError, ToolRefusal } from "../types.js";

/**
 * V-07: the bot hands its owner a file from the workspace as a message with the file attached
 * (the app shows it with a download link). Only in the bot's own thread with its owner: the file
 * lives in the owner's workspace, which nobody else can open. Class write, so a scan never posts.
 */
export const shareFileTool = defineTool({
  name: "share_file",
  description:
    "Lämna över en fil ur arbetsytan till din ägare: ett meddelande i er tråd med filen bifogad, så att ägaren kan öppna eller ladda ner den. " +
    "Skriv filen först (write_file eller run_code).",
  schema: z.object({
    path: z.string().min(1).max(500).describe('Filens sökväg i arbetsytan, t.ex. "rapport.csv".'),
    message: z.string().trim().max(2000).optional().describe("Kort text till ägaren om filen."),
  }),
  toolClass: "write",
  categories: [],
  statusLine: (a) => `Lämnar över ${a.path} …`,
  summarize: (a) => `Lämna över filen ${a.path} till ägaren i tråden${a.message ? `, med texten: ${a.message}` : ""}`,
  async execute(args, ctx) {
    if (ctx.exchange || ctx.threadId !== (await privateThreadId(ctx.app.db, ctx.botId))) {
      throw new ToolRefusal("Filer lämnas bara över i botens egen tråd med ägaren.");
    }
    let files;
    try {
      files = await attachments(ctx.app.config.dataDir, ctx.ownerId, [args.path]);
    } catch (err) {
      if (err instanceof AppError) throw new ToolError(err.message);
      throw err;
    }
    const file = files[0]!;
    const row = await insertMessageRow(ctx.app.db, {
      threadId: ctx.threadId,
      senderType: "bot",
      senderBotId: ctx.botId,
      text: args.message || `Här är filen ${file.name}.`,
      runId: ctx.runId,
      files,
    });
    publishMessageCreated(ctx.app, { id: ctx.botId, ownerId: ctx.ownerId }, row);
    return `Filen ${file.path} (${file.size} byte) finns nu som bilaga i tråden.`;
  },
});
