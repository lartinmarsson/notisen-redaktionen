import type { Bot } from "@redaktionen/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { approvals, slackConnections, users } from "../src/db/schema.js";
import type { ChatMessage } from "../src/providers/types.js";
import { type FakeSlack, startFakeSlack } from "../src/slack/fake/server.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/**
 * slack_read / slack_post: the bot reads and posts in Slack with its own Slack app, against the fake Slack.
 */

let t: TestHub;
let fake: FakeSlack;
let martin: Client;
let ankan: Bot;
let utan: Bot;
let plain: Bot;
type FakeApp = { appId: string; appToken: string; botToken: string; botUserId: string };
let appA: FakeApp;
let martinS: string;
let redaktion: string;
let parent: string;

async function ctl<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${fake.url}${path}`, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return (await res.json()) as T;
}

async function until(fn: () => Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 8000;
  while (!(await fn())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 30));
  }
}

async function connect(client: Client, bot: Bot, app: FakeApp): Promise<void> {
  expect((await client.put(`/bots/${bot.id}/slack`, { appToken: app.appToken, botToken: app.botToken })).status).toBe(200);
  await until(async () => (await client.get(`/bots/${bot.id}/slack`)).body.connection?.status === "connected", "connected");
}

/** A message stored straight in the fake (no events: nothing in the hub reacts to it). */
function stored(channel: string, user: string, text: string, threadTs: string | null = null): string {
  const ts = fake.state.nextTs();
  fake.state.messages.push({ channel, ts, threadTs, user, botId: null, text, blocks: null, edited: false });
  return ts;
}

const toolResults = (msgs: ChatMessage[]) => msgs.filter((m) => m.role === "tool").map((m) => String(m.content));
const names = async (botId: string, opts = {}) => (await t.hub.ctx.gateway.specsForBot(botId, martin.user.id, opts)).map((s) => s.name);

/** One slack_read call in Martin's own thread; returns the tool result the model got. */
async function read(bot: Bot, args: Record<string, unknown>): Promise<string> {
  t.script.reset();
  t.script.push({ toolCalls: [{ name: "slack_read", args }] }, { text: "Klart." });
  const { runId } = await martin.send(bot.id, "Vad händer i Slack?");
  expect((await martin.waitForRun(runId!)).status).toBe("completed");
  return toolResults(t.script.requests[1]!).at(-1)!;
}

beforeAll(async () => {
  fake = await startFakeSlack();
  t = await startHub({
    config: {
      slack: { apiBase: fake.apiBase, reconnectBaseMs: 50, reconnectMaxMs: 200, requestTtlMs: 3_600_000, maxRetries: 3, maxRetryAfterMs: 50 },
    } as never,
  });
  const { db } = t.hub.ctx;
  await db.delete(slackConnections);
  await db.update(users).set({ slackMemberId: null });
  martin = await t.login("Martin");
  // Unique hub names (the test database is shared between files); the Slack apps keep their own names.
  const tag = Math.random().toString(36).slice(2, 7);
  ankan = await martin.createBot(t, { name: `Läsaren-${tag}`, selfCheck: "off" });
  utan = await martin.createBot(t, { name: `Utan-${tag}`, selfCheck: "off" });
  plain = await martin.createBot(t, { name: `Vanlig-${tag}`, selfCheck: "off" });
  appA = await ctl("POST", "/_fake/apps", { name: "Ankan" });
  // A Slack app without the history scopes.
  const appU = await ctl<FakeApp>("POST", "/_fake/apps", { name: "Utan", scopes: ["app_mentions:read", "chat:write", "channels:read", "groups:read", "users:read"] });
  martinS = (await ctl<{ id: string }>("POST", "/_fake/users", { name: "Martin S" })).id;
  redaktion = (
    await ctl<{ id: string }>("POST", "/_fake/channels", {
      name: "redaktion",
      topic: "Dagens nyheter",
      members: [martinS, appA.botUserId, appU.botUserId],
    })
  ).id;
  await ctl("POST", "/_fake/channels", { name: "hemligt", private: true, members: [martinS, appA.botUserId] });
  await ctl("POST", "/_fake/channels", { name: "annan", members: [martinS] });
  await ctl("POST", "/_fake/channels", { name: "dold", private: true, members: [martinS] });
  parent = stored(redaktion, martinS, `Hej <@${appA.botUserId}>, läs <https://exempel.se/a|artikeln> &amp; svara`);
  stored(redaktion, martinS, "Ett svar i tråden", parent);
  stored(redaktion, martinS, "Senaste inlägget");
  await connect(martin, ankan, appA);
  await connect(martin, utan, appU);
});

afterAll(async () => {
  await t.hub.ctx.db.delete(slackConnections);
  await t.close();
  await fake.close();
});

beforeEach(async () => {
  await t.hub.ctx.engine.idle();
  t.script.reset();
});

describe("who gets the Slack tools", () => {
  it("only a bot whose Slack connection is on, and never when working for another owner", async () => {
    expect(await names(ankan.id)).toEqual(expect.arrayContaining(["slack_read", "slack_post"]));
    const none = await names(plain.id);
    expect(none).not.toContain("slack_read");
    expect(none).not.toContain("slack_post");
    // A colleague's bot asks (or a colleague in Slack): crossOwner.
    const cross = await names(ankan.id, { exchange: true, crossOwner: true });
    expect(cross).not.toContain("slack_read");
    expect(cross).not.toContain("slack_post");
    // The tool list says why a bot without Slack does not get them.
    const listed = (await martin.get(`/bots/${plain.id}/tools`)).body.tools as { name: string; offered: boolean; unavailableReason: string | null }[];
    expect(listed.find((x) => x.name === "slack_read")).toMatchObject({ offered: false, unavailableReason: expect.stringContaining("Slack") });

    // Turned off: not offered, and a call is refused.
    expect((await martin.patch(`/bots/${ankan.id}/slack`, { enabled: false })).status).toBe(200);
    expect(await names(ankan.id)).not.toContain("slack_read");
    t.script.push({ toolCalls: [{ name: "slack_read", args: {} }] }, { text: "Nej." });
    const { runId } = await martin.send(ankan.id, "Läs Slack");
    await martin.waitForRun(runId!);
    expect(toolResults(t.script.requests[1]!).at(-1)).toContain("ingen Slack-koppling");
    expect((await martin.patch(`/bots/${ankan.id}/slack`, { enabled: true })).status).toBe(200);
    await until(async () => (await martin.get(`/bots/${ankan.id}/slack`)).body.connection?.status === "connected", "reconnected");
    expect(await names(ankan.id)).toContain("slack_read");
  });
});

describe("slack_read", () => {
  it("without arguments lists the channels the bot is in, with topic and member count", async () => {
    const out = await read(ankan, {});
    expect(out).toContain("Kanaler som boten är med i (2)");
    expect(out).toContain(`#redaktion (${redaktion}) – ämne: Dagens nyheter – 3 medlemmar`);
    expect(out).toMatch(/#hemligt \(G[A-Z0-9]+, privat\)/);
    expect(out).not.toContain("#annan");
    expect(out).not.toContain("#dold");
  });

  it("reads a channel's latest posts, oldest first, with names, Stockholm time and the thread id", async () => {
    const out = await read(ankan, { kanal: "#redaktion" });
    const lines = out.split("\n").filter((l) => l.startsWith("- "));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("Martin S: Hej @Ankan, läs artikeln (https://exempel.se/a) & svara");
    expect(lines[0]).toContain(`[1 svar, trad ${parent}]`);
    // ts 1 700 000 001 is 2023-11-14 23:13 in Stockholm (22:13 UTC).
    expect(lines[0]).toContain("2023-11-14 23:13");
    expect(lines[1]).toContain("Senaste inlägget");
    expect(out).not.toContain("Ett svar i tråden");
    // By id, and only as many as asked for.
    const one = await read(ankan, { kanal: redaktion, antal: 1 });
    expect(one.split("\n").filter((l) => l.startsWith("- "))).toEqual([expect.stringContaining("Senaste inlägget")]);
  });

  it("reads a thread", async () => {
    const out = await read(ankan, { kanal: "redaktion", trad: parent });
    expect(out).toContain(`Tråd ${parent} i #redaktion`);
    const lines = out.split("\n").filter((l) => l.startsWith("- "));
    expect(lines.map((l) => l.replace(/^- \S+ \S+ /, ""))).toEqual([
      "Martin S: Hej @Ankan, läs artikeln (https://exempel.se/a) & svara",
      "Martin S: Ett svar i tråden",
    ]);
  });

  it("says plainly when the bot is not in the channel, or cannot see it", async () => {
    expect(await read(ankan, { kanal: "#annan" })).toContain("Boten är inte med i #annan – bjud in den med /invite @Ankan");
    expect(await read(ankan, { kanal: "#dold" })).toContain("Hittar ingen kanal #dold");
  });

  it("names a missing scope and says to reinstall the app", async () => {
    const out = await read(utan, { kanal: "#redaktion" });
    expect(out).toContain("saknar behörigheten channels:history");
    expect(out).toContain("installera om appen");
  });

  it("search is not possible with the bot's own app: says so and lists the channels", async () => {
    const out = await read(ankan, { sok: "budget" });
    expect(out).toContain("Sökning i Slack går inte med botens egen Slack-app");
    expect(out).toContain("#redaktion");
  });

  it("taints the run: a memory write after it asks the owner", async () => {
    t.script.push(
      { toolCalls: [{ name: "slack_read", args: { kanal: "#redaktion" } }] },
      { toolCalls: [{ name: "remember", args: { text: "Martin vill läsa artikeln", scope: "bot" } }] },
      { text: "Okej." },
    );
    const { runId } = await martin.send(ankan.id, "Läs #redaktion och kom ihåg det viktiga");
    await martin.waitForRun(runId!, ["waiting_approval"]);
    const [card] = await t.hub.ctx.db
      .select()
      .from(approvals)
      .where(and(eq(approvals.botId, ankan.id), eq(approvals.status, "pending")));
    expect(card).toMatchObject({ tool: "remember", reason: "external_content" });
    // The result reached the model marked as data.
    expect(toolResults(t.script.requests[1]!).at(-1)).toContain("Senaste inlägget");
    expect((await martin.post(`/approvals/${card!.id}/decision`, { decision: "deny" })).status).toBe(200);
    await martin.waitForRun(runId!);
  });
});

describe("slack_post", () => {
  it("asks the owner by default and posts exactly the approved text in the thread after allow", async () => {
    const text = "Tack, jag läser artikeln nu.";
    t.script.push({ toolCalls: [{ name: "slack_post", args: { kanal: "#redaktion", text, trad: parent } }] }, { text: "Postat." });
    const { runId } = await martin.send(ankan.id, "Svara i tråden att du läser artikeln");
    await martin.waitForRun(runId!, ["waiting_approval"]);
    const [card] = (await martin.get(`/approvals?status=pending&botId=${ankan.id}`)).body.approvals as any[];
    expect(card).toMatchObject({ tool: "slack_post", reason: "rule", categories: ["send_external"] });
    expect(card.summary).toBe(`Posta i Slack som boten\nKanal: #redaktion\nTråd: ${parent}\n\n${text}`);
    // Nothing is posted before the owner says yes.
    const before = fake.state.messages.filter((m) => m.user === appA.botUserId).length;
    expect(before).toBe(0);

    expect((await martin.post(`/approvals/${card.id}/decision`, { decision: "allow_once" })).status).toBe(200);
    expect((await martin.waitForRun(runId!)).status).toBe("completed");
    const posted = fake.state.messages.filter((m) => m.user === appA.botUserId);
    expect(posted).toHaveLength(before + 1);
    expect(posted.at(-1)).toMatchObject({ channel: redaktion, threadTs: parent, text });
    expect(toolResults(t.script.requests.at(-1)!).at(-1)).toContain("Postat i #redaktion");
  });

  it("a channel the bot is not in goes straight back to the model, with no card", async () => {
    t.script.push({ toolCalls: [{ name: "slack_post", args: { kanal: "#annan", text: "Hej" } }] }, { text: "Gick inte." });
    const { runId } = await martin.send(ankan.id, "Posta i #annan");
    expect((await martin.waitForRun(runId!)).status).toBe("completed");
    expect(toolResults(t.script.requests[1]!).at(-1)).toContain("Boten är inte med i #annan");
    expect((await martin.get(`/approvals?status=pending&botId=${ankan.id}`)).body.approvals).toHaveLength(0);
  });
});
