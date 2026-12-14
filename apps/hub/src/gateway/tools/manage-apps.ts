import { eq } from "drizzle-orm";
import { z } from "zod";
import { users } from "../../db/schema.js";
import { AppError } from "../../lib/errors.js";
import { defineTool, type RegisteredTool, ToolError } from "../types.js";

/**
 * An admin's main bot adds an app (an MCP server) when its owner asks and gives the name and the address.
 * Like create_bot it only proposes: the owner sees exactly what will be added on a card and says yes each time
 * ("allow always" stores no rule), and only an admin's bot can, because an app is there for everybody (L-08).
 *
 * A key never goes through the bot. A message in the chat is sent to the model's provider and stays in the
 * conversation in clear text (G-10), so the tool has no argument for one: the app is added with "own key per
 * person", and the owner pastes the key into the app's own field under Appar, where it is stored encrypted.
 */

const TAINT_NOTE =
  "Uppdraget har läst innehåll utifrån (en webbsida, ett mejl eller en fil). Säg ja bara om det här är något du själv har bett om.";

const SIGN_IN = { none: "ingen inloggning", key: "egen nyckel per person", oauth: "inloggning hos tjänsten (OAuth)" } as const;
const MODE = { none: "none", key: "user_secret", oauth: "oauth" } as const;

/** Something that looks like a key or a token: never stored in a name, a description or an address. */
const SECRET_LIKE = /\b(?:sk|pk|ndk|crm|xox[abps]|gh[pousr]|key|tok)[_-][A-Za-z0-9_-]{16,}\b|\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/i;

const schema = z.object({
  name: z.string().trim().min(2).max(40).describe('Appens namn, t.ex. "Notisen Desk".'),
  url: z.string().trim().min(1).max(2000).describe("MCP-serverns adress, t.ex. https://desk.exempel.se/api/mcp"),
  sign_in: z
    .enum(["none", "key", "oauth"])
    .describe("none = ingen inloggning. key = en API-nyckel (skickas som Authorization: Bearer). oauth = man loggar in hos tjänsten."),
  description: z.string().trim().max(500).optional().describe("En mening om vad appen är till för. Visas för alla under Appar."),
  key_label: z.string().trim().max(60).optional().describe('Med key: vad fältet för nyckeln ska heta, t.ex. "Desk-nyckel (börjar med ndk_)".'),
});
type Args = z.infer<typeof schema>;

function problem(args: Args): string | null {
  let url: URL;
  try {
    url = new URL(args.url);
  } catch {
    return `"${args.url}" är ingen giltig adress. Ange hela adressen, t.ex. https://desk.exempel.se/api/mcp.`;
  }
  if (url.username || url.password) return "Adressen får inte innehålla användarnamn eller lösenord.";
  if ([args.name, args.url, args.description ?? "", args.key_label ?? ""].some((v) => SECRET_LIKE.test(v))) {
    return "Det ser ut som en nyckel i uppgifterna. Ta aldrig med nyckeln: appen läggs upp utan den, och ägaren klistrar in nyckeln själv under Appar.";
  }
  return null;
}

export const addAppTool: RegisteredTool = {
  ...defineTool({
    name: "add_app",
    description:
      "Lägg upp en ny app (en MCP-server) under Appar, när din ägare ber om det och ger dig namn och adress. " +
      "Ägaren ser allt på ett kort och säger ja innan appen läggs upp. " +
      "Ta aldrig emot eller skicka med en nyckel eller ett lösenord: ägaren klistrar in nyckeln själv under Appar efteråt, eller loggar in där. " +
      "Bara en admins huvudbot kan lägga upp appar.",
    schema,
    toolClass: "write",
    categories: [],
    alwaysAsk: true,
    notForOtherOwners: true,
    taintNote: TAINT_NOTE,
    statusLine: () => "Föreslår en ny app …",
    summarize: (args) => `Ny app: ${args.name}`,
    describeForApproval: async (args) =>
      [
        `Ny app: ${args.name}`,
        `Adress: ${args.url}`,
        `Inloggning: ${SIGN_IN[args.sign_in]}`,
        ...(args.description ? [`Beskrivning: ${args.description}`] : []),
        "Appen blir synlig för alla under Appar. Ingen bot får använda den förrän dess ägare slår på den.",
      ].join("\n"),
    async precheck(args, ctx) {
      const [user] = await ctx.app.db.select().from(users).where(eq(users.id, ctx.ownerId));
      if (user?.role !== "admin") return "Bara en admin kan lägga upp appar. Be en admin göra det under Inställningar → Kopplingar.";
      return problem(args);
    },
    async execute(args, ctx) {
      const [user] = await ctx.app.db.select().from(users).where(eq(users.id, ctx.ownerId));
      if (!user || user.role !== "admin") throw new ToolError("Bara en admin kan lägga upp appar.");
      const wrong = problem(args);
      if (wrong) throw new ToolError(wrong);
      const svc = ctx.app.connectors;
      let row;
      try {
        row = await svc.create(user, {
          name: args.name,
          kind: "remote",
          url: args.url,
          transport: "auto",
          description: args.description || null,
          auth: { mode: MODE[args.sign_in], ...(args.sign_in === "key" && args.key_label ? { secretLabel: args.key_label } : {}) },
        });
      } catch (err) {
        if (err instanceof AppError) throw new ToolError(err.message);
        throw err;
      }
      if (args.sign_in !== "none") {
        const how = args.sign_in === "key" ? "klistra in sin nyckel" : "logga in hos tjänsten";
        return (
          `Ägaren sa ja. Appen ${row.name} finns nu under Appar. Be ägaren öppna Appar → ${row.name} → Koppla och ${how}; då hämtas verktygen. ` +
          "Därefter granskar en admin verktygen, och du kan ge en bot appen med update_bot. Be aldrig om nyckeln i chatten."
        );
      }
      try {
        const out = await svc.sync(row.id, user.id, { type: "user", user });
        return `Ägaren sa ja. Appen ${row.name} finns nu under Appar med ${out.added.length} verktyg. En admin granskar verktygen, och du kan ge en bot appen med update_bot.`;
      } catch (err) {
        return `Ägaren sa ja. Appen ${row.name} finns nu under Appar, men verktygen kunde inte hämtas: ${(err as Error).message} Ägaren kan försöka igen med Synka verktyg under Inställningar → Kopplingar.`;
      }
    },
  }),
  onlyPrimary: true,
  defaultRule: "ask",
};
