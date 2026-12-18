import { randomUUID } from "node:crypto";
import { InboxResponseSchema } from "@redaktionen/shared";
import * as pictureReview from "../src/automation/picture-review.js";
import { notifications, reportCases } from "../src/db/schema.js";
import { socialExamples } from "../src/automation/social-experience.js";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { offerSocialDecision, socialAccess, reconsiderSocial, type SocialConsult } from "../src/automation/social-decision.js";
import { bots, messages, routineRuns, routines, runs, connectors, connectorTools } from "../src/db/schema.js";
import { wrapToolResult } from "../src/gateway/wrap.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

// Only the hub, local database and signed-in test clients are real. No Slack,
// model or Relay requests leave the test process.
const channel = "C0123456789";
const task = [
  "Läs nya meddelanden i Slack Redaktionen, #facebook-comments (" + channel + "), sedan senaste lyckade kontrollen.",
  "Vid första körningen, läs de senaste 15 minuterna. Bläddra vid behov och undvik dubbletter med Slack-meddelandenas tidsstämplar.",
  "Meddela mig bara när jag behöver fatta beslut. Läs bara; svara inte i Slack eller på Facebook och ändra ingenting",
].join(" ");
let t: TestHub;
let owner: Client;
let colleague: Client;
let bot: Awaited<ReturnType<Client["createBot"]>>;
let routineId: string;

beforeAll(async () => {
  t = await startHub();
  owner = await t.login("Martin");
  colleague = await t.login("Fredrik");
  bot = await owner.createBot(t, { selfCheck: "off", startWithoutApps: true });
});
afterEach(async () => {
  await t.hub.ctx.engine.idle();
  vi.restoreAllMocks();
  if (routineId) await t.hub.ctx.db.delete(routines).where(eq(routines.id, routineId));
});
afterAll(() => t.close());

async function setup(options: { loseResponse?: boolean; staysVisible?: boolean; replay?: boolean; missing?: boolean;
  legal?: boolean; hide?: boolean; hidden?: boolean; malmo?: boolean } = {}) {
  const app = t.hub.ctx, db = app.db;
  const botId = bot.id, ownerId = owner.user.id;
  await db.update(bots).set({ autonomy: "free", smartMemory: true, autoMemory: true }).where(eq(bots.id, botId));
  routineId = randomUUID();
  const routineRunId = randomUUID();
  const now = new Date();
  const start = new Date(now.valueOf() - 3_600_000);
  await db.insert(routines).values({
    id: routineId, botId, ownerId, name: "Bevaka #facebook-comments", task, schedule: { kind: "interval", minutes: 5 },
    anchorAt: start, delivery: "decision", status: "active", createdAt: start, updatedAt: start,
  });
  const [run] = await db.insert(runs).values({
    botId, threadId: bot.threadId, routineId, routineRunId, trigger: "routine", status: "running",
    startedAt: now, createdAt: now,
  }).returning();
  await db.insert(routineRuns).values({
    id: routineRunId, routineId, botId, runId: run!.id, trigger: "schedule", status: "running",
    scheduledFor: now, startedAt: now, createdAt: now,
  });
  const candidate = {
    pattern: { topic: "identity" as const, rules: "current", repeated: false },
    ref: "FB-0123456789ab", site: options.malmo ? "malmonyheter" : "testnytt", author: "Anna Person", text: "exakt kommentar",
    link: "https://www.facebook.com/123/posts/pfbidABC", time: now.valueOf() - 30_000,
    review: options.hide ? { verdict: "hide" as const, basis: "Tydligt fall." } :
      { verdict: "ask" as const, basis: "Sammanhanget är oklart.", question: "Ska vi dölja kommentaren?", recommendation: "hide" as const },
  };
  const accountId = "aa1234567890123456789012", postId = "ff1234567890123456789012";
  const platformPostId = "789012345678901_123456789012345", commentId = "123456789012345_456789012345678";
  const from = { id: "987654321012345", name: candidate.author };
  const comment = {
    id: commentId, message: candidate.text, createdTime: new Date(candidate.time - 8_000).toISOString(),
    from: { ...from, isOwner: false }, platform: "facebook", url: "https://www.facebook.com/" + commentId,
    replies: [], canHide: true, isHidden: !!options.hidden, parentId: null,
  };
  const pins = { connectorId: randomUUID(), listHash: "l", postHash: "p", hideHash: "h", taskHash: "t",
    ...(options.legal ? { legalHide: true as const } : {}) };
  vi.spyOn(socialAccess, "pins").mockImplementation(async () => ({ ...pins }));
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  vi.spyOn(app.gateway, "invoke").mockImplementation(async ({ call }) => {
    calls.push({ name: call.name, args: JSON.parse(call.arguments) });
    const result = (data: unknown) => ({ kind: "result" as const, content: wrapToolResult(call.name, JSON.stringify(data)) });
    switch (call.name) {
      case "relay__get_post":
        return result({ post: { id: postId, status: "published", dryRun: false, title: "Testinlägg", content: "Fakta om platsen",
          platforms: [{ platform: "facebook", status: "published", accountId, platformPostId }] } });
      case "relay__list_account_comments":
        if (options.missing && calls.length === 1) return result({ comments: [] });
        return result({ account: { slug: options.malmo ? "malmodirekt" : candidate.site, accountId }, comments: [{
          id: commentId, postId, platformPostId, parentCommentId: null, message: candidate.text,
          from, isFromPage: false, isHidden: comment.isHidden, createdTime: comment.createdTime,
        }] });
      case "relay__get_post_comments":
        return result({ status: "success", meta: { platform: "facebook", postId: platformPostId, relayPostId: postId, accountId },
          comments: [comment] });
      case "relay__hide_comment":
        comment.isHidden = !options.staysVisible;
        if (options.loseResponse) throw Error("Simulated lost reply");
        return result({ success: true });
      default: throw Error("Unexpected Relay operation " + call.name);
    }
  });
  expect(await offerSocialDecision(app, run!, ownerId, candidate, new AbortController().signal)).toBe(true);
  expect(calls.slice(0, 2).map(c => c.name)).toEqual(options.missing ? ["relay__list_account_comments"] :
    ["relay__list_account_comments", "relay__get_post_comments"]);
  if (options.replay) {
    await offerSocialDecision(app, run!, ownerId, { ...candidate, ref: "FB-0123456789ac" }, new AbortController().signal);
  }
  const cards = (await db.select().from(messages).where(eq(messages.runId, run!.id))).filter(m => m.reportDecision);
  expect(cards).toHaveLength(1);
  const card = cards[0]!;
  expect(card.reportDecision!.options.map(o => o.id)).toEqual([options.missing ? "check_comment" : "hide_comment", "keep_comment"]);
  expect(card.reportDecision!.selected).toBe(!options.missing && (options.hidden || (options.legal && options.hide)) ? "hide_comment" : undefined);
  await db.update(runs).set({ status: "completed", endedAt: new Date() }).where(eq(runs.id, run!.id));
  const endpoint = "/bots/" + botId + "/reports/" + card.id + "/decision";
  return {
    calls, comment, postId, commentId, endpoint, pins, card,
    run: run!,
    decide: (client: Client, choice: string) => client.post(endpoint, { choice }),
    writes: () => calls.filter(c => c.name === "relay__hide_comment").map(c => c.args),
  };
}

async function inbox(client = owner) {
  const response = InboxResponseSchema.parse((await client.get("/inbox")).body);
  expect(response.count).toBe(response.items.length);
  return response;
}

it("keeps a decision after reading all notifications and updates other sessions when answered", async () => {
  const before = await inbox();
  const ws = await owner.ws();
  try {
    const f = await setup({ replay: true });
    await ws.waitFor(e => e.type === "inbox.updated" && e.count === before.count + 1);
    const notices = await t.hub.ctx.db.select().from(notifications).where(eq(notifications.linkId, f.card.id));
    expect(notices).toMatchObject([{ linkType: "report_decision", botId: bot.id, userId: owner.user.id }]);
    expect((await owner.post("/notifications/read", {})).body.unreadCount).toBe(0);
    const current = await inbox();
    expect(current.count).toBe(before.count + 1);
    expect(current.items.filter(i => i.kind === "report_decision")).toEqual([{
      kind: "report_decision", messageId: f.card.id, botId: bot.id, createdAt: f.card.createdAt.toISOString(),
      text: f.card.text, decision: f.card.reportDecision,
    }]);
    expect((await inbox(colleague)).items.some(i => i.kind === "report_decision")).toBe(false);
    expect((await f.decide(owner, "keep_comment")).status).toBe(200);
    await ws.waitFor(e => e.type === "inbox.updated" && e.count === before.count);
    expect(await inbox()).toEqual(before);
  } finally {
    ws.close();
  }
});

it("excludes cards from archived bots and cases no longer waiting for a choice", async () => {
  const { db } = t.hub.ctx;
  const f = await setup();
  const present = async () => (await inbox()).items.some(i => i.kind === "report_decision" && i.messageId === f.card.id);
  expect(await present()).toBe(true);
  const ws = await owner.ws();
  const { count } = await inbox();
  try {
    expect((await owner.post("/bots/" + bot.id + "/archive", {})).status).toBe(200);
    await ws.waitFor(e => e.type === "inbox.updated" && e.count === count - 1);
    expect(await present()).toBe(false);
    expect((await owner.post("/bots/" + bot.id + "/unarchive", {})).status).toBe(200);
    await ws.waitFor(e => e.type === "inbox.updated" && e.count === count);
    expect(await present()).toBe(true);
  } finally {
    ws.close();
    await db.update(bots).set({ archived: false }).where(eq(bots.id, bot.id));
  }
  await db.update(reportCases).set({ phase: "social_closed" }).where(eq(reportCases.messageId, f.card.id));
  expect(await present()).toBe(false);
});

it.each(["photo_1", "photo_keep"])("binds %s to a single owner and consumes concurrent clicks exactly once", async choice => {
  const f = await setup({ legal: true });
  const { db } = t.hub.ctx;
  const preview = "https://res.cloudinary.com/notisen/image/upload/v12345/images/test.jpg";
  const plan = { target: { site: "testnytt", id: f.postId, platform: "123_456", account: "test" },
    original: "original", photos: [{ id: randomUUID(), hash: "test", imageUrl: preview }] };
  await db.update(reportCases).set({ phase: "photo_waiting", payload: { link: preview, since: Date.now(),
    photo: { plan, pins: f.pins, writePin: "ok" } } }).where(eq(reportCases.messageId, f.card.id));
  await db.update(messages).set({ reportDecision: { question: "Bildval?", options: [
    { id: "photo_1", label: "Byt", preview }, { id: "photo_keep", label: "Låt stå" },
  ] } }).where(eq(messages.id, f.card.id));
  const apply = vi.spyOn(pictureReview, "applyPicture").mockResolvedValue(true);
  expect((await inbox()).items).toContainEqual(expect.objectContaining({
    kind: "report_decision", messageId: f.card.id, decision: expect.objectContaining({
      options: expect.arrayContaining([expect.objectContaining({ id: "photo_1", preview })]),
    }),
  }));
  expect([403, 404]).toContain((await f.decide(colleague, choice)).status);
  expect((await f.decide(owner, "photo_2")).status).toBe(400);
  expect((await owner.post(f.endpoint, { choice, imageUrl: "https://example.org" })).status).toBe(400);
  expect(apply).not.toHaveBeenCalled();
  const clicks = await Promise.all([f.decide(owner, choice), f.decide(owner, choice)]);
  expect(clicks.map(x => x.status)).toEqual([200, 200]);
  expect(apply).toHaveBeenCalledTimes(choice === "photo_keep" ? 0 : 1);
  expect((await f.decide(owner, choice === "photo_keep" ? "photo_1" : "photo_keep")).status).toBe(400);
  const [row] = await db.select().from(reportCases).where(eq(reportCases.messageId, f.card.id));
  expect(row?.phase).toBe("photo_closed");
  expect((await inbox()).items.some(i => i.kind === "report_decision")).toBe(false);
  expect(row?.payload.result).toContain(choice === "photo_keep" ? "oförändrad" : "Relay bekräftar");
});

it("reconsiders a verified recommendation with the matching post, then acts on a firm verdict once", async () => {
  const f = await setup({ legal: true });
  const app = t.hub.ctx, db = app.db;
  const legal = await owner.createBot(t, { name: "Lalle - Legal", startWithoutApps: true });
  await db.update(bots).set({ name: "Rille - Relay & Social" }).where(eq(bots.id, bot.id));
  const cid = f.pins.connectorId;
  try {
    await db.insert(connectors).values({ id: cid, name: "RelayTest", slug: "relaytest", authMode: "oauth", kind: "remote",
      iconInitial: "S", iconColor: "#123456", url: "https://relay.notisen.se/mcp" });
    await db.insert(connectorTools).values({ connectorId: cid, name: "get_post", modelName: "relaytest__get_post", description: "Test",
      reviewed: true, reviewedHash: "hash", contentHash: "hash", toolClass: "read", suggestedClass: "read",
      categories: [], suggestedCategories: [], inputSchema: { type: "object" } });
    const model = vi.fn(async (_system: string, data: string) => {
      expect(data).toContain("Fakta om platsen");
      expect(data).toContain("exakt kommentar");
      expect(data).not.toContain("Anna Person");
      return JSON.stringify({ verdict: "hide", basis: "Tydligt fall." });
    });
    const plan = { readOnly: true, label: "#facebook-comments", call: { arguments: JSON.stringify({ channel_id: channel }) } } as SocialConsult["plan"];
    const review = () => reconsiderSocial(app, f.run, owner.user.id, new AbortController().signal, { model, plan });
    expect(await review()).toBe(true);
    expect(await review()).toBe(false);
    expect(model).toHaveBeenCalledTimes(1);
    expect(f.writes()).toHaveLength(1);
    expect(f.comment.isHidden).toBe(true);
  } finally {
    await db.delete(connectors).where(eq(connectors.id, cid));
    await db.update(bots).set({ name: bot.name }).where(eq(bots.id, bot.id));
    await db.update(bots).set({ archived: true }).where(eq(bots.id, legal.id));
  }
});

it("executes a firm legal decision once on the verified Malmö page, with a readback", async () => {
  const f = await setup({ legal: true, hide: true, replay: true, malmo: true });
  expect(f.calls[0]?.args.accountId).toBe("malmodirekt");
  expect(f.writes()).toEqual([{ postId: f.postId, commentId: f.commentId, hidden: true }]);
  expect(f.card.reportDecision?.result).toContain("dold");
});

it("never treats a proposed hide in an open question as a firm decision", async () => {
  expect((await setup({ legal: true })).writes()).toEqual([]);
});

it("recognizes an already hidden reply without writing", async () => {
  const f = await setup({ legal: true, hide: true, hidden: true });
  expect(f.writes()).toEqual([]);
  expect(f.card.reportDecision?.result).toContain("redan dold");
});

it("does not hide without a unique target and carries the verdict through a fresh check", async () => {
  const f = await setup({ legal: true, hide: true, missing: true });
  expect(f.writes()).toEqual([]);
  expect((await f.decide(owner, "check_comment")).body.decision.result).toContain("dold");
  expect(f.writes()).toHaveLength(1);
});

it("offers read-only recheck before any action if Relay hasn't indexed a comment yet", async () => {
  const f = await setup({ missing: true });
  expect((await f.decide(owner, "hide_comment")).status).not.toBe(200);
  expect((await f.decide(colleague, "check_comment")).status).not.toBe(200);
  const checked = await f.decide(owner, "check_comment");
  expect(checked.status).toBe(200);
  expect(checked.body.decision.options.map((o: { id: string }) => o.id)).toEqual(["hide_comment", "keep_comment"]);
  expect((await inbox()).items).toContainEqual(expect.objectContaining({
    messageId: f.card.id, decision: checked.body.decision,
  }));
  expect(f.writes()).toHaveLength(0);
  expect((await f.decide(owner, "keep_comment")).status).toBe(200);
  expect(f.writes()).toHaveLength(0);
});

it("can close an unverified case without giving permission to look up or hide the comment", async () => {
  const f = await setup({ missing: true });
  expect((await f.decide(owner, "keep_comment")).status).toBe(200);
  expect((await f.decide(owner, "check_comment")).status).not.toBe(200);
  expect(f.calls).toHaveLength(1);
});

it("keeps the watch read-only and refuses a different owner, substituted target and unrelated article action", async () => {
  const f = await setup();
  expect([403, 404]).toContain((await f.decide(colleague, "hide_comment")).status);
  expect((await owner.post(f.endpoint, { choice: "hide_comment", commentId: "999_111" })).status).toBe(400);
  expect((await f.decide(owner, "unpublish")).status).toBe(400);
  expect(f.calls).toHaveLength(2);
  const result = await f.decide(owner, "keep_comment");
  expect(result.status).toBe(200);
  expect(result.body.decision.selected).toBe("keep_comment");
  expect((await f.decide(owner, "hide_comment")).status).toBe(400);
  expect(f.writes()).toEqual([]);
  expect(f.comment.isHidden).toBe(false);
});

it("rechecks the actual comment and never acts on an edited version", async () => {
  const f = await setup();
  f.comment.message = "En ändrad och helt annan kommentar.";
  const receipt = await f.decide(owner, "hide_comment");
  expect(receipt.status).toBe(200);
  expect(receipt.body.decision.result).toContain("inte försökt dölja");
  expect(f.calls.slice(2).map(c => c.name)).toContain("relay__get_post_comments");
  expect(f.writes()).toEqual([]);
  expect(f.comment.isHidden).toBe(false);
});

it("refuses a different connector even when the owner clicks the original card", async () => {
  const f = await setup();
  f.pins.connectorId = randomUUID();
  expect((await f.decide(owner, "hide_comment")).status).toBe(400);
  expect(f.writes()).toEqual([]);
  expect(f.comment.isHidden).toBe(false);
});

it("offers only one card when Slack redelivers the same comment, and notices if it is already hidden", async () => {
  const f = await setup({ replay: true });
  f.comment.isHidden = true;
  const receipt = await f.decide(owner, "hide_comment");
  expect(receipt.status).toBe(200);
  expect(receipt.body.decision.result).toContain("redan dold");
  expect(f.writes()).toEqual([]);
});

it("reports a visible comment even if the operation returned success", async () => {
  const f = await setup({ staysVisible: true });
  const receipt = await f.decide(owner, "hide_comment");
  expect(receipt.status).toBe(200);
  expect(receipt.body.decision.result).toContain("fortfarande synlig");
  expect(f.writes()).toHaveLength(1);
  expect(await socialExamples(t.hub.ctx.db, owner.user.id, bot.id, routineId,
    [{ topic: "identity", rules: "current", repeated: false }])).toEqual([]);
});

it("uses the owner's recent decisions only for the same watch, situation and advice rules", async () => {
  const f = await setup();
  const db = t.hub.ctx.db;
  const pattern = { topic: "identity" as const, rules: "current", repeated: false };
  const history = () => socialExamples(db, owner.user.id, bot.id, routineId, [pattern]);
  expect(await history()).toEqual([]);
  await f.decide(owner, "keep_comment");
  expect(await history()).toEqual(["roll eller företagsuppgift som kan identifiera någon, ingen konstaterad upprepning. Ägaren valde att låta stå i 1 fall och att dölja i 0 fall."]);
  expect(await socialExamples(db, colleague.user.id, bot.id, routineId, [pattern])).toEqual([]);
  expect(await socialExamples(db, owner.user.id, randomUUID(), routineId, [pattern])).toEqual([]);
  expect(await socialExamples(db, owner.user.id, bot.id, randomUUID(), [pattern])).toEqual([]);
  expect(await socialExamples(db, owner.user.id, bot.id, routineId,
    [{ ...pattern, repeated: true }, { ...pattern, rules: "changed" }, { ...pattern, topic: "attack" }])).toEqual([]);
  await db.update(bots).set({ autoMemory: false }).where(eq(bots.id, bot.id));
  expect(await history()).toEqual([]);
});

it.each([false, true])("applies one owner click and verifies the result even after a lost reply (%s)", async loseResponse => {
  const f = await setup({ loseResponse });
  const clicks = await Promise.all([f.decide(owner, "hide_comment"), f.decide(owner, "hide_comment")]);
  for (const click of clicks) {
    expect(click.status).toBe(200);
    expect(click.body.decision.selected).toBe("hide_comment");
  }
  const receipt = await f.decide(owner, "hide_comment");
  expect(receipt.body.decision.result).toContain("bekräftar att kommentaren är dold");
  expect(f.calls.slice(2).map(c => c.name)).toEqual([
    "relay__get_post_comments", "relay__hide_comment", "relay__get_post_comments",
  ]);
  expect(f.writes()).toEqual([{ postId: f.postId, commentId: f.commentId, hidden: true }]);
  expect(f.comment.isHidden).toBe(true);
});
