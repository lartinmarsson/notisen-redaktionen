import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { expect, it } from "vitest";
import { relayPreview } from "../src/automation/relay-preview.js";
import { botConnectors, connectors, connectorConnections, messages, webhookEvents, webhooks } from "../src/db/schema.js";
import { encryptSecret } from "../src/lib/crypto.js";
import { startHub } from "./support/harness.js";

it("previews only the owner's signed incoming items, including old notices and repeated stickers", async () => {
  const t = await startHub();
  let connectorId: string | undefined;
  try {
    const owner = await t.login("Martin");
    const bot = await owner.createBot(t);
    const { db, config } = t.hub.ctx;
    const [relay] = await db.insert(connectors).values({ slug: "relay", name: "Relay", iconInitial: "R",
      iconColor: "#123456", kind: "remote", url: "https://relay.notisen.se/mcp", authMode: "user_secret" }).returning();
    connectorId = relay!.id;
    await db.insert(botConnectors).values({ connectorId: relay!.id, botId: bot.id, access: "read_write" });
    await db.insert(connectorConnections).values({ connectorId: relay!.id, userId: owner.user.id,
      status: "connected", secretEnc: encryptSecret("synthetic-key", config.secretsKey) });
    const [hook] = await db.insert(webhooks).values({ botId: bot.id, ownerId: owner.user.id,
      relayInbox: true, name: "Messenger", task: "Avisera", secretEnc: encryptSecret("signed", config.secretsKey),
      secretCreatedAt: new Date(), maxPerHour: 1000 }).returning();

    const account = { id: "p1", platform: "facebook", displayName: "Nytt" };
    const conversation = { id: "thread1", platform: "messenger" };
    const ids = ["text", "both", ...Array.from({ length: 10 }, (_, n) => "sticker-" + n)];
    const text = "Meddelande med åäö och <b>text</b> [länk](https://example.invalid)";
    const media = (type: string, url: string, sticker_id?: string) => ({ type, payload: { url, sticker_id } });
    const file = "https://scontent.xx.fbcdn.net/sample.jpg?private=token";
    const incoming = ids.map((id, i) => ({
      id, direction: "in", fromName: "Läsaren", text: i > 1 ? "" : text, createdAt: new Date(Date.now() + i).toISOString(),
      attachments: i > 1 ? [media("image", file + i, "st1"), media("sticker", file + i, "st1")] :
        i === 1 ? [media("image", file), media("image", "https://scontent.xx.fbcdn.net.example.invalid/x"),
          media("image", "http://127.0.0.1/x"), media("video", file)] : [],
    }));
    for (const m of incoming) {
      const body = JSON.stringify({ event: "message.received", id: m.id, timestamp: t.hub.ctx.clock.now().toISOString(),
        account, conversation, message: { ...m, source: "webhook", platform: "messenger", conversationId: conversation.id } });
      const response = await fetch(t.baseUrl + "/hooks/" + hook!.id, { method: "POST", body,
        headers: { "content-type": "application/json", "x-relay-signature": createHmac("sha256", "signed").update(body).digest("hex") } });
      expect(response.status).toBe(202);
      // First two represent individual, already read chat rows.
      if (m.id === "text" || m.id === "both") await owner.post("/bots/" + bot.id + "/read", {});
    }
    const notices = await db.select().from(messages).where(eq(messages.webhookId, hook!.id)).orderBy(messages.createdAt);
    expect(notices).toHaveLength(3);
    const events = await db.select().from(webhookEvents).where(eq(webhookEvents.webhookId, hook!.id)).orderBy(webhookEvents.receivedAt);
    expect(events).toHaveLength(12);
    expect(JSON.stringify({ notices, events })).not.toMatch(/Läsaren|private=token|Meddelande med/);
    const old = JSON.parse(events[0]!.body);
    delete old.noticeId;
    delete old.noticeKey;
    await db.update(webhookEvents).set({ body: JSON.stringify(old) }).where(eq(webhookEvents.id, events[0]!.id));
    const photo = await sharp({ create: { width: 800, height: 600, channels: 3, background: "blue" } }).png().toBuffer();
    let images = 0;
    const fake: typeof fetch = async (target, init) => {
      expect(init?.redirect).toBe("error");
      expect(init?.method).toBe("GET");
      if (String(target).startsWith(file)) {
        images++;
        expect(new Headers(init?.headers).get("authorization")).toBeNull();
        return new Response(new Uint8Array(photo), { headers: { "content-type": "image/png" } });
      }
      expect(String(target)).toBe("https://relay.notisen.se/v1/inbox/conversations/thread1");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer synthetic-key");
      return Response.json({ account, conversation, messages: [
        { ...incoming[0], direction: "out", text: "utgående" },
        { ...incoming[0], id: "earlier", text: "från tidigare tråd" }, ...incoming, incoming[0]] });
    };
    const preview = (ids: string[]) => relayPreview(t.hub.ctx, bot.id, owner.user.id, ids, fake);
    const all = notices.map(m => m.id);
    expect((await preview([all[0]!])).entries.map(e => e.text)).toEqual([text]);
    const result = await preview(all);
    expect(result.sender).toBe("Läsaren");
    expect(result.entries).toHaveLength(12);
    expect(images).toBe(2);
    expect(result.images).toHaveLength(2);
    expect(result.images[0]).toMatch(/^data:image\/webp;base64,/);
    expect(result.entries[1]?.text).toBe(text);
    expect(result.entries[1]?.attachments.map(a => a.label)).toEqual(["Bild", "Bild", "Bild", "Video"]);
    expect(result.entries.slice(2).every(e => e.attachments.length === 1 && e.attachments[0]?.image === 1)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/private=token|utgående|från tidigare|synthetic-key|fbcdn/);
    expect((await owner.post("/bots/" + bot.id + "/relay-preview", { ids: all, url: file })).status).toBe(400);
    await expect(relayPreview(t.hub.ctx, bot.id, bot.id, all, fake)).rejects.toThrow();
    await expect(preview([all[0]!, bot.id])).rejects.toThrow();
    await db.delete(connectorConnections).where(eq(connectorConnections.connectorId, relay!.id));
    await expect(preview(all)).rejects.toThrow();
    expect(t.script.requests).toHaveLength(0);
  } finally {
    try {
      if (connectorId) await t.hub.ctx.db.delete(connectors).where(eq(connectors.id, connectorId));
    } finally { await t.close(); }
  }
});
