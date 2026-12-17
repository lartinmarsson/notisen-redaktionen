import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { bots, users, webhooks, connectors, connectorConnections, botConnectors } from "../db/schema.js";
import { decryptSecret, encryptSecret, randomToken } from "../lib/crypto.js";
import { logActivity } from "../services/activity.js";
import { relayInboxUrl } from "./relay-inbox.js";

const origin = "https://relay.notisen.se";
const hookSchema = z.object({
  _id: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  url: z.string(), events: z.array(z.string()), isActive: z.boolean(),
  accountIds: z.array(z.string()).nullish(),
});
const listSchema = z.object({ webhooks: z.array(hookSchema) });
const testSchema = z.object({ success: z.literal(true), statusCode: z.literal(200) });

export class RelaySetupError extends Error {}

export async function relayAccess(db: Db, botId: string, identity: { ownerId: string } | { botName: string; ownerName: string }) {
  const access = await db.select({ ownerId: bots.ownerId, key: connectorConnections.secretEnc })
    .from(bots).innerJoin(users, eq(users.id, bots.ownerId))
    .innerJoin(botConnectors, eq(botConnectors.botId, bots.id))
    .innerJoin(connectors, eq(connectors.id, botConnectors.connectorId))
    .innerJoin(connectorConnections, and(eq(connectorConnections.connectorId, connectors.id),
      eq(connectorConnections.userId, bots.ownerId)))
    .where(and(eq(bots.id, botId), "ownerId" in identity ? eq(bots.ownerId, identity.ownerId) :
      and(eq(bots.name, identity.botName), eq(users.name, identity.ownerName)),
      eq(bots.archived, false), isNull(users.deactivatedAt), eq(connectors.slug, "relay"),
      eq(connectors.enabled, true), eq(connectors.kind, "remote"), eq(connectors.url, origin + "/mcp"),
      eq(connectors.authMode, "user_secret"), eq(connectorConnections.status, "connected"),
      eq(botConnectors.access, "read_write")));
  return access.length === 1 ? access[0] : undefined;
}

/** Server-side only. The hub and Relay retain the same signing key. Neither
 * it nor the personal Relay key is sent to chat, audit events or stdout. */
export async function connectRelayInbox(db: Db, config: Pick<Config, "webOrigin" | "secretsKey">,
  options: { botId: string; ownerName: string; botName: string; register: boolean }, request = fetch) {
  if (config.webOrigin !== "https://stringer.notisenmedia.se") throw new RelaySetupError("Kontrollera Stringers publika adress.");
  const source = await relayAccess(db, options.botId, options);
  if (!source?.key) throw new RelaySetupError("Kontrollera botens ägare och anslutning till Notisen Relay.");
  const auth = "Bearer " + decryptSecret(source.key, config.secretsKey);
  const api = async (path: "/settings" | "/test", body?: Record<string, unknown>) => {
    const response = await request(origin + "/v1/webhooks" + path, {
      method: body ? "POST" : "GET", headers: { Authorization: auth, "content-type": "application/json" },
      redirect: "error", signal: AbortSignal.timeout(12000), ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) {
      const help = response.status === 403 ? " Kontrollera att nyckeln har read, publish och messages." : "";
      throw new RelaySetupError("Relay " + path + " svarade HTTP " + response.status + "." + help);
    }
    return await response.json() as unknown;
  };
  const list = async () => listSchema.parse(await api("/settings")).webhooks;
  // Serialize setup attempts per bot. Persist the receiver before the first
  // outbound write so an interrupted POST can be recovered by listing again.
  const hook = await db.transaction(async tx => {
    const [locked] = await tx.select({ id: bots.id }).from(bots)
      .where(and(eq(bots.id, options.botId), eq(bots.ownerId, source.ownerId), eq(bots.archived, false))).for("update");
    if (!locked) throw new RelaySetupError("Boten har ändrats.");
    const found = await tx.select().from(webhooks).where(and(eq(webhooks.botId, locked.id), eq(webhooks.relayInbox, true)));
    if (found.length > 1 || found[0]?.paused) throw new RelaySetupError("Kontrollera befintlig inkorg i Automatik.");
    if (found[0] || !options.register) return found[0];
    const [created] = await tx.insert(webhooks).values({
      ownerId: source.ownerId, botId: locked.id, relayInbox: true, name: "Facebook · Inkorg",
      task: "Avisera i den privata chatten när en Facebook-sida får ett nytt meddelande i Messenger.",
      secretEnc: encryptSecret("whsec_" + randomToken(), config.secretsKey), secretCreatedAt: new Date(), maxPerHour: 1000,
    }).returning();
    await logActivity(tx, { actorType: "system", type: "webhook.created", botId: locked.id, ownerId: source.ownerId,
      objectType: "webhook", objectId: created!.id, payload: { via: "relay-inbox" } });
    return created!;
  });
  if (!hook) {
    await list();
    return { connected: false, receiver: false, relayAccessible: true };
  }
  const url = relayInboxUrl(config.webOrigin, hook.id);
  return db.transaction(async tx => {
    // Limit this lock to installers. The live test needs the webhook row.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"relay-inbox:" + hook.id}))`);
    const match = async () => (await list()).filter(h => h.url === url);
    let subscriptions = await match();
    if (!subscriptions.length && options.register) {
      await api("/settings", { url, events: ["message.received"], name: ("Stringer · " + options.botName).slice(0, 50),
        secret: decryptSecret(hook.secretEnc, config.secretsKey), isActive: true });
      subscriptions = await match();
    }
    const sub = subscriptions[0];
    if (subscriptions.length !== 1 || !sub || sub.events.length !== 1 || sub.events[0] !== "message.received" ||
        sub.accountIds != null || !sub.isActive) throw new RelaySetupError("Ingen entydig aktiv prenumeration för alla sidor.");
    if (options.register) testSchema.parse(await api("/test", { webhookId: sub._id }));
    return { connected: true, receiver: true, event: sub.events[0], allPages: true,
      subscriptions: subscriptions.length, ...(options.register ? { verifiedTestHttp: 200 } : {}) };
  });
}
