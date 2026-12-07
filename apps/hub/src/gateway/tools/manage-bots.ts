import type { ConnectorAccess, Model, UpdateBotRequest } from "@redaktionen/shared";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { bots, connectors, users } from "../../db/schema.js";
import { AppError } from "../../lib/errors.js";
import { createBot, updateBot } from "../../services/bots.js";
import { listModels } from "../../services/providers.js";
import type { BotRow, UserRow } from "../../services/serialize.js";
import { defineTool, type RegisteredTool, type ToolContext, ToolError } from "../types.js";

/**
 * The main bot sets up its owner's bots when the owner asks: a new bot, or a change to one (itself included).
 * Both tools only propose. The owner sees exactly what will change on a card and says yes each time ("allow
 * always" stores no rule), so it is still the owner who gives a bot its tools and settings (L-08). Budgets are
 * not among the things these tools can touch.
 */

const TAINT_NOTE =
  "Uppdraget har läst innehåll utifrån (en webbsida, ett mejl eller en fil). Säg ja bara om det här är något du själv har bett om.";

const ACCESS_LABEL: Record<ConnectorAccess, string> = { off: "Av", read: "Läs", read_write: "Läs och skriv" };

const nameSchema = z.string().trim().min(1).max(40);
const profile = {
  label: z.string().trim().max(60).optional().describe("Kort etikett, t.ex. Ekonomi."),
  area: z.string().trim().max(300).optional().describe("Vad boten ansvarar för, en mening."),
  instructions: z.string().trim().min(1).max(20000).optional().describe("Botens hela instruktion. Ersätter den nuvarande."),
  model: z.string().trim().min(1).max(200).optional().describe("Modellens namn, som i team_overview."),
  browser: z.boolean().optional().describe("Webbläsaren på (true) eller av (false)."),
  apps: z
    .array(
      z.object({
        app: z.string().trim().min(1).max(80).describe("Appens namn, som under Appar."),
        access: z.enum(["off", "read", "read_write"]).describe("off = av, read = läs, read_write = läs och skriv."),
      }),
    )
    .max(30)
    .optional()
    .describe("Vilka appar boten får använda."),
};

const createSchema = z.object({ name: nameSchema.describe("Den nya botens namn."), ...profile });
const updateSchema = z.object({
  bot: nameSchema.describe("Namnet på boten som ska ändras. Ditt eget namn för dig själv."),
  name: nameSchema.optional().describe("Nytt namn."),
  ...profile,
});

type Profile = Pick<z.infer<typeof createSchema>, "label" | "area" | "instructions" | "model" | "browser" | "apps">;

interface Resolved {
  model: Model | null;
  apps: { id: string; name: string; access: ConnectorAccess }[];
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

async function ownedBots(ctx: ToolContext): Promise<BotRow[]> {
  return ctx.app.db.select().from(bots).where(and(eq(bots.ownerId, ctx.ownerId), eq(bots.archived, false))).orderBy(bots.createdAt);
}

async function owner(ctx: ToolContext): Promise<UserRow> {
  const [row] = await ctx.app.db.select().from(users).where(eq(users.id, ctx.ownerId));
  if (!row) throw new ToolError("Ägaren finns inte.");
  return row;
}

/** Names to ids. A Swedish problem (string) goes back to the model before any card is made. */
async function resolve(args: Profile, ctx: ToolContext): Promise<Resolved | string> {
  let model: Model | null = null;
  if (args.model) {
    const usable = await listModels(ctx.app.db, { onlyUsable: true, purpose: "chat" });
    model = usable.find((m) => same(m.displayName, args.model!) || same(m.name, args.model!)) ?? null;
    if (!model) {
      return `Det finns ingen modell som heter "${args.model}". Välj bland: ${usable.map((m) => m.displayName).join(", ") || "(inga)"}.`;
    }
  }
  const apps: Resolved["apps"] = [];
  if (args.apps?.length) {
    const all = await ctx.app.db
      .select({ id: connectors.id, name: connectors.name, slug: connectors.slug, enabled: connectors.enabled })
      .from(connectors)
      .orderBy(sql`lower(${connectors.name})`);
    for (const a of args.apps) {
      const hit = all.find((c) => same(c.name, a.app) || same(c.slug, a.app));
      if (!hit) return `Det finns ingen app som heter "${a.app}". Apparna heter: ${all.map((c) => c.name).join(", ") || "(inga)"}.`;
      if (!hit.enabled && a.access !== "off") return `Appen ${hit.name} är avstängd av en admin.`;
      apps.push({ id: hit.id, name: hit.name, access: a.access });
    }
  }
  return { model, apps };
}

function profileLines(args: Profile, r: Resolved): string[] {
  return [
    ...(args.label !== undefined ? [`Etikett: ${args.label || "(ingen)"}`] : []),
    ...(args.area !== undefined ? [`Område: ${args.area || "(inget)"}`] : []),
    ...(r.model ? [`Modell: ${r.model.displayName}`] : []),
    ...(args.browser !== undefined ? [`Webbläsare: ${args.browser ? "på" : "av"}`] : []),
    ...r.apps.map((a) => `${a.name}: ${ACCESS_LABEL[a.access]}`),
    ...(args.instructions !== undefined ? ["Instruktion:", args.instructions] : []),
  ];
}

/** One line for the tool call in the thread (no database). */
function brief(args: Profile & { name?: string }): string {
  return [
    ...(args.name ? [`namn ${args.name}`] : []),
    ...(args.label !== undefined ? ["etikett"] : []),
    ...(args.area !== undefined ? ["område"] : []),
    ...(args.model ? [`modell ${args.model}`] : []),
    ...(args.browser !== undefined ? [`webbläsare ${args.browser ? "på" : "av"}`] : []),
    ...(args.apps ?? []).map((a) => `${a.app} ${ACCESS_LABEL[a.access].toLowerCase()}`),
    ...(args.instructions !== undefined ? ["instruktion"] : []),
  ].join(", ");
}

async function applyApps(ctx: ToolContext, user: UserRow, bot: BotRow, apps: Resolved["apps"]): Promise<void> {
  for (const a of apps) await ctx.app.connectors.setAccess(user, bot, a.id, a.access);
}

function fail(err: unknown): never {
  if (err instanceof AppError) throw new ToolError(err.message);
  throw err;
}

export const createBotTool: RegisteredTool = {
  ...defineTool({
    name: "create_bot",
    description:
      "Skapa en ny bot åt din ägare, när ägaren ber om det: namn, etikett, område, instruktion, modell, webbläsare och appar. " +
      "Ägaren ser allt på ett kort och säger ja innan boten skapas. Bara huvudboten har verktyget.",
    schema: createSchema,
    toolClass: "write",
    categories: [],
    alwaysAsk: true,
    notForOtherOwners: true,
    taintNote: TAINT_NOTE,
    statusLine: () => "Föreslår en ny bot …",
    summarize: (args) => `Ny bot: ${args.name}`,
    async describeForApproval(args, ctx) {
      const r = await resolve(args, ctx);
      return [`Ny bot: ${args.name}`, ...(typeof r === "string" ? [] : profileLines(args, r))].join("\n");
    },
    async precheck(args, ctx) {
      if ((await ownedBots(ctx)).some((b) => same(b.name, args.name))) return `Din ägare har redan en bot som heter "${args.name}". Välj ett annat namn.`;
      const r = await resolve(args, ctx);
      return typeof r === "string" ? r : null;
    },
    async execute(args, ctx) {
      const r = await resolve(args, ctx);
      if (typeof r === "string") throw new ToolError(r);
      const user = await owner(ctx);
      try {
        let bot = await createBot(ctx.app, user, {
          name: args.name,
          label: args.label || null,
          area: args.area || null,
          instructions: args.instructions ?? null,
          ...(r.model ? { modelId: r.model.id } : {}),
        });
        if (args.browser) bot = await updateBot(ctx.app, user, bot, { browserEnabled: true }, ctx.botId);
        await applyApps(ctx, user, bot, r.apps);
        return `Ägaren sa ja. Boten ${bot.name} finns nu och har en egen tråd med ägaren. Lämna över arbete till den med hand_off eller fråga den med ask_bot.`;
      } catch (err) {
        fail(err);
      }
    },
  }),
  onlyPrimary: true,
  defaultRule: "ask",
};

export const updateBotTool: RegisteredTool = {
  ...defineTool({
    name: "update_bot",
    description:
      "Ändra inställningar på en av din ägares bots, eller på dig själv, när ägaren ber om det: namn, etikett, område, instruktion, " +
      "modell, webbläsare på eller av och vilka appar boten får använda. Ange bara det som ska ändras. " +
      "Ägaren ser ändringen på ett kort och säger ja innan något ändras. Bara huvudboten har verktyget.",
    schema: updateSchema,
    toolClass: "write",
    categories: [],
    alwaysAsk: true,
    notForOtherOwners: true,
    taintNote: TAINT_NOTE,
    statusLine: () => "Föreslår en ändring av en bot …",
    summarize: (args) => `Ändra boten ${args.bot}: ${brief(args) || "inget"}`,
    async describeForApproval(args, ctx) {
      const r = await resolve(args, ctx);
      return [
        `Ändra boten ${args.bot}`,
        ...(args.name ? [`Nytt namn: ${args.name}`] : []),
        ...(typeof r === "string" ? [] : profileLines(args, r)),
      ].join("\n");
    },
    async precheck(args, ctx) {
      const own = await ownedBots(ctx);
      const target = own.find((b) => same(b.name, args.bot));
      if (!target) return `Din ägare har ingen bot som heter "${args.bot}". Botarna heter: ${own.map((b) => b.name).join(", ")}.`;
      if (!brief(args)) return "Ange vad som ska ändras.";
      if (args.name && own.some((b) => b.id !== target.id && same(b.name, args.name!))) {
        return `Din ägare har redan en bot som heter "${args.name}". Välj ett annat namn.`;
      }
      const r = await resolve(args, ctx);
      return typeof r === "string" ? r : null;
    },
    async execute(args, ctx) {
      const target = (await ownedBots(ctx)).find((b) => same(b.name, args.bot));
      if (!target) throw new ToolError(`Din ägare har ingen bot som heter "${args.bot}".`);
      const r = await resolve(args, ctx);
      if (typeof r === "string") throw new ToolError(r);
      const user = await owner(ctx);
      const patch: UpdateBotRequest = {
        ...(args.name ? { name: args.name } : {}),
        ...(args.label !== undefined ? { label: args.label || null } : {}),
        ...(args.area !== undefined ? { area: args.area || null } : {}),
        ...(args.instructions !== undefined ? { instructions: args.instructions } : {}),
        ...(r.model ? { modelId: r.model.id } : {}),
        ...(args.browser !== undefined ? { browserEnabled: args.browser } : {}),
      };
      try {
        const bot = Object.keys(patch).length ? await updateBot(ctx.app, user, target, patch, ctx.botId) : target;
        await applyApps(ctx, user, bot, r.apps);
        const self = bot.id === ctx.botId;
        return `Ägaren sa ja. ${self ? "Dina inställningar" : `Boten ${bot.name}`} är ändrad${self ? "e" : ""}: ${brief(args)}.${
          self && args.browser ? " Webbläsarens verktyg finns från nästa steg; syns de inte än, be ägaren skriva igen." : ""
        }`;
      } catch (err) {
        fail(err);
      }
    },
  }),
  onlyPrimary: true,
  defaultRule: "ask",
};
