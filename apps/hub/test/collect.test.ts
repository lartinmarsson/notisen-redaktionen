import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { signWebhook } from "../src/automation/webhooks.js";
import { reconcileCollect } from "../src/automation/collect-sync.js";
import { bots, botConnectors, connectorConnections, connectors, connectorTools, toolCalls, webhookEvents, webhooks } from "../src/db/schema.js";
import { collectNames, grantCollect, parseCollect } from "../src/gateway/collect.js";
import { webFetchTool, newsSourceHash } from "../src/gateway/tools/web-fetch.js";
import { sha256 } from "../src/lib/crypto.js";
import { startHub } from "./support/harness.js";

const url = "https://news.example.test/1";
const sample = { event: "story.collected", story_id: "sty_riks", verification: "passed", site: "notisen.se",
  stage: "collect", score: 70, needs_human: false, sources: [{ url, primary: true }] };

it.each([{ score: 69 }, { stage: "research" }, { site: "local.se" }, { test: true }, { verification: "failed" },
  { needs_human: true }, { sources: [{ url }] }, { story_id: "s" }])("ignores noneligible cards %o", patch => {
  expect(parseCollect(JSON.stringify({ ...sample, ...patch }))).toBeUndefined();
});

it("recognizes compact Leif deliveries that require the live risk check", () => {
  const compact = { ...sample, needs_human: undefined, requires_full_read: true };
  expect(parseCollect(JSON.stringify(compact))?.id).toBe(sample.story_id);
  expect(parseCollect(JSON.stringify({ ...compact, needs_human: true }))).toBeUndefined();
});

it("checks actual signed events, duplicate deliveries, failures and post-publication receipts", async () => {
  const t = await startHub();
  const { db, connectors: apps } = t.hub.ctx;
  const image = { src: "images/bank", credit: "Bildbanken" };
  const writes: string[] = [];
  let id = "", article = "", live = false, done = false;
  const source = vi.spyOn(webFetchTool, "execute").mockImplementation(async (_args, ctx) => ({
    text: "Kontrollerade uppgifter.", imageIds: [],
    articleReceipt: { site: "web", action: "inspect", ownerId: ctx.ownerId, article: newsSourceHash(url)! },
  }));
  vi.spyOn(apps.pool, "warm").mockResolvedValue(undefined);
  vi.spyOn(apps.pool, "listTools").mockResolvedValue([]);
  vi.spyOn(apps.pool, "callTool").mockImplementation(async (_app, _owner, name, args) => {
    const reply = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v) }] });
    if (name === "story") return reply({ id, status: done ? "published" : "collect", newsvalue: 70,
      risk: { needs_human: false }, sources: [{ url }], grok: { status: done ? "published" : null, nextgen_id: done ? article : null } });
    if (name === "search_images") return reply({ images: [{ public_id: image.src, credit: image.credit }] });
    if (name === "search_articles") return reply({ articles: id === "sty_existing" ? [{ event_id: id }] : [] });
    if (name === "get_article") return reply({ article: { id: article, title: "Test", sources: [{ url }], status: live ? "published" : "draft", event_id: id,
      category: "ekonomi", author_slug: "martin-larsson", image_ok: true, image: id === "sty_lost" ? null : image,
      visible_to_readers: live && id !== "sty_invisible", url: "https://notisen.se/ekonomi/bank" } });
    writes.push(name);
    if (name === "create_article") return reply({ article: { id: article, status: "draft" } });
    if (name === "publish_article" && args.id === article) live = true;
    if (name === "set_status" && live && args.story_id === id && args.nextgen_id === article && args.status === "published")
      done = id !== "sty_nosync";
    return reply({ ok: true, story_id: id, status: "published" });
  });
  try {
    const owner = await t.login("Martin");
    const bot = await owner.createBot(t, { startWithoutApps: true });
    await db.update(bots).set({ autonomy: "free", selfCheck: "off", toolLoading: "search" }).where(eq(bots.id, bot.id));
    for (const [slug, endpoint] of [["leif", "https://leif.srv1589190.hstgr.cloud/mcp"], ["riks", "https://notisen.se/api/mcp"]] as const) {
      const connectorId = randomUUID();
      await db.insert(connectors).values({ id: connectorId, name: slug, slug, authMode: "oauth", kind: "remote",
        iconInitial: "S", iconColor: "#123456", url: endpoint });
      await db.insert(connectorConnections).values({ connectorId, userId: owner.user.id, status: "connected" });
      await db.insert(botConnectors).values({ botId: bot.id, connectorId, access: "read_write" });
      for (const modelName of collectNames) {
        if (!modelName.startsWith(slug + "__")) continue;
        const name = modelName.split("__")[1]!;
        const toolClass = slug === "leif" || ["create_article", "publish_article"].includes(name) ? "write" : "read";
        await db.insert(connectorTools).values({ connectorId, name, modelName, description: name,
          reviewed: true, reviewedHash: sha256(name), contentHash: sha256(name),
          toolClass, suggestedClass: toolClass, categories: toolClass === "read" ? [] : ["send_external"],
          suggestedCategories: [], inputSchema: { type: "object", properties: {}, additionalProperties: true } });
      }
    }
    const task = "Läs verifierade händelser för Notisen";
    const call = (name: string, args: Record<string, unknown>) => ({ toolCalls: [{ name, args }] });
    for (const scenario of ["success", "missing", "lost", "invisible", "nosync", "existing", "wrong", "stalled"]) {
      id = "sty_" + scenario;
      article = randomUUID();
      live = done = false;
      writes.length = 0;
      const { webhook, secret } = (await owner.post("/bots/" + bot.id + "/webhooks", { name: id, task })).body;
      await grantCollect(db, { ownerId: owner.user.id, botId: bot.id, hookId: webhook.id, automatic: true, taskHash: sha256(task) });
      const publish = () => t.script.push(call("leif__story", { id }), call("web_fetch", { url }), call("riks__search_articles", { query: "bank" }),
        call("riks__search_images", { query: "bank" }), call("riks__create_article", { event_id: scenario === "wrong" ? "sty_fake" : id,
          title: "Test", lede: "En nyhet", content_html: "<p>Artikel</p>", status: "draft", image_ok: true,
          author_slug: "martin-larsson", image: scenario === "missing" ? null : image }), { text: "Klar" });
      if (scenario === "stalled") t.script.push(call("leif__story", { id }), { text: "Signaturen kunde inte verifieras." });
      else publish();
      const body = JSON.stringify({ ...sample, story_id: id });
      let ts = String(Math.floor(Date.now() / 1000));
      const send = (suffix = "") => fetch(t.baseUrl + "/hooks/" + webhook.id, { method: "POST", body, headers: { "content-type": "application/json",
        "x-redaktionen-timestamp": ts, "x-redaktionen-signature": signWebhook(secret, ts, body),
        "x-redaktionen-event-id": "leif:notisen.se:collect:" + id + suffix } });
      expect((await send()).status).toBe(202);
      await send();
      const events = () => db.select().from(webhookEvents).where(eq(webhookEvents.webhookId, webhook.id));
      await vi.waitFor(async () => expect(["completed", "failed"]).toContain((await events())[0]?.status), { timeout: 10000 });
      const rows = await events();
      expect(rows).toHaveLength(1);
      const calls = await db.select().from(toolCalls).where(eq(toolCalls.runId, rows[0]!.runId!));
      const debug = JSON.stringify(calls.map(c => [c.tool, c.outcome, c.error, c.editorial?.collect?.phase]));
      expect(writes, id + debug).toEqual(["success", "nosync"].includes(scenario) ? ["create_article", "publish_article", "set_status"]
        : scenario === "invisible" ? ["create_article", "publish_article"] : scenario === "lost" ? ["create_article"] : []);
      expect(rows[0]!.status, id + debug).toBe(scenario === "success" ? "completed" : "failed");
      expect(done).toBe(scenario === "success");
      if (scenario === "success" || scenario === "nosync") {
        writes.length = 0;
        await reconcileCollect(t.hub.ctx);
        await reconcileCollect(t.hub.ctx);
        expect(writes, debug).toEqual(scenario === "success" ? [] : ["set_status"]);
      }
      if (scenario === "stalled" || scenario === "success") {
        const [h] = await db.select().from(webhooks).where(eq(webhooks.id, webhook.id));
        const retryRunId = rows[0]!.runId!;
        const grant = grantCollect(db, { ownerId: owner.user.id, botId: bot.id, hookId: webhook.id, automatic: false,
          taskHash: sha256(h!.task), retryRunId });
        if (scenario === "success") {
          await expect(grant).rejects.toThrow("före skrivning");
          continue;
        }
        await grant;
        publish();
        ts = String(Number(ts) + 1);
        expect((await send(":retry:" + retryRunId)).status).toBe(202);
        await vi.waitFor(async () => expect((await events()).some(e => e.status === "completed")).toBe(true), { timeout: 10000 });
        expect(writes).toEqual(["create_article", "publish_article", "set_status"]);
      }
    }
  } finally { source.mockRestore(); await t.close(); }
}, 60000);
