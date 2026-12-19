import { randomUUID } from "node:crypto";
import { z } from "zod";
import { and, eq, like } from "drizzle-orm";
import { it, expect, vi } from "vitest";
import { bots, botConnectors, connectors, connectorTools, connectorConnections, events, suggestions } from "../src/db/schema.js";
import { sha256 } from "../src/lib/crypto.js";
import { startHub } from "./support/harness.js";
import { deskTick, shareQueue, editFront } from "../src/automation/desk.js";
import { configureDesk, deskClient, type Call, type DeskGrant } from "../src/automation/desk-access.js";
import { hour, minute, readAssessment, selectShare, type Article, type Assessment } from "../src/automation/desk-policy.js";
import * as fetcher from "../src/gateway/tools/web-fetch.js";
import { asCandidate, relayArgs, relayHistory } from "../src/automation/desk-relay.js";
import { sourceBox, sourcesOnly } from "../src/gateway/article-sources.js";
import { validateToolArgs } from "../src/gateway/args.js";

const account = "a".repeat(24), postId = "b".repeat(24);
it("keeps decisions from verbose classifiers and rejects unrecognised verdicts", () => {
  const verdict = { urgent: "ordinary", interest: "broad", reason: "Kort motivering" };
  for (const length of [179, 220, 221, 257, 281, 4000]) {
    const reason = "Ä".repeat(length);
    const result = readAssessment("```json\n" + JSON.stringify({ ...verdict, reason }) + "\n```");
    expect(result).toEqual({ ...verdict, reason: length <= 220 ? reason : "Ä".repeat(219) + "…" });
  }
  for (const bad of [{ urgent: "yes" }, { interest: "maybe" }, { reason: null }, { reason: "  " }, { reason: "x".repeat(4001) }])
    expect(() => readAssessment(JSON.stringify({ ...verdict, ...bad }))).toThrow();
  expect(() => readAssessment("{} {}")).toThrow();
});
const now = Date.parse("2026-12-17T13:30:00Z");
const base = "https://example.test/a?x=1&b=2";
const body = "<p>Enligt <a href='https://example.test'>myndigheten</a> gäller nya regler.</p>";
const list = '<h2>Relevanta källor</h2><ul><li><a href="https://example.test/a?x=1&amp;b=2">Besked</a></li></ul>';
const a: Article = {
  id: randomUUID(), title: "Nya regler gäller från årsskiftet", url: "https://notisen.se/sverige/nya-regler",
  score: 85, top: false, breaking: false, published_at: new Date(now - minute).toISOString(), status: "published", category: "sverige",
  visible_to_readers: true, lede: "Förändringen gäller i hela landet.", image_ok: true, image: { src: "images/abc" },
  sources: [{ url: base }], content_html: body
};
const assessment: Assessment = { interest: "broad", urgent: "ordinary", reason: "Berör hela Sverige." };
const card = asCandidate(a, assessment)!;
const page = { top_story: { ...a, id: randomUUID(), score: 64, top: true }, breaking: [], latest: [a] };
const acct = { account: { id: account, slug: "notisen", domain: "notisen.se", platform: "facebook", isActive: true, enabled: true, needsReconnection: false, status: "active" } };
const post = {
  id: postId, content: a.title, dryRun: false, createdAt: a.published_at, publishedAt: a.published_at, firstCommentId: "123",
  firstComment: a.url, status: "published", platforms: [{
    platform: "facebook", accountId: { _id: account }, status: "published",
    platformPostUrl: "https://www.facebook.com/page/posts/123"
  }]
};
const grant: DeskGrant = { account, pins: {}, since: now - hour, owner: randomUUID(), editor: randomUUID(), social: randomUUID() };

it("removes only redundant manual lists and checks the actual reader section", () => {
  const args = { sources: a.sources, content_html: body + list };
  expect(sourcesOnly(args)?.content_html).toBe(body);
  expect(sourcesOnly({ ...args, content_html: body + list + "<p>Sista stycke.</p>" })).toBeNull();
  expect(sourcesOnly({ ...args, sources: [{ url: base + "1" }] })).toBeNull();
  const cms = '<section id="kallor"><h2 id="kallor-rubrik">Relevant källa</h2><ol><li><a href="' + base + '">Besked</a></li></ol></section>';
  expect(sourceBox(body + cms, [base])).toBe("verified");
  expect(sourceBox(body + cms, [base + "1"])).toBe("unverified");
  expect(sourceBox(body + list + cms, [base])).toBe("duplicate");
  expect(sourceBox(body + "<script>" + cms + "</script>", [base])).toBe("missing");
  const tool = { schema: z.record(z.string(), z.unknown()), connector: { id: "test", name: "update_article", editorial: "riks.update" as const } };
  expect(validateToolArgs(tool, args)).toMatchObject({ ok: true, data: { content_html: body } });
  expect(validateToolArgs(tool, { ...args, sources: [] })).toMatchObject({ ok: false });
  expect(validateToolArgs({ schema: tool.schema }, args)).toMatchObject({ ok: true, data: args });
});

it("checks an actual placement even if the response is lost and will not override a newer choice", async () => {
  let edits = 0;
  const call: Call = async name => {
    if (name === "riks__set_front_page") { edits++; throw Error("response lost"); }
    return edits ? { ...page, top_story: { ...a, top: true } } : page;
  };
  const publish = () => editFront(call, page, a, new Map(), now, now, async () => { });
  expect((await publish()).top_story?.id).toBe(a.id);
  await expect(publish()).rejects.toThrow("Front changed");
  expect(edits).toBe(1);
});

it("counts manual posts, excludes dry runs, stops duplicates, unapproved pictures and stale articles", () => {
  expect(relayHistory([{ ...post, dryRun: true }], account, now)).toHaveLength(0);
  const recent = relayHistory([post], account, now);
  expect(selectShare([card], recent, now)).toBeUndefined();
  expect(selectShare([card], Array.from({ length: 8 }, (_, i) => ({ at: now - hour * 2, key: String(i), title: String(i) })), now)).toBeUndefined();
  expect(selectShare([{ ...card, at: now - 5 * hour }], [], now)).toBeUndefined();
  expect(asCandidate({ ...a, image_ok: false }, assessment)).toBeUndefined();
  expect(asCandidate({ ...a, image: { src: "https://other.invalid/image" } }, assessment)).toBeUndefined();
  expect(selectShare([card, { ...card, id: "later", at: now }], [], now)?.id).toBe("later");
  const payload = relayArgs(a, account);
  expect(payload.mediaItems[0]!.url).toContain("!/t_fb_rubrik/");
  expect(payload.content).not.toContain(a.url);
  expect(payload.firstComment).toContain(a.url);
  expect(payload).not.toHaveProperty("allowDuplicate");
});

it.each(["ok", "lost", "wrongPage", "manual", "changed", "noComment", "duplicateBox", "timeout", "queued"])("verifies the entire simulated Relay chain: %s", async mode => {
  const log: { id: string; type: string; at: number; data: Record<string, unknown> }[] = [{ id: a.id, type: "handoff", at: now, data: { candidate: card } }];
  let writes = 0, lists = 0;
  const call: Call = async (name, args) => {
    const p = { ...post, firstCommentId: mode === "noComment" ? null : "123", status: mode === "queued" && lists < 3 ? "publishing" : "published" };
    if (name === "relay__get_account") return mode === "wrongPage" ? { account: { ...acct.account, id: "wrong" } } : acct;
    if (name === "relay__list_posts") {
      lists++;
      return { posts: writes && mode !== "timeout" || mode === "manual" && lists >= 2 ? [p] : [], pagination: { page: 1, pages: 1 } };
    }
    if (name === "riks__get_article") return { article: mode === "changed" ? { ...a, title: "changed" } : a };
    if (name === "relay__create_post") {
      expect(args).toEqual(relayArgs(a, account)); writes++;
      if (mode === "lost" || mode === "timeout") throw Error("timeout");
      return { post: p };
    }
    if (name === "relay__get_post") return { post: p };
    throw Error("Unexpected " + name);
  };
  const send = () => shareQueue(call, grant, log, now, new AbortController().signal, async (type, id, data) => { log.push({ type, id, data, at: now }); },
    async () => { }, async () => relayArgs(a, account), async () => mode === "duplicateBox" ? "duplicate" : "verified");
  for (let i = 0; i < 5; i++) {
    if (["wrongPage", "duplicateBox"].includes(mode)) await expect(send()).rejects.toThrow();
    else await send();
  }
  expect(writes).toBe(["manual", "changed", "wrongPage", "duplicateBox"].includes(mode) ? 0 : 1);
  expect(log.some(e => e.type === "confirmed")).toBe(["ok", "lost", "queued"].includes(mode));
});

it("runs the real scheduler path with pinned tools, on restart, on revocation and concurrent ticks", async () => {
  const t = await startHub();
  const app = t.hub.ctx, { db, connectors: apps } = app;
  let changed = false;
  const calls: string[] = [];
  const fresh = { ...a, image_ok: false };
  // Keep the shared lab's connector names separate from the Collect and Relay suites.
  const lookup = apps.resolveForBot.bind(apps);
  vi.spyOn(apps, "resolveForBot").mockImplementation((bot, user, key) => lookup(bot, user, "desk" + key));
  const reader = vi.spyOn(fetcher, "fetchBytes").mockResolvedValue({
    url: a.url, contentType: "text/html",
    body: Buffer.from('<section id="kallor"><h2>Relevant källa</h2><ol><li><a href="' + base + '">Test</a></li></ol></section>')
  });
  vi.spyOn(apps.pool, "warm").mockResolvedValue(undefined);
  vi.spyOn(apps.pool, "listTools").mockResolvedValue([]);
  vi.spyOn(apps.pool, "callTool").mockImplementation(async (_app, _owner, name) => {
    calls.push(name);
    const reply = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v) }] });
    if (name === "get_account") return reply(acct);
    if (name === "get_front_page") return reply({ ...page, latest: [fresh], top_story: changed ? { ...fresh, top: true } : page.top_story });
    if (name === "get_article") return reply({ article: fresh });
    if (name === "set_front_page") { changed = true; return reply({ ok: true }); }
    throw Error("Unexpected " + name);
  });
  try {
    const owner = await t.login("Martin");
    const editor = (await owner.createBot(t, { startWithoutApps: true })).id;
    const social = (await owner.createBot(t, { startWithoutApps: true })).id;
    for (const [id, name, slug, endpoint, names] of [
      [editor, "Ricke Riks - Rikstäckande", "riks", "https://notisen.se/api/mcp", ["get_front_page", "set_front_page", "get_article"]],
      [social, "Rille - Relay & Social", "relay", "https://relay.notisen.se/mcp", ["get_account", "list_posts", "get_post", "validate_post", "create_post"]],
    ] as const) {
      await db.update(bots).set({ name, autonomy: "free" }).where(eq(bots.id, id));
      const connectorId = randomUUID();
      await db.insert(connectors).values({ id: connectorId, name: "desk" + slug, slug: "desk" + slug, authMode: "oauth", kind: "remote", iconInitial: "S", iconColor: "#123456", url: endpoint });
      await db.insert(connectorConnections).values({ connectorId, userId: owner.user.id, status: "connected" });
      await db.insert(botConnectors).values({ botId: id, connectorId, access: "read_write" });
      for (const op of names) {
        const toolClass = ["set_front_page", "create_post"].includes(op) ? "write" : "read";
        await db.insert(connectorTools).values({
          connectorId, name: op, modelName: "desk" + slug + "__" + op, description: op,
          reviewed: true, reviewedHash: sha256(op), contentHash: sha256(op), toolClass, suggestedClass: toolClass,
          categories: toolClass === "read" ? [] : ["send_external"], suggestedCategories: [], inputSchema: { type: "object", properties: {}, additionalProperties: true }
        });
      }
    }
    const input = { editor, social, owner: owner.user.id, account };
    await deskTick(app);
    expect(calls).toHaveLength(0);
    const config = await configureDesk(app, input, "enable");
    const pinned = deskClient(app, config, new AbortController().signal);
    await db.update(bots).set({ paused: true }).where(eq(bots.id, social));
    await expect(pinned("relay__list_posts", {})).rejects.toThrow("unavailable");
    await db.update(bots).set({ paused: false }).where(eq(bots.id, social));
    fresh.published_at = new Date().toISOString();
    t.script.push({ text: JSON.stringify({ ...assessment, reason: "Nyheten berör många. ".repeat(15) }) });
    await Promise.all([deskTick(app), deskTick(app)]);
    await deskTick(app);
    const records = await db.select().from(events).where(and(eq(events.botId, editor), like(events.type, "notisen.desk.%")));
    expect(records.map(r => r.type)).toContain("notisen.desk.front");
    expect(records.find(r => r.type === "notisen.desk.checked")?.payload.box).toBe("verified");
    expect(calls).toEqual(["get_account", "get_front_page", "get_article", "get_front_page", "set_front_page", "get_front_page"]);
    const stuck = randomUUID();
    for (const id of [stuck, a.id, editor]) {
      for (const type of [...Array<string>(4).fill("article.error"), "alert.front"]) {
        await db.insert(events).values({ ownerId: owner.user.id, actorType: "system", botId: editor,
          type: "notisen.desk." + type, objectId: id, objectType: "article", payload: { body: "Kontroll saknas." } });
      }
    }
    await Promise.all([deskTick(app), deskTick(app)]);
    const proposals = () => db.select().from(suggestions).where(eq(suggestions.botId, editor));
    const rows = await proposals();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.action).toContain(stuck);
    expect(rows[0]?.featured).toBe(true);
    expect(rows[0]?.deliveredAt).toBeTruthy();
    await db.update(suggestions).set({ status: "dismissed" }).where(eq(suggestions.id, rows[0]!.id));
    await deskTick(app);
    expect(await proposals()).toHaveLength(1);
    await configureDesk(app, input, "disable");
    await expect(pinned("riks__set_front_page", { id: a.id, top: true })).rejects.toThrow("disabled");
    await deskTick(app);
    expect(calls).toHaveLength(6);
  } finally { reader.mockRestore(); await t.close(); }
}, 30000);

it("prevents conflicting labels on direct calls as well as automation", () => {
  const tool = { name: "riks__set_front_page", connector: { id: "test", name: "set_front_page" }, schema: z.record(z.string(), z.unknown()) };
  expect(validateToolArgs(tool, { top: true, breaking: true }).ok).toBe(false);
  expect(validateToolArgs(tool, { id: a.id, top: true })).toMatchObject({ data: { top: true, breaking: false } });
  expect(validateToolArgs(tool, { id: a.id, breaking: true })).toMatchObject({ data: { breaking: true, top: false } });
});

it("survives repeated Relay responses and missing acknowledgements without a second create", async () => {
  const count = process.env.DESK_STRESS === "1" ? 5000 : 20;
  const stats = { cases: count, attempts: 0, verified: 0, manual: 0, unconfirmed: 0 };
  for (let i = 0; i < count; i++) {
    const c = { ...card, score: 61 + i % 36 };
    const log: { id: string; type: string; at: number; data: Record<string, unknown> }[] = [
      { id: c.id, type: "handoff", at: now, data: { candidate: c } }, { id: c.id, type: "handoff", at: now, data: { candidate: c } }];
    let sends = 0, cycle = 0;
    const manual = i % 5 === 0, missing = i % 7 === 0, lost = i % 3 === 0, delay = i % 4;
    const call: Call = async (name) => {
      const p = { ...post, firstCommentId: missing ? null : "123", status: cycle < delay ? "publishing" : "published" };
      if (name === "relay__get_account") return acct;
      if (name === "relay__list_posts") return { posts: sends || manual ? [p] : [], pagination: { page: 1, pages: 1 } };
      if (name === "riks__get_article") return { article: a };
      if (name === "relay__create_post") { sends++; if (lost) throw Error("lost"); return { post: p }; }
      if (name === "relay__get_post") return { post: p };
      throw Error("Unexpected " + name);
    };
    for (; cycle < 5; cycle++) {
      await shareQueue(call, grant, log, now + cycle * minute, new AbortController().signal,
        async (type, id, data) => { log.push({ type, id, data, at: now }); }, async () => { }, async () => relayArgs(a, account), async () => "verified");
    }
    const verified = log.filter(e => e.type === "confirmed").length;
    if (sends !== Number(!manual) || verified !== Number(!manual && !missing)) throw Error("Delivery mismatch " + i);
    stats.attempts += sends;
    stats.verified += verified;
    if (manual) stats.manual++;
    else if (!verified) stats.unconfirmed++;
  }
  console.log("RELAY", JSON.stringify(stats));
}, 120000);
