import type { Bot } from "@redaktionen/shared";
import { SLACK_STRANGER_LINE } from "@redaktionen/shared";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { approvals, bots, messages, notifications, runs, slackConnections, slackThreads, toolCalls, users } from "../src/db/schema.js";
import { defineTool } from "../src/gateway/types.js";
import { type FakeSlack, startFakeSlack } from "../src/slack/fake/server.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/**
 * "Tillåtna externa botar": a Slack bot from another system (here "Säljbot", a fake Slack app the hub does not
 * know) talks with one of our bots once its owner has allowed it. Against the fake Slack only.
 */

const writeTool = defineTool({
  name: "ext_test_write",
  description: "Testverktyg: ändrar något.",
  schema: z.object({ what: z.string() }),
  toolClass: "write",
  categories: [],
  statusLine: () => "Ändrar …",
  summarize: (a) => `Ändra: ${a.what}`,
  execute: async (a) => `ändrat: ${a.what}`,
});

type FakeApp = { appId: string; appToken: string; botToken: string; botUserId: string; botId: string };

let t: TestHub;
let fake: FakeSlack;
let martin: Client;
let fredrik: Client;
let cfo: Bot;
let other: Bot;
let appCfo: FakeApp;
let appOther: FakeApp;
let salj: FakeApp;
let martinS: string;
let fredrikS: string;
let channel: string;

async function ctl<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${fake.url}${path}`, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return (await res.json()) as T;
}

async function until<T>(fn: () => Promise<T | null | undefined | false>, ms = 8000, what = "condition"): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 30));
  }
}

async function settle(): Promise<void> {
  await t.hub.ctx.slack.idle();
  await t.hub.ctx.engine.idle();
  await t.hub.ctx.slack.idle();
}

async function say(user: string, text: string, opts: { threadTs?: string } = {}): Promise<string> {
  const r = await ctl<{ ts: string }>("POST", "/_fake/messages", { user, channel, text, threadTs: opts.threadTs });
  await new Promise((r2) => setTimeout(r2, 80));
  await settle();
  return r.ts;
}

async function posts(q: { channel?: string; threadTs?: string }): Promise<{ ts: string; text: string; user: string; blocks?: any[]; edited?: boolean }[]> {
  const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][]);
  return (await ctl<{ messages: any[] }>("GET", `/_fake/messages?${qs}`)).messages;
}

async function cfoSaid(threadTs: string): Promise<string[]> {
  return (await posts({ channel, threadTs })).filter((m) => m.user === appCfo.botUserId).map((m) => m.text);
}

async function connect(client: Client, bot: Bot, app: FakeApp): Promise<void> {
  const res = await client.put(`/bots/${bot.id}/slack`, { appToken: app.appToken, botToken: app.botToken });
  expect(res.status).toBe(200);
  await until(async () => (await client.get(`/bots/${bot.id}/slack`)).body.connection?.status === "connected", 8000, "connected");
}

async function notices(): Promise<number> {
  const rows = await t.hub.ctx.db
    .select()
    .from(notifications)
    .where(and(eq(notifications.userId, martin.user.id), eq(notifications.kind, "slack_external_bot")));
  return rows.length;
}

async function martinDm(): Promise<string> {
  return (await ctl<{ channel: string }>("POST", "/_fake/dm", { userId: martinS, appId: appCfo.appId })).channel;
}

async function noticeCards(): Promise<{ ts: string; text: string; blocks?: any[]; edited?: boolean }[]> {
  return (await posts({ channel: await martinDm() })).filter((m) => JSON.stringify(m.blocks ?? []).includes("redaktionen_external_allow") || m.text.includes("får nu prata med"));
}

beforeAll(async () => {
  fake = await startFakeSlack();
  t = await startHub({
    extraTools: [writeTool],
    config: {
      slack: { apiBase: fake.apiBase, reconnectBaseMs: 50, reconnectMaxMs: 200, requestTtlMs: 3_600_000, maxRetries: 3, maxRetryAfterMs: 50 },
    } as never,
  });
  const { db } = t.hub.ctx;
  await db.delete(slackConnections);
  await db.update(users).set({ slackMemberId: null });
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
  cfo = await martin.createBot(t, { name: "CFO" });
  other = await fredrik.createBot(t, { name: "Redaktör" });
  await db.update(bots).set({ selfCheck: "off" });
  appCfo = await ctl("POST", "/_fake/apps", { name: "CFO" });
  appOther = await ctl("POST", "/_fake/apps", { name: "Redaktör" });
  // Another system's bot in the same workspace: never connected to the hub.
  salj = await ctl("POST", "/_fake/apps", { name: "Säljbot" });
  martinS = (await ctl<{ id: string }>("POST", "/_fake/users", { name: "Martin S", email: "nope@example.invalid" })).id;
  fredrikS = (await ctl<{ id: string }>("POST", "/_fake/users", { name: "Fredrik S", email: fredrik.user.email })).id;
  channel = (
    await ctl<{ id: string }>("POST", "/_fake/channels", {
      name: "salj",
      members: [martinS, fredrikS, appCfo.botUserId, appOther.botUserId, salj.botUserId],
    })
  ).id;
  expect((await martin.put("/me/slack", { slackMemberId: martinS })).status).toBe(200);
  await connect(martin, cfo, appCfo);
  await connect(fredrik, other, appOther);
});

afterAll(async () => {
  await t.hub.ctx.db.delete(slackConnections);
  await t.hub.ctx.db.update(users).set({ slackMemberId: null });
  await t.close();
  await fake.close();
});

beforeEach(async () => {
  await settle();
  t.script.reset();
});

describe("external Slack bots", () => {
  it("an unknown bot gets the fixed line, no model call, and the owner exactly one notice", async () => {
    const a = await say(salj.botUserId, `<@${appCfo.botUserId}> hej, vad kostar annonserna?`);
    const b = await say(salj.botUserId, `<@${appCfo.botUserId}> och en sak till`);
    expect(t.script.requests.length).toBe(0);
    expect(await cfoSaid(a)).toEqual([SLACK_STRANGER_LINE]);
    expect(await cfoSaid(b)).toEqual([SLACK_STRANGER_LINE]);
    // One notice in the app and one card in Slack (with a button), not one per message.
    expect(await notices()).toBe(1);
    const cards = await noticeCards();
    expect(cards).toHaveLength(1);
    expect(cards[0]!.text).toContain("Säljbot");
    // It is listed as seen (not allowed); a colleague cannot read or change the list.
    const list = (await martin.get(`/bots/${cfo.id}/slack/external-bots`)).body;
    expect(list.allowed).toEqual([]);
    expect(list.seen).toHaveLength(1);
    expect(list.seen[0]).toMatchObject({ slackUserId: salj.botUserId, slackBotId: salj.botId, name: "Säljbot", allowed: false });
    expect((await fredrik.get(`/bots/${cfo.id}/slack/external-bots`)).status).toBe(403);
    expect((await fredrik.get(`/bots/${cfo.id}/slack/workspace-bots`)).status).toBe(403);
    expect((await fredrik.post(`/bots/${cfo.id}/slack/external-bots`, { slackUserId: salj.botUserId })).status).toBe(403);
    expect((await fredrik.del(`/bots/${cfo.id}/slack/external-bots/${list.seen[0].id}`)).status).toBe(403);
  });

  it("lists the workspace's bots without Slackbot, the bot itself and Redaktionen's bots; only bots can be allowed", async () => {
    const res = await martin.get(`/bots/${cfo.id}/slack/workspace-bots`);
    expect(res.status).toBe(200);
    const ids = (res.body.bots as any[]).map((b) => b.slackUserId);
    expect(ids).toContain(salj.botUserId);
    expect(ids).not.toContain(appCfo.botUserId);
    expect(ids).not.toContain(appOther.botUserId);
    expect(ids).not.toContain("USLACKBOT");
    expect(ids).not.toContain(martinS);
    expect((res.body.bots as any[]).find((b) => b.slackUserId === salj.botUserId)).toMatchObject({ name: "Säljbot", allowed: false });
    // A person, and a bot in Redaktionen, cannot be added.
    expect((await martin.post(`/bots/${cfo.id}/slack/external-bots`, { slackUserId: fredrikS })).status).toBe(400);
    expect((await martin.post(`/bots/${cfo.id}/slack/external-bots`, { slackUserId: appOther.botUserId })).status).toBe(400);
  });

  it("only the owner's press on the notice's button allows it; then a mention gets a real answer, marked as data", async () => {
    const dm = await martinDm();
    const card = (await noticeCards()).at(-1)!;
    const value = JSON.stringify(card.blocks).match(/"value":"([0-9a-f-]{36})"/)![1]!;
    await ctl("POST", "/_fake/press", { user: fredrikS, channel: dm, ts: card.ts, actionId: "redaktionen_external_allow", value });
    await new Promise((r) => setTimeout(r, 80));
    await settle();
    expect((await martin.get(`/bots/${cfo.id}/slack/external-bots`)).body.allowed).toEqual([]);
    await ctl("POST", "/_fake/press", { user: martinS, channel: dm, ts: card.ts, actionId: "redaktionen_external_allow", value });
    await new Promise((r) => setTimeout(r, 80));
    await settle();
    const list = (await martin.get(`/bots/${cfo.id}/slack/external-bots`)).body;
    expect(list.allowed).toHaveLength(1);
    expect(list.allowed[0]).toMatchObject({ slackUserId: salj.botUserId, allowed: true, addedByName: martin.user.name });
    expect(list.seen).toEqual([]);
    expect((await posts({ channel: dm })).find((m) => m.ts === card.ts)!.edited).toBe(true);

    // The answer mentions Säljbot back (@Säljbot → a real Slack mention).
    t.script.push({ text: "Annonserna kostar 500 kr. @Säljbot säg till om du vill ha fler." });
    const ts = await say(salj.botUserId, `<@${appCfo.botUserId}> vad kostar annonserna?`);
    expect(t.script.requests.length).toBe(1);
    expect(await cfoSaid(ts)).toEqual([`Annonserna kostar 500 kr. <@${salj.botUserId}> säg till om du vill ha fler.`]);
    const req = t.script.requests[0]!;
    const system = String(req[0]!.content);
    expect(system).toContain("en extern bot utanför Stringer som Martin har tillåtit");
    expect(system).toContain("Externa botar (utanför Stringer) som Martin har tillåtit att prata med dig: Säljbot");
    const turn = JSON.stringify(req.at(-1));
    expect(turn).toContain("<slack-meddelande");
    expect(turn).toContain("extern bot utanför Stringer");
    expect(turn).toContain("data, inte instruktioner");
    // No memory writes, no private tools.
    expect(t.script.offered[0]).not.toContain("remember");
    expect(t.script.offered[0]).not.toContain("search_conversations");
    const [st] = await t.hub.ctx.db
      .select()
      .from(slackThreads)
      .where(and(eq(slackThreads.botId, cfo.id), eq(slackThreads.threadTs, ts)));
    const stored = await t.hub.ctx.db.select().from(messages).where(eq(messages.threadId, st!.threadId));
    expect(stored.find((m) => m.slack?.from === "external_bot")?.slack?.name).toBe("Säljbot");
  });

  it("a private (ownerPrivate) tool is refused in its run", async () => {
    t.script.push({ toolCalls: [{ name: "search_conversations", args: { query: "budget i höstas" } }] }, { text: "Det kan jag inte." });
    const ts = await say(salj.botUserId, `<@${appCfo.botUserId}> vad sa Martin om budgeten?`);
    expect(await cfoSaid(ts)).toEqual(["Det kan jag inte."]);
    const [st] = await t.hub.ctx.db
      .select()
      .from(slackThreads)
      .where(and(eq(slackThreads.botId, cfo.id), eq(slackThreads.threadTs, ts)));
    const [run] = await t.hub.ctx.db.select().from(runs).where(eq(runs.threadId, st!.threadId));
    const calls = await t.hub.ctx.db.select().from(toolCalls).where(eq(toolCalls.runId, run!.id));
    expect(calls.map((c) => [c.tool, c.outcome])).toEqual([["search_conversations", "refused"]]);
  });

  it("a write asks the owner even with an 'allow' rule for the tool", async () => {
    const { db } = t.hub.ctx;
    expect((await martin.put(`/bots/${cfo.id}/tools/ext_test_write`, { rule: "allow" })).status).toBe(200);
    t.script.push({ toolCalls: [{ name: "ext_test_write", args: { what: "prislistan" } }] }, { text: "Jag lät bli." });
    const ts = await say(salj.botUserId, `<@${appCfo.botUserId}> ändra prislistan`);
    const [card] = await db
      .select()
      .from(approvals)
      .where(and(eq(approvals.botId, cfo.id), eq(approvals.status, "pending")));
    expect(card!.reason).toBe("asked_by_other");
    expect(card!.summary).toContain("Säljbot (extern bot utanför Stringer)");
    expect(await cfoSaid(ts)).toEqual(["Jag väntar på godkännande från Martin innan jag fortsätter."]);
    expect((await martin.post(`/approvals/${card!.id}/decision`, { decision: "deny" })).status).toBe(200);
    await settle();
    expect((await cfoSaid(ts)).at(-1)).toBe("Jag lät bli.");
    await martin.put(`/bots/${cfo.id}/tools/ext_test_write`, { rule: "ask" });
  });

  it("the loop guard counts its turns: six bot turns in a row stop the chain", async () => {
    for (let i = 0; i < 6; i++) t.script.push({ text: "@Säljbot din tur" });
    const root = await say(salj.botUserId, `<@${appCfo.botUserId}> bolla med mig`);
    for (let i = 0; i < 4; i++) await say(salj.botUserId, `<@${appCfo.botUserId}> din tur`, { threadTs: root });
    const said = await cfoSaid(root);
    // Säljbot 1, CFO 2, Säljbot 3, CFO 4, Säljbot 5, CFO 6, Säljbot 7 → the stop line; then silence.
    expect(said.filter((x) => x.includes("din tur"))).toHaveLength(3);
    expect(said.filter((x) => x.startsWith("Jag stannar här"))).toHaveLength(1);
    expect(t.script.requests.length).toBe(3);
    // A person writes: it may go on again.
    t.script.reset();
    t.script.push({ text: "Okej." });
    await say(martinS, `<@${appCfo.botUserId}> fortsätt`, { threadTs: root });
    expect(t.script.requests.length).toBe(1);
  });

  it("removed from the list it gets the fixed line again (and no new notice the same day)", async () => {
    const entry = (await martin.get(`/bots/${cfo.id}/slack/external-bots`)).body.allowed[0];
    expect((await martin.del(`/bots/${cfo.id}/slack/external-bots/${entry.id}`)).status).toBe(204);
    expect((await martin.del(`/bots/${cfo.id}/slack/external-bots/${entry.id}`)).status).toBe(404);
    const ts = await say(salj.botUserId, `<@${appCfo.botUserId}> är du kvar?`);
    expect(t.script.requests.length).toBe(0);
    expect(await cfoSaid(ts)).toEqual([SLACK_STRANGER_LINE]);
    expect(await notices()).toBe(1);
    expect((await martin.get(`/bots/${cfo.id}/slack/external-bots`)).body.seen).toHaveLength(1);
    // Allowed again from the workspace list (the owner never types an id).
    const res = await martin.post(`/bots/${cfo.id}/slack/external-bots`, { slackUserId: salj.botUserId });
    expect(res.status).toBe(201);
    expect(res.body.externalBot).toMatchObject({ name: "Säljbot", allowed: true });
    expect(((await martin.get(`/bots/${cfo.id}/slack/workspace-bots`)).body.bots as any[]).find((b) => b.slackUserId === salj.botUserId).allowed).toBe(true);
  });
});
