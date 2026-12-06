import { SkillFieldsSchema } from "@redaktionen/shared";
import { z } from "zod";
import { AppError } from "../../lib/errors.js";
import { findBot } from "../../services/bots.js";
import { snapshotOf, skillText } from "../../skills/service.js";
import { defineTool, type RegisteredTool, ToolError, ToolRefusal } from "../types.js";

/**
 * R-10: the bot loads one of its owner's skills into the run. From then on the run uses it: the
 * skill's askTools ask every call (gateway) and its requirements join the self-check (forced on).
 * The skill is the owner's own text: an instruction, not outside content.
 */
export const useSkillTool: RegisteredTool = defineTool({
  name: "use_skill",
  description:
    "Hämta en av din ägares färdigheter (sparade sätt att göra en uppgift) och använd den i det här uppdraget: du får stegen och kraven. " +
    "Färdighetens namn står i dina instruktioner. Ett uppdrag använder högst en färdighet.",
  schema: z.object({ name: z.string().trim().min(1).max(100).describe("Färdighetens namn") }),
  toolClass: "read",
  categories: [],
  notInScan: true,
  statusLine: (a) => `Hämtar färdigheten ${a.name} …`,
  summarize: (a) => `Använd färdigheten "${a.name}"`,
  async execute(args, ctx) {
    const row = await ctx.app.skills.findUsable(ctx.botId, args.name);
    if (!row) throw new ToolRefusal(`Det finns ingen påslagen färdighet som heter "${args.name}".`, "skill_not_found");
    if (ctx.skill && ctx.skill.id !== row.id) {
      throw new ToolRefusal(`Uppdraget använder redan färdigheten "${ctx.skill.name}". Ett uppdrag använder högst en färdighet.`, "skill_in_use");
    }
    const skill = ctx.skill?.id === row.id ? ctx.skill : snapshotOf(row);
    return {
      text: `${skillText(skill)}\nFölj stegen i ordning. Kraven kontrolleras innan svaret levereras.`,
      imageIds: [],
      skill,
    };
  },
});

const proposeSchema = SkillFieldsSchema.extend({
  requirements: SkillFieldsSchema.shape.requirements.optional(),
  askTools: SkillFieldsSchema.shape.askTools.optional(),
});

function describeProposal(a: z.infer<typeof proposeSchema>): string {
  return [
    `Ny färdighet: ${a.name}`,
    `När den passar: ${a.description}`,
    "Steg:",
    ...a.steps.map((s, i) => `${i + 1}. ${s}`),
    "Krav på resultatet:",
    ...(a.requirements?.length ? a.requirements.map((r) => `- ${r}`) : ["- (inga)"]),
    `Frågar alltid först för: ${a.askTools?.length ? a.askTools.join(", ") : "(inga verktyg)"}`,
  ].join("\n");
}

/** Shown first on the card when the run has read outside content (like memory writes). */
export const SKILL_TAINT_NOTE =
  "Uppdraget har läst innehåll utifrån (till exempel en webbsida eller en fil) innan boten föreslog färdigheten. " +
  "En färdighet blir dina instruktioner till boten, så läs stegen noga – innehåll utifrån får aldrig bli instruktioner utan ditt godkännande.";

/**
 * R-09: a bot may propose a skill, never create one. The owner sees exactly the name, steps,
 * requirements and askTools on a card (and may edit them); only then is the skill saved.
 */
export const proposeSkillTool: RegisteredTool = {
  ...defineTool({
    name: "propose_skill",
    description:
      "Föreslå en ny färdighet för din ägare: ett sparat sätt att göra en återkommande uppgift (namn, en rad om när den passar, steg, krav på resultatet " +
      "och verktyg som alltid ska fråga först). Ägaren får ett kort och färdigheten sparas först när ägaren säger ja.",
    schema: proposeSchema,
    toolClass: "write",
    categories: [],
    alwaysAsk: true,
    notForOtherOwners: true,
    taintNote: SKILL_TAINT_NOTE,
    statusLine: () => "Föreslår en färdighet …",
    summarize: describeProposal,
    async describeForApproval(args, ctx) {
      const bot = await findBot(ctx.app.db, ctx.botId);
      const unknown = bot ? await ctx.app.skills.unknownTools(bot, args.askTools ?? []) : [];
      return unknown.length
        ? `${describeProposal(args)}\nObs: ${unknown.join(", ")} är inga verktyg som boten har; de sparas men har ingen verkan.`
        : describeProposal(args);
    },
    async precheck(args, ctx) {
      return (await ctx.app.skills.findAny(ctx.botId, args.name))
        ? `Boten har redan en färdighet som heter "${args.name}". Välj ett annat namn.`
        : null;
    },
    async execute(args, ctx) {
      const bot = await findBot(ctx.app.db, ctx.botId);
      if (!bot) throw new ToolError("Boten finns inte.");
      try {
        const skill = await ctx.app.skills.create(bot, args, { author: "bot", actorId: ctx.ownerId });
        return `Ägaren godkände färdigheten "${skill.name}" (version ${skill.version}). Den finns nu bland dina färdigheter.`;
      } catch (err) {
        if (err instanceof AppError) throw new ToolError(err.message);
        throw err;
      }
    },
  }),
  // Shown as "ask" in the tool list: it always is (alwaysAsk), whatever rule is stored.
  defaultRule: "ask",
};
