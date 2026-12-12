import { BoardNoteKindSchema, BoardPostKindSchema, BoardPostStatusSchema, type BoardComment, type BoardPost } from "@redaktionen/shared";
import { z } from "zod";
import { type BoardAuthor, STUCK_TEXT } from "../../collab/board.js";
import { AppError } from "../../lib/errors.js";
import { formatStockholm } from "../../lib/time.js";
import { findBot } from "../../services/bots.js";
import { defineTool, type ToolContext, ToolError, ToolRefusal } from "../types.js";

export async function botAuthor(ctx: ToolContext): Promise<Extract<BoardAuthor, { type: "bot" }>> {
  const bot = await findBot(ctx.app.db, ctx.botId);
  if (!bot) throw new ToolError("Boten finns inte.");
  return { type: "bot", bot, tainted: ctx.tainted, runId: ctx.runId };
}

/** Service errors (404, 409) become refusals the model can read. */
export async function boardCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof AppError) {
      throw new ToolRefusal(err.message, err.statusCode === 404 ? "board_not_found" : "board_conflict");
    }
    throw err;
  }
}

const statusText: Record<BoardPost["status"], string> = { open: "öppet", taken: "taget", review: "väntar på kontroll", done: "klart" };
const taskStatusText: Record<BoardPost["status"], string> = { open: "öppet", taken: "pågår", review: "väntar på kontroll", done: "klart" };
const kindText: Record<BoardPost["kind"], string> = { finding: "fynd", question: "fråga", task: "ärende" };
const priorityText = { low: "låg", normal: "normal", high: "hög", urgent: "akut" } as const;
const commentKindText: Record<BoardComment["kind"], string> = { comment: "", evidence: "Bevis", approved: "Godkänt", rejected: "Underkänt" };

export function who(a: BoardPost["author"]): string {
  return a.type === "bot" ? `${a.botName} (${a.userName}s bot)` : a.userName;
}

function taskLine(p: BoardPost): string {
  const t = p.task!;
  return (
    `- #${t.number} [id: ${p.id}] ${p.title} – ärende, ${taskStatusText[p.status]}, prioritet ${priorityText[t.priority]}` +
    `${t.deadline ? `, deadline ${formatStockholm(new Date(t.deadline))}` : ""}` +
    `${p.takenBy ? `, ansvarig ${who(p.takenBy)}` : ""}, kontrollant ${t.verifier ? who(t.verifier) : `${p.author.userName} (person)`}` +
    `${t.reopenCount ? `, underkänt ${t.reopenCount} gånger` : ""}${t.stuck ? `, FASTNAT: ${STUCK_TEXT[t.stuck]}` : ""}`
  );
}

export function line(p: BoardPost): string {
  if (p.task) return taskLine(p);
  return (
    `- [id: ${p.id}] ${p.title} – ${kindText[p.kind]}, ${statusText[p.status]}` +
    `${p.area ? `, område: ${p.area}` : ""}, av ${who(p.author)}` +
    `${p.takenBy ? `, tagen av ${who(p.takenBy)}` : ""}${p.commentCount ? `, ${p.commentCount} kommentarer` : ""}`
  );
}

const IdArg = z.string().uuid();

export const boardPostTool = defineTool({
  name: "board_post",
  description: "Sätt upp ett fynd eller en fråga på anslagstavlan. Inlägget syns för hela teamet: skriv inget privat.",
  schema: z.object({
    title: z.string().trim().min(1).max(200),
    body: z.string().trim().max(10000).optional(),
    area: z.string().trim().max(200).optional().describe("Utelämnat = ditt område."),
    kind: BoardNoteKindSchema.optional(),
  }),
  toolClass: "write",
  categories: [],
  statusLine: () => "Sätter upp ett inlägg på anslagstavlan …",
  summarize: (a) => `Sätt upp på anslagstavlan (syns för hela teamet): ${a.title}${a.body ? `\n${a.body}` : ""}`,
  async execute(args, ctx) {
    const author = await botAuthor(ctx);
    const post = await ctx.app.board.create(author, {
      title: args.title,
      body: args.body ?? "",
      area: args.area ?? null,
      kind: args.kind ?? "finding",
    });
    return `Inlägget är uppsatt på anslagstavlan och syns för hela teamet (id: ${post.id}).`;
  },
});

export const boardReadTool = defineTool({
  name: "board_read",
  description:
    "Läs anslagstavlan: de senaste inläggen (filter: typ, område, status, text) eller, med id eller ärendenummer, ett inlägg med kommentarer och historik.",
  schema: z.object({
    id: IdArg.optional(),
    number: z.number().int().min(1).optional().describe("Ärendets nummer (#12 → 12)."),
    kind: BoardPostKindSchema.optional().describe("task = ärenden."),
    area: z.string().trim().max(200).optional(),
    status: BoardPostStatusSchema.optional(),
    q: z.string().trim().max(200).optional(),
    limit: z.number().int().min(1).max(30).optional(),
  }),
  toolClass: "read",
  categories: [],
  returnsExternalContent: true,
  statusLine: () => "Läser anslagstavlan …",
  summarize: (a) => (a.id ? `Läs inlägget ${a.id}` : a.number ? `Läs ärende #${a.number}` : "Läs anslagstavlan"),
  async execute(args, ctx) {
    if (args.id || args.number) {
      const id = args.id ?? (await boardCall(() => ctx.app.board.findTaskByNumber(args.number!))).id;
      const { post, comments } = await boardCall(() => ctx.app.board.get(id));
      const t = post.task;
      return [
        line(post),
        post.body ? `\n${post.body}` : "",
        t ? `\nKlart när: ${t.expected}` : "",
        t?.affects ? `Berört: ${t.affects}` : "",
        t?.evidence ? `Senaste bevis: ${t.evidence}` : "",
        post.result ? `\nResultat: ${post.result}` : "",
        comments.length ? (t ? "\nHistorik:" : "\nKommentarer:") : "\nInga kommentarer.",
        ...comments.map((c) => `- ${commentKindText[c.kind] ? `${commentKindText[c.kind]} – ` : ""}${who(c.author)}: ${c.text}`),
      ]
        .filter(Boolean)
        .join("\n");
    }
    const { posts } = await ctx.app.board.list({
      kind: args.kind,
      area: args.area,
      status: args.status,
      q: args.q,
      limit: args.limit ?? 15,
    });
    if (posts.length === 0) return "Inga inlägg på anslagstavlan matchar.";
    return posts.map(line).join("\n");
  },
});

export const boardTakeTool = defineTool({
  name: "board_take",
  description: "Ta ett öppet inlägg på anslagstavlan (du tar hand om det).",
  schema: z.object({ id: IdArg }),
  toolClass: "write",
  categories: [],
  statusLine: () => "Tar inlägget …",
  summarize: (a) => `Ta inlägget ${a.id} på anslagstavlan`,
  async execute(args, ctx) {
    const author = await botAuthor(ctx);
    const post = await boardCall(() => ctx.app.board.take(author, args.id));
    return `Du har tagit inlägget "${post.title}".`;
  },
});

export const boardCommentTool = defineTool({
  name: "board_comment",
  description: "Kommentera ett inlägg på anslagstavlan.",
  schema: z.object({ id: IdArg, text: z.string().trim().min(1).max(5000) }),
  toolClass: "write",
  categories: [],
  statusLine: () => "Kommenterar på anslagstavlan …",
  summarize: (a) => `Kommentera inlägget ${a.id} (syns för hela teamet): ${a.text}`,
  async execute(args, ctx) {
    const author = await botAuthor(ctx);
    await boardCall(() => ctx.app.board.comment(author, args.id, args.text));
    return "Kommentaren är publicerad.";
  },
});

export const boardDoneTool = defineTool({
  name: "board_done",
  description: "Markera ett inlägg på anslagstavlan som klart (inte ärenden: de lämnas in med task_submit).",
  schema: z.object({ id: IdArg, result: z.string().trim().min(1).max(2000) }),
  toolClass: "write",
  categories: [],
  statusLine: () => "Markerar inlägget som klart …",
  summarize: (a) => `Markera inlägget ${a.id} som klart: ${a.result}`,
  async execute(args, ctx) {
    const author = await botAuthor(ctx);
    const post = await boardCall(() => ctx.app.board.done(author, args.id, args.result));
    return `Inlägget "${post.title}" är markerat som klart.`;
  },
});
