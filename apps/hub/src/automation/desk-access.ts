import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import type { AppContext } from "../context.js";
import { bots, events, users, settings } from "../db/schema.js";
import { botBlockReason } from "../services/bots.js";
import { formatToolResult } from "../connectors/result.js";

// A server-side routine with a fixed set of operations. No incoming event,
// model answer or tool description can opt a bot or a Facebook account in.
const names = ["riks__get_front_page", "riks__set_front_page", "riks__get_article",
  "relay__get_account", "relay__list_posts", "relay__get_post", "relay__validate_post", "relay__create_post"] as const;
export type DeskTool = typeof names[number];
type Args = Record<string, unknown>;
export type Call = (name: DeskTool, args: Args) => Promise<unknown>;
const grantSchema = z.object({
  owner: z.string().uuid(), editor: z.string().uuid(), social: z.string().uuid(),
  account: z.string().regex(/^[a-f0-9]{24}$/), since: z.number(),
  pins: z.record(z.string(), z.string()),
});
export type DeskGrant = z.infer<typeof grantSchema>;
const setting = "notisen.desk.setting";
export const relayAccount = z.object({
  account: z.object({
    id: z.string(), slug: z.literal("notisen"),
    domain: z.literal("notisen.se"), platform: z.literal("facebook"), status: z.literal("active"),
    isActive: z.literal(true), enabled: z.literal(true), needsReconnection: z.literal(false)
  })
});

export async function activeDesk(app: AppContext) {
  const [row] = await app.db.select().from(settings).where(eq(settings.key, setting));
  return grantSchema.safeParse(row?.value).data;
}

async function resolve(app: AppContext, g: DeskGrant, name: DeskTool) {
  const relay = name.startsWith("relay__");
  const id = relay ? g.social : g.editor;
  const [account] = await app.db.select({ bot: bots }).from(bots).innerJoin(users, eq(users.id, bots.ownerId))
    .where(and(eq(bots.id, id), eq(bots.ownerId, g.owner), eq(bots.autonomy, "free"), eq(bots.archived, false),
      eq(bots.paused, false), isNull(users.deactivatedAt)));
  if (!account || await botBlockReason(app.db, account.bot) ||
    !(relay ? /^Rille [-–] Relay & Social$/u : /^Ricke Riks\b/u).test(account.bot.name))
    throw Error("Desk bot unavailable");
  const t = await app.connectors.resolveForBot(id, g.owner, name);
  const write = name === "riks__set_front_page" || name === "relay__create_post";
  if (!t || t.refusal || t.needsAuth || !t.tool.reviewed || !t.tool.connector?.reviewedHash ||
    t.connector.kind !== "remote" || t.connector.url !== (relay ? "https://relay.notisen.se/mcp" : "https://notisen.se/api/mcp") ||
    t.tool.toolClass !== (write ? "write" : "read") || t.tool.categories.some(c => !write || c !== "send_external"))
    throw Error("Desk tool not available: " + name);
  const rule = await app.gateway.effectiveRule(id, t.tool);
  if (!rule.enabled || rule.rule !== "allow" || rule.limits.length) throw Error("Desk access changed: " + name);
  const pin = [t.connector.id, t.connector.configVersion, t.tool.connector.reviewedHash].join("/");
  return { pin, t, bot: account.bot };
}

export function deskClient(app: AppContext, g: DeskGrant, signal: AbortSignal): Call {
  return async (name, args) => {
    const { pin, t } = await resolve(app, g, name);
    if (pin !== g.pins[name] || !t.tool.schema.safeParse(args).success) throw Error("Desk pin or schema changed: " + name);
    if (name === "relay__create_post" || name === "riks__set_front_page") {
      const current = await activeDesk(app);
      if (!current || current.since !== g.since || current.pins[name] !== pin ||
        current.account !== g.account || current.owner !== g.owner || current.editor !== g.editor || current.social !== g.social)
        throw Error("Desk disabled");
    }
    signal.throwIfAborted();
    const raw = await app.connectors.pool.callTool(t.connector.id, g.owner, name.split("__")[1]!, args,
      AbortSignal.any([signal, AbortSignal.timeout(18_000)]), undefined, t.connector.configVersion);
    const f = formatToolResult(raw, 900_000);
    if (f.isError || f.empty) throw Error("Desk tool failed: " + name);
    const data = JSON.parse(f.text);
    if (!data || data.error || data.ok === false || data.success === false) throw Error("Missing receipt: " + name);
    return data;
  };
}

// Installed once by the operator with explicit owner, bot and page IDs.
// Reconfiguration or revocation is preserved across releases and restarts.
export async function configureDesk(app: AppContext, input: Pick<DeskGrant, "owner" | "editor" | "social" | "account">, mode: "preview" | "enable" | "disable") {
  const g = grantSchema.parse({ ...input, since: Date.now(), pins: {} });
  const current = await activeDesk(app);
  if (current && (current.editor !== g.editor || current.social !== g.social || current.owner !== g.owner || current.account !== g.account))
    throw Error("Another desk is already enabled");
  if (mode !== "disable") {
    for (const name of names) g.pins[name] = (await resolve(app, g, name)).pin;
    const call = deskClient(app, g, AbortSignal.timeout(20_000));
    if (relayAccount.parse(await call("relay__get_account", { accountId: "notisen" })).account.id !== g.account)
      throw Error("Facebook account mismatch");
    if (mode === "preview") return g;
    if (current) return current;
  }
  const value = mode === "enable" ? g : { enabled: false };
  await app.db.transaction(async tx => {
    await tx.insert(settings).values({ key: setting, value }).onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
    await tx.insert(events).values({
      type: setting, actorType: "system", ownerId: g.owner,
      botId: g.editor, objectType: "bot", objectId: g.editor, payload: { mode, account: g.account, social: g.social }
    });
  });
  return g;
}
