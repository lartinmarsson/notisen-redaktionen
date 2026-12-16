import { TaskPrioritySchema } from "@redaktionen/shared";
import { z } from "zod";
import { MAX_TASK_CHAIN } from "../../collab/board.js";
import { stockholmDate } from "../../lib/time.js";
import { defineTool, type RegisteredTool, ToolRefusal } from "../types.js";
import { boardCall, botAuthor } from "./board.js";

const IdArg = z.string().uuid();

/** "2026-12-24" = end of that day in Stockholm; otherwise an ISO time. */
export function parseDeadline(s: string): Date | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    for (const off of ["+01:00", "+02:00"]) {
      const d = new Date(`${s}T23:59:00${off}`);
      if (stockholmDate(d) === s) return d;
    }
    return null;
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Tasks ("ärenden"): a responsible bot, "Klart när", evidence and a check by someone else (another bot, or the
 * person who created it). The responsible bot and the checker are allowed as for ask_bot / hand_off (S-03);
 * they work with their own owners' tools, and their approvals go to their owners (S-05, S-12).
 */
export const taskCreateTool = defineTool({
  name: "task_create",
  description: "Teamärende utan privat data. En ansvarig per artikel.",
  schema: z.object({
    articleId: z.string().trim().min(1).max(64).optional().describe("Artikelnummer eller UUID."),
    title: z.string().trim().min(1).max(200),
    body: z.string().trim().max(10000).optional(),
    expected: z.string().trim().min(1).max(2000).describe("Klart när"),
    assignee: z.string().trim().min(1).max(200).optional().describe("Bot. Utelämnat = du."),
    verifier: z.string().trim().min(1).max(200).optional().describe("Annan bot än ansvarig."),
    priority: TaskPrioritySchema.optional(),
    deadline: z.string().trim().max(40).optional().describe("ÅÅÅÅ-MM-DD"),
    affects: z.string().trim().max(500).optional().describe("Sajter/system."),
  }),
  toolClass: "write",
  categories: [],
  statusLine: () => "Skapar ett ärende …",
  summarize: (a) => `Skapa ärende (syns för hela teamet): ${a.title}\nKlart när: ${a.expected}${a.assignee ? `\nAnsvarig: ${a.assignee}` : ""}`,
  async execute(args, ctx) {
    const author = await botAuthor(ctx);
    const deadline = args.deadline ? parseDeadline(args.deadline) : null;
    if (args.deadline && !deadline) throw new ToolRefusal("Deadline ska vara ÅÅÅÅ-MM-DD eller en ISO-tid.", "invalid_arguments");
    const pick = async (raw: string) => {
      const r = await ctx.app.exchanges.taskParty(author.bot.id, raw);
      if (r.kind !== "ok") throw new ToolRefusal(r.message, r.code);
      return r.party.bot;
    };
    const assignee = args.assignee ? await pick(args.assignee) : author.bot;
    const verifier = args.verifier ? await pick(args.verifier) : null;
    if (verifier && verifier.id === assignee.id) {
      throw new ToolRefusal("Kontrollanten får inte vara samma bot som den ansvariga. Välj en annan bot, eller ingen (då kontrollerar din ägare).", "board_conflict");
    }
    // S-09: no ping-pong — a bot already in the chain of tasks that led here gets no new task from it.
    const chain = [...(await ctx.app.board.taskChainForRun(ctx.runId, ctx.exchange?.chain ?? [])), author.bot.id];
    if (assignee.id !== author.bot.id && chain.slice(0, -1).includes(assignee.id)) {
      throw new ToolRefusal(
        `${assignee.name} finns redan i kedjan av ärenden som ledde hit, så ärendet skulle gå runt. Gör det själv eller be din ägare om hjälp.`,
        "ask_loop",
      );
    }
    if (chain.length > MAX_TASK_CHAIN) {
      throw new ToolRefusal(`Kedjan av ärenden är redan ${MAX_TASK_CHAIN} led lång, vilket är taket. Be din ägare om hjälp.`, "ask_too_deep");
    }
    const { post, started, reused } = await boardCall(() =>
      ctx.app.board.createTask(author, {
        title: args.title,
        articleId: args.articleId,
        body: args.body ?? "",
        area: null,
        expected: args.expected,
        priority: args.priority ?? "normal",
        deadline,
        affects: args.affects ?? null,
        assignee,
        verifier,
        chain,
      }),
    );
    const n = post.task!.number;
    if (reused) return `Ärende #${n} finns redan (id: ${post.id}). Inget nytt uppdrag startades. Gör inget dubbelarbete. Lägg bara till nya sakuppgifter med board_comment, utan privata uppgifter.`;
    return started
      ? `Ärende #${n} är skapat (id: ${post.id}) och ${assignee.name} har fått det i sin tråd. Fortsätt inte själv med uppgiften.`
      : `Ärende #${n} är skapat (id: ${post.id}) med dig som ansvarig. Lämna bevis med task_submit när det är klart.`;
  },
});

export const taskSubmitTool: RegisteredTool = {
  ...defineTool({
  name: "task_submit",
  description:
    "Lämna in ett ärende du är ansvarig för: bevis på vad du gjort och hur du själv kontrollerat det mot \"Klart när\". " +
    "Läs tillbaka berörd artikel efter ändringar. Ändra inte status till klart förrän ärendet är godkänt.",
  schema: z.object({ id: IdArg, evidence: z.string().trim().min(1).max(5000) }),
  toolClass: "write",
  categories: [],
  statusLine: () => "Lämnar in ärendet …",
  summarize: (a) => `Lämna in ärendet ${a.id} med bevis: ${a.evidence}`,
  async execute(args, ctx) {
    const author = await botAuthor(ctx);
    const { post, verifier } = await boardCall(() => ctx.app.board.submitTask(author, args.id, args.evidence));
    return verifier
      ? `Ärende #${post.task!.number} väntar nu på kontroll av ${verifier.name}.`
      : `Ärende #${post.task!.number} väntar nu på kontroll av ${post.author.userName}.`;
  },
  }),
  needsTaskRole: "assignee",
};

export const taskVerifyTool: RegisteredTool = {
  ...defineTool({
  name: "task_verify",
  description:
    "Kontrollera själv mot \"Klart när\" med verktyg och läs tillbaka berörd artikel, lita inte bara på beviset. Motivera avslag.",
  schema: z.object({
    id: IdArg,
    approve: z.boolean(),
    reason: z.string().trim().max(2000).optional().describe("Krävs vid underkänt: vad som saknas."),
  }),
  toolClass: "write",
  categories: [],
  statusLine: (a) => (a.approve ? "Godkänner ärendet …" : "Underkänner ärendet …"),
  summarize: (a) => `${a.approve ? "Godkänn" : "Underkänn"} ärendet ${a.id}${a.reason ? `: ${a.reason}` : ""}`,
  async execute(args, ctx) {
    if (!args.approve && !args.reason) throw new ToolRefusal("Skriv varför ärendet underkänns (reason).", "invalid_arguments");
    const author = await botAuthor(ctx);
    const { post, reassigned } = await boardCall(() => ctx.app.board.verifyTask(author, args.id, { approve: args.approve, reason: args.reason ?? null }));
    const n = post.task!.number;
    if (args.approve) return `Ärende #${n} är godkänt och klart.`;
    return reassigned
      ? `Ärende #${n} är underkänt och tillbaka hos ${post.takenBy?.botName ?? "den ansvariga"} med ditt skäl.`
      : `Ärende #${n} är underkänt ${post.task!.reopenCount} gånger och har fastnat: inga fler automatiska uppdrag startar. Ägaren ser det.`;
  },
  }),
  needsTaskRole: "verifier",
};
