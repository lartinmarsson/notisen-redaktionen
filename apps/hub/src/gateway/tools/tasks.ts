import { TaskPrioritySchema } from "@redaktionen/shared";
import { z } from "zod";
import { MAX_TASK_CHAIN } from "../../collab/board.js";
import { stockholmDate } from "../../lib/time.js";
import { defineTool, ToolRefusal } from "../types.js";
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
  description:
    "Skapa ett ärende på anslagstavlan: en ansvarig bot, \"Klart när\" och en kontrollant som godkänner. " +
    "Är en annan bot ansvarig får den ärendet i sin tråd och börjar arbeta. Utan kontrollant kontrollerar din ägare.",
  schema: z.object({
    title: z.string().trim().min(1).max(200),
    body: z.string().trim().max(10000).optional(),
    expected: z.string().trim().min(1).max(2000).describe("Klart när: hur man ser att det är löst."),
    assignee: z.string().trim().min(1).max(200).optional().describe("Ansvarig bot (namn eller id). Utelämnat = du."),
    verifier: z.string().trim().min(1).max(200).optional().describe("Kontrollant: en annan bot än den ansvariga."),
    priority: TaskPrioritySchema.optional(),
    deadline: z.string().trim().max(40).optional().describe("ÅÅÅÅ-MM-DD eller ISO-tid."),
    affects: z.string().trim().max(500).optional().describe("Berörda sajter/system."),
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
    const { post, started } = await boardCall(() =>
      ctx.app.board.createTask(author, {
        title: args.title,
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
    return started
      ? `Ärende #${n} är skapat (id: ${post.id}) och ${assignee.name} har fått det i sin tråd. Fortsätt inte själv med uppgiften.`
      : `Ärende #${n} är skapat (id: ${post.id}) med dig som ansvarig. Lämna bevis med task_submit när det är klart.`;
  },
});

export const taskSubmitTool = defineTool({
  name: "task_submit",
  description:
    "Lämna in ett ärende du är ansvarig för: bevis på vad du gjort och hur du själv kontrollerat det mot \"Klart när\". " +
    "Ärendet väntar sedan på kontroll; säg aldrig att det är klart förrän det är godkänt.",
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
});

export const taskVerifyTool = defineTool({
  name: "task_verify",
  description:
    "Som kontrollant: godkänn eller underkänn ett ärende som väntar på kontroll. Kontrollera själv mot \"Klart när\" med dina verktyg " +
    "(läs sajten, sök …) – lita inte bara på beviset. Underkänn med ett konkret skäl.",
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
});
