import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { signWebhook } from "../src/automation/webhooks.js";
import { reconcileCollect } from "../src/automation/collect-sync.js";
import { bots, botConnectors, connectorConnections, connectors, connectorTools, notifications, suggestions, toolCalls, webhookEvents, webhooks } from "../src/db/schema.js";
import { collectNames, grantCollect, parseCollect } from "../src/gateway/collect.js";
import { webFetchTool, newsIndex, newsSourceHash } from "../src/gateway/tools/web-fetch.js";
import { newsOriginal } from "../src/gateway/news-original.js";
import { sha256 } from "../src/lib/crypto.js";
import { startHub } from "./support/harness.js";
import { illustrator } from "./support/illustrator.js";
import { mapPlace, uploadedId } from "../src/gateway/news-illustration.js";
import * as maps from "../src/gateway/tools/create-map.js";
import { TINY_PNG_B64 } from "./support/fake-openai.js";

it("only maps an unambiguous public locality requested for this headline", () => {
  const title = "Vägen mellan Växjö och Finnerödja";
  expect(mapPlace(title, ["landsväg", "Karta Finnerödja"])).toBe("Finnerödja");
  for (const q of [["karta Växjö", "karta Finnerödja"], ["karta Finnerödja 12"], ["karta Örebro"], ["karta Väx"]])
    expect(mapPlace(title, q)).toBeNull();
  const village = { name: "Finnerödja", addresstype: "village" };
  expect(maps.singleLocality([village], "Finnerödja")).toBe(true);
  expect(maps.singleLocality([village, village], "Finnerödja")).toBe(false);
  expect(maps.singleLocality([village], "Växjö")).toBe(false);
  expect(maps.singleLocality([{ ...village, addresstype: "road" }], "Finnerödja")).toBe(false);
});

function bildResponse(src: string) {
  const image = { id: randomUUID(), public_id: src, url: `https://res.cloudinary.com/notisen/image/upload/v7/${src}.jpg` };
  return {
    content: [{ type: "text" as const, text: `Bilden är uppladdad till images/editorial. Bild-ID: ${image.id}\nURL: ${image.url}` }],
    structuredContent: { image },
  };
}

it("reads the structured Bildnotisen receipt alongside prose and rejects missing or conflicting evidence", () => {
  const src = "images/editorial/Sample_1";
  const receipt = bildResponse(src);
  expect(uploadedId(receipt)).toBe(src);
  expect(uploadedId({ content: [{ type: "text", text: JSON.stringify({ public_id: src }) }] })).toBe(src);
  for (const bad of [
    { ...receipt, isError: true },
    { content: receipt.content },
    { ...receipt, structuredContent: { success: false, public_id: src } },
    { ...receipt, structuredContent: { image: { id: randomUUID() } } },
    { ...receipt, content: bildResponse(src + "2").content },
    { ...receipt, content: [{ type: "text", text: JSON.stringify({ public_id: src + "2" }) }] },
    { ...receipt, content: [{ type: "text", text: JSON.stringify({ error: "failed" }) }] },
  ]) expect(() => uploadedId(bad)).toThrow();
});

it("accepts only unambiguous editorial upload receipts", () => {
  const src = "images/editorial/Gaza_1";
  for (const data of [{ public_id: src }, { image: { publicId: src } },
    { secure_url: "https://res.cloudinary.com/notisen/image/upload/v7/" + src + ".jpg" }])
    expect(uploadedId({ structuredContent: data })).toBe(src);
  for (const data of [{ public_id: "images/bank" }, { public_id: src, success: false },
    { public_id: src, image: { publicId: src + "2" } }, { url: "https://invalid.example/" + src }])
    expect(() => uploadedId({ structuredContent: data })).toThrow();
});

const url = "https://news.example.test/1";
const feed = "https://news.un.org/feed/view/en/story/2026/12/1169066";
const original = "https://news.un.org/en/story/2026/12/1169066";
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

it("recognizes the UN's English article route without equating unrelated sources", () => {
  expect(newsIndex(feed)).toBe(original);
  expect(newsIndex(original)).toBe(original);
  for (const other of [feed + "?q=1", feed + "1", feed + "/other", feed.replace("/12/", "/13/"),
    feed.replace("/en/", "/ar/"), feed.replace("news.un.org", "news.un.org.test"), feed.replace("https:", "http:")]) {
    expect(newsOriginal(other)).toBe(other);
  }
  // Historical matching against a different delivery still uses the original URL.
  const signed = JSON.stringify({ ...sample, sources: [{ url: feed, primary: true }] });
  expect(parseCollect(signed)?.sources).toEqual([newsSourceHash(feed)]);
  expect(newsIndex("https://www.smhi.se/vader/varningar-och-brandrisk/varningar-och-meddelanden"))
    .toBe("https://www.smhi.se/vader/prognoser-och-varningar/varningar-och-meddelanden");
  const local = "https://www.smhi.se/vader/varningar-och-brandrisk/varningar?place=123";
  expect(newsIndex(local)).toBe(local);
});

it("checks actual signed events, duplicate deliveries, failures and post-publication receipts", async () => {
  const t = await startHub();
  const { db, connectors: apps } = t.hub.ctx;
  const image = { src: "images/bank", credit: "Bildbanken" };
  const writes: string[] = [];
  const fixtures: string[] = [];
  let sketch: Awaited<ReturnType<typeof illustrator>> | undefined;
  const pencilByline = "Illustration: Notisens bildrobot";
  const art = { src: "images/editorial/first", credit: pencilByline };
  const cartography = vi.spyOn(maps, "renderLocalityMap").mockResolvedValue(null);
  let id = "", article = "", live = false, done = false;
  const source = vi.spyOn(webFetchTool, "execute").mockImplementation(async (_args, ctx) => ({
    text: "Kontrollerade uppgifter.", imageIds: [],
    articleReceipt: { site: "web", action: "inspect", ownerId: ctx.ownerId, article: newsSourceHash(newsIndex(String(_args.url)))! },
  }));
  vi.spyOn(apps.pool, "warm").mockResolvedValue(undefined);
  vi.spyOn(apps.pool, "listTools").mockResolvedValue([]);
  vi.spyOn(apps.pool, "callTool").mockImplementation(async (_app, _owner, name, args) => {
    const reply = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v) }] });
    if (name === "upload_image") {
      expect(_app).toBe(sketch?.connectorId);
      expect(args.image_base64).toMatch(/^data:image\/jpeg;base64,/);
      expect(args.byline).toBe(art.credit);
      expect(args.image_url).toBeUndefined();
      writes.push(name);
      return id === "sty_broken" ? reply({ ok: false }) : bildResponse(art.src);
    }
    if (name === "create_article" && writes.includes("upload_image")) expect(args).toMatchObject({ image: art, image_ok: true });
    if (name === "story" && id === "sty_unread") return reply({ error: "unavailable" });
    if (name === "story") return reply({ id, status: done ? "published" : "collect", newsvalue: 70,
      risk: { needs_human: ["sty_manual", "sty_compact"].includes(id) || (id === "sty_late" && writes.includes("create_article")) },
      sources: [{ url: id.startsWith("sty_un_") ? feed : url }], grok: { status: done ? "published" : null, nextgen_id: done ? article : null } });
    if (name === "search_images") return reply({ images: [{ public_id: image.src, credit: image.credit }] });
    if (name === "search_articles") return reply({ articles: id === "sty_existing" ? [{ event_id: id }] : [] });
    if (name === "get_article") return reply({ article: { id: article, title: "Test", sources: [{ url }], status: live ? "published" : "draft", event_id: id,
      category: "ekonomi", author_slug: "martin-larsson", image_ok: true, image: id === "sty_lost" ? null : writes.includes("upload_image") ? art : image,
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
      fixtures.push(connectorId);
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
    for (const scenario of ["success", "un_same", "un_other", "missing", "lost", "invisible", "nosync", "existing", "wrong", "stalled", "sketch", "map", "fallback", "broken", "repeat", "limit"]) {
      const location = scenario === "map" || scenario === "fallback";
      const illustrate = location || ["sketch", "broken", "repeat", "limit"].includes(scenario);
      cartography.mockClear();
      art.credit = scenario === "map" ? "© OpenStreetMap contributors" : pencilByline;
      if (scenario === "map") cartography.mockResolvedValueOnce(Buffer.from(TINY_PNG_B64, "base64"));
      if (scenario === "fallback") cartography.mockRejectedValueOnce(new Error("Map unavailable"));
      if (scenario === "sketch") sketch = await illustrator(t, owner, bot.id, fixtures[1]!);
      if (scenario === "limit") sketch!.render.mockRejectedValueOnce(new Error("HTTP 429"));
      sketch?.render.mockClear();
      id = "sty_" + scenario;
      article = randomUUID();
      live = done = false;
      writes.length = 0;
      const { webhook, secret } = (await owner.post("/bots/" + bot.id + "/webhooks", { name: id, task })).body;
      await grantCollect(db, { ownerId: owner.user.id, botId: bot.id, hookId: webhook.id, automatic: true, taskHash: sha256(task) });
      const readUrl = scenario === "un_same" ? original : scenario === "un_other" ? original.slice(0, -1) + "7" : url;
      const publish = () => t.script.push(call("leif__story", { id }), call("web_fetch", { url: readUrl }), call("riks__search_articles", { query: "bank" }),
        call("riks__search_images", { query: "bank" }), ...(illustrate ? [call("riks__search_images", { query: location ? "karta Växjö" : scenario === "repeat" ? " Bank " : "sedlar" })] : []),
        call("riks__create_article", { event_id: scenario === "wrong" ? "sty_fake" : id,
          title: location ? "Test i Växjö" : "Test", lede: "En nyhet", content_html: "<p>Artikel</p>", status: "draft", image_ok: !illustrate,
          author_slug: "martin-larsson", image: illustrate || scenario === "missing" ? null : image }), { text: "Klar" });
      if (scenario === "stalled") t.script.push(call("leif__story", { id }), { text: "Signaturen kunde inte verifieras." });
      else publish();
      const body = JSON.stringify({ ...sample, story_id: id,
        sources: [{ url: scenario.startsWith("un_") ? feed : url, primary: true }] });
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
      if (illustrate) {
        expect(writes, debug).toEqual(location || scenario === "sketch" ? ["upload_image", "create_article", "publish_article", "set_status"]
          : scenario === "broken" ? ["upload_image"] : []);
        expect(cartography).toHaveBeenCalledTimes(location ? 1 : 0);
        expect(sketch!.render).toHaveBeenCalledTimes(scenario === "repeat" || scenario === "map" ? 0 : 1);
        expect(done).toBe(location || scenario === "sketch");
        const cards = await db.select().from(suggestions).where(eq(suggestions.dedupeKey, "desk-image:" + rows[0]!.runId));
        expect(cards).toHaveLength(["broken", "limit"].includes(scenario) ? 1 : 0);
        expect(JSON.stringify(calls)).not.toContain("base64,");
        continue;
      }
      if (scenario === "un_other") {
        expect(rows[0]!.error).toContain("Primärkällan");
        expect(rows[0]!.error).not.toContain("bild");
      }
      expect(writes, id + debug).toEqual(["success", "un_same", "nosync"].includes(scenario) ? ["create_article", "publish_article", "set_status"]
        : scenario === "invisible" ? ["create_article", "publish_article"] : scenario === "lost" ? ["create_article"] : []);
      const confirmed = scenario === "success" || scenario === "un_same";
      expect(rows[0]!.status, id + debug).toBe(confirmed ? "completed" : "failed");
      expect(done).toBe(confirmed);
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
    for (const scenario of ["manual", "cleared", "unread", "compact", "late"]) {
      id = "sty_" + scenario;
      article = randomUUID();
      live = done = false;
      writes.length = 0;
      const { webhook, secret } = (await owner.post("/bots/" + bot.id + "/webhooks", { name: id, task })).body;
      await grantCollect(db, { ownerId: owner.user.id, botId: bot.id, hookId: webhook.id, automatic: true, taskHash: sha256(task) });
      if (scenario === "compact" || scenario === "late") t.script.push(call("leif__story", { id }));
      if (scenario === "late") t.script.push(call("web_fetch", { url }), call("riks__search_articles", { query: "bank" }),
        call("riks__search_images", { query: "bank" }), call("riks__create_article", { event_id: id,
          title: "Test", lede: "En nyhet", content_html: "<p>Artikel</p>", status: "draft", image_ok: true,
          author_slug: "martin-larsson", image }));
      const body = JSON.stringify({ ...sample, story_id: id, title: "LKAB " + scenario, uncertainties: ["Vad står i årsredovisningen?"],
        needs_human: scenario === "compact" ? undefined : scenario !== "late", requires_full_read: scenario === "compact" });
      const ts = String(Math.floor(Date.now() / 1000));
      const send = (signature: string) => fetch(t.baseUrl + "/hooks/" + webhook.id, { method: "POST", body,
        headers: { "content-type": "application/json", "x-redaktionen-timestamp": ts, "x-redaktionen-signature": signature,
          "x-redaktionen-event-id": "leif:notisen.se:collect:" + id } });
      expect((await send(signWebhook(secret, ts, body + " "))).status).toBe(401);
      expect((await send(signWebhook(secret, ts, body))).status).toBe(202);
      expect((await send(signWebhook(secret, ts, body))).status).toBe(200);
      const events = () => db.select().from(webhookEvents).where(eq(webhookEvents.webhookId, webhook.id));
      await vi.waitFor(async () => expect(["completed", "failed"]).toContain((await events())[0]?.status), { timeout: 10000 });
      const [event] = await events();
      expect(event?.status, id + " " + event?.error).toBe("completed");
      expect(event?.result).toContain("Väntar på dig");
      expect(event?.result).toContain(scenario === "unread" ? "kunde inte bekräfta" : "Jag läste kortet");
      expect(event?.result).not.toContain("signatur");
      expect(writes).toEqual(scenario === "late" ? ["create_article"] : []);
      const calls = await db.select().from(toolCalls).where(eq(toolCalls.runId, event!.runId!));
      if (scenario !== "late") expect(calls.map(c => [c.tool, c.arguments])).toEqual([["leif__story", { id }]]);
      const proposals = await db.select().from(suggestions).where(eq(suggestions.dedupeKey, "collect-review:" + id));
      expect(proposals).toHaveLength(1);
      const proposal = proposals[0]!;
      expect(proposal.action).toContain("Publicera inget");
      expect(proposal.why).toContain("Vad står i årsredovisningen?");
      expect(proposal.why.includes("utkast")).toBe(scenario === "late");
      expect(proposal.sources).toEqual([{ url, title: "news.example.test" }]);
      expect((await owner.get("/inbox")).body.items).toContainEqual(
        expect.objectContaining({ kind: "suggestion", suggestion: expect.objectContaining({ id: proposal.id }) }));
      const bell = await db.select().from(notifications).where(eq(notifications.linkId, proposal.id));
      expect(bell).toHaveLength(1);
      expect(bell[0]!.title + bell[0]!.body).not.toContain("LKAB");
      await reconcileCollect(t.hub.ctx);
      expect(writes).toEqual(scenario === "late" ? ["create_article"] : []);
    }
  } finally {
    source.mockRestore();
    await sketch?.close();
    try {
      for (const fixture of fixtures) await db.delete(connectors).where(eq(connectors.id, fixture));
    } finally { await t.close(); }
  }
}, 60000);
