import { createHmac } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { it, expect } from "vitest";
import { connectRelayInbox } from "../src/automation/relay-subscription.js";
import { botConnectors, connectors, connectorConnections, messages, webhooks } from "../src/db/schema.js";
import { encryptSecret } from "../src/lib/crypto.js";
import { startHub } from "./support/harness.js";

it("registers exactly one subscription for every page with the bot owner's Relay account and verifies a round trip", async () => {
  const t = await startHub();
  let connectorId: string | undefined;
  try {
    const owner = await t.login("Martin");
    const bot = await owner.createBot(t);
    const { db, config } = t.hub.ctx;
    const cfg = { ...config, webOrigin: "https://stringer.notisenmedia.se" };
    const [relay] = await db.insert(connectors).values({ slug: "relay", name: "Notisen Relay", iconInitial: "R",
      iconColor: "#123456", kind: "remote", url: "https://relay.notisen.se/mcp", authMode: "user_secret" }).returning();
    connectorId = relay!.id;
    const settings = { botId: bot.id, ownerName: owner.user.name, botName: bot.name, register: true };
    const data = { connectorId: relay!.id, userId: owner.user.id };
    await db.insert(connectorConnections).values({ ...data, status: "connected", secretEnc: encryptSecret("synthetic-key", cfg.secretsKey) });
    let count = 0, tests = 0;
    let signing = "", address = "";
    const fake: typeof fetch = async (target, init) => {
      expect(init?.redirect).toBe("error");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer synthetic-key");
      const url = String(target);
      if (url === "https://relay.notisen.se/v1/webhooks/settings") {
        if (init?.method === "GET") return Response.json({ webhooks: count ? [
          { _id: "local", url: address, events: ["message.received"], accountIds: null, isActive: true },
        ] : [] });
        const payload = JSON.parse(String(init?.body));
        expect(payload.events).toEqual(["message.received"]);
        expect(payload.accountIds).toBeUndefined();
        address = payload.url;
        signing = payload.secret;
        expect(address).toMatch(/^https:\/\/stringer\.notisenmedia\.se\/api\/hooks\/[a-f0-9-]+$/);
        count++;
        return Response.json({ success: true, webhook: { secret: signing } });
      }
      expect(url).toBe("https://relay.notisen.se/v1/webhooks/test");
      expect(JSON.parse(String(init?.body))).toEqual({ webhookId: "local" });
      const body = JSON.stringify({ event: "webhook.test", id: "local", timestamp: t.hub.ctx.clock.now().toISOString() });
      const signed = createHmac("sha256", signing).update(body).digest("hex");
      const response = await fetch(t.baseUrl + new URL(address).pathname.slice(4), {
        method: "POST", headers: { "content-type": "application/json", "x-relay-signature": signed }, body,
      });
      tests++;
      return Response.json({ success: response.ok, statusCode: response.status });
    };
    await expect(connectRelayInbox(db, cfg, settings, fake)).rejects.toThrow("anslutning");
    await db.insert(botConnectors).values({ connectorId: relay!.id, botId: bot.id, access: "read_write" });
    await expect(connectRelayInbox(db, cfg, { ...settings, ownerName: "Annan" }, fake)).rejects.toThrow("ägare");
    await expect(connectRelayInbox(db, { ...cfg, webOrigin: "https://example.invalid" }, settings, fake)).rejects.toThrow("adress");
    const check = () => connectRelayInbox(db, cfg, { ...settings, register: false }, fake);
    expect(await check()).toMatchObject({ receiver: false, connected: false });
    const results = await Promise.all([1, 2].map(() => connectRelayInbox(db, cfg, settings, fake)));
    expect(count).toBe(1);
    expect(tests).toBe(2);
    expect(await check()).toMatchObject({ subscriptions: 1, allPages: true, connected: true });
    const hooks = await db.select().from(webhooks).where(and(eq(webhooks.botId, bot.id), eq(webhooks.relayInbox, true)));
    expect(hooks).toHaveLength(1);
    expect(await db.select().from(messages).where(eq(messages.webhookId, hooks[0]!.id))).toHaveLength(0);
    expect(JSON.stringify({ hooks, results })).not.toContain(signing);
    expect(JSON.stringify({ hooks, results })).not.toContain("synthetic-key");
  } finally {
    try {
      if (connectorId) await t.hub.ctx.db.delete(connectors).where(eq(connectors.id, connectorId));
    } finally { await t.close(); }
  }
});
