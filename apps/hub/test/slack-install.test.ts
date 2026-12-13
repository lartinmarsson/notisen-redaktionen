import type { Bot } from "@redaktionen/shared";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bots, slackApps, slackConnections, slackWorkspace, users } from "../src/db/schema.js";
import { decryptSecret } from "../src/lib/crypto.js";
import { type FakeSlack, startFakeSlack } from "../src/slack/fake/server.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/**
 * "Anslut": a bot into Slack with one button. The admin's configuration token (rotated by the hub), the bot's own
 * Slack app from a manifest, Slack's "Allow" page and the callback — end to end against the fake Slack only.
 */

let t: TestHub;
let fake: FakeSlack;
let martin: Client; // admin
let fredrik: Client;
const myBots: string[] = [];
/** Every response body from the hub in this file, to check that no secret ever comes back (G-10). */
const seen: string[] = [];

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

async function call(c: Client, method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown) {
  const res = await c.request(method, path, body);
  seen.push(JSON.stringify(res.body ?? null));
  return res;
}

async function newBot(c: Client, name: string, label?: string): Promise<Bot> {
  const bot = await c.createBot(t, { name, ...(label ? { label } : {}) });
  myBots.push(bot.id);
  await t.hub.ctx.db.update(bots).set({ selfCheck: "off" }).where(eq(bots.id, bot.id));
  return bot;
}

/** Plays the person on Slack's "Allow" page, then lets the browser (with `as`'s cookie) follow back to the hub. */
async function allow(authorizationUrl: string, as: Client): Promise<URL> {
  const slack = await fetch(authorizationUrl, { redirect: "manual" });
  expect(slack.status).toBe(302);
  const callback = slack.headers.get("location")!;
  expect(callback.startsWith(`${t.baseUrl}/slack/oauth/callback?`)).toBe(true);
  const hub = await fetch(callback, { redirect: "manual", headers: { cookie: as.cookie } });
  expect(hub.status).toBe(302);
  return new URL(hub.headers.get("location")!);
}

async function setWorkspace(): Promise<{ token: string; refreshToken: string }> {
  const pair = await ctl<{ token: string; refreshToken: string }>("POST", "/_fake/config-tokens", {});
  const res = await call(martin, "PUT", "/admin/slack/workspace", { configToken: pair.token, refreshToken: pair.refreshToken });
  expect(res.status).toBe(200);
  return pair;
}

const manifestCreates = () => fake.state.calls.filter((c) => c.method === "apps.manifest.create").length;

beforeAll(async () => {
  fake = await startFakeSlack();
  t = await startHub({
    config: {
      slack: { apiBase: fake.apiBase, reconnectBaseMs: 50, reconnectMaxMs: 200, requestTtlMs: 3_600_000, maxRetries: 3, maxRetryAfterMs: 50 },
    } as never,
  });
  // No web proxy in tests: Slack sends the browser straight to the hub.
  t.hub.ctx.config.slack.oauthRedirectUri = `${t.baseUrl}/slack/oauth/callback`;
  t.hub.ctx.config.slack.doneUrl = "http://app.test/slack-klar";
  await t.hub.ctx.db.delete(slackWorkspace);
  await t.hub.ctx.db.delete(slackApps);
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
});

afterAll(async () => {
  const { db } = t.hub.ctx;
  if (myBots.length) {
    await db.delete(slackConnections).where(inArray(slackConnections.botId, myBots));
    await db.delete(slackApps).where(inArray(slackApps.botId, myBots));
  }
  await db.delete(slackWorkspace);
  await db.update(users).set({ slackMemberId: null });
  await t.close();
  await fake.close();
});

beforeEach(async () => {
  await t.hub.ctx.slack.idle();
  await t.hub.ctx.engine.idle();
  t.script.reset();
});

describe("the Slack workspace (admin)", () => {
  it("only an admin can set it; a wrong token pair is refused with Slack's reason", async () => {
    expect((await call(fredrik, "GET", "/admin/slack/workspace")).status).toBe(403);
    expect((await call(fredrik, "PUT", "/admin/slack/workspace", { configToken: "xoxe.xoxp-1-a", refreshToken: "xoxe-1-a" })).status).toBe(403);
    const bad = await call(martin, "PUT", "/admin/slack/workspace", { configToken: "xoxe.xoxp-1-nope", refreshToken: "xoxe-1-nope" });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("slack_workspace_failed");
    expect(bad.body.error.message).toContain("invalid_refresh_token");
    expect((await call(martin, "GET", "/admin/slack/workspace")).body.workspace).toBeNull();
    // Without a workspace "Anslut" is not available.
    const bot = await newBot(martin, "Utan yta");
    expect((await call(martin, "GET", `/bots/${bot.id}/slack/install`)).body.install).toMatchObject({ available: false, appId: null });
    const res = await call(martin, "POST", `/bots/${bot.id}/slack/install`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("slack_workspace_failed");
  });

  it("saving rotates at once and stores the new pair encrypted; the tokens never come back", async () => {
    const pair = await setWorkspace();
    const ws = (await call(martin, "GET", "/admin/slack/workspace")).body.workspace;
    expect(ws).toMatchObject({ teamId: "T0FAKE01", error: null });
    expect(ws.expiresAt).toBeTruthy();
    const [row] = await t.hub.ctx.db.select().from(slackWorkspace);
    const key = t.hub.ctx.config.secretsKey;
    const storedRefresh = decryptSecret(row!.refreshTokenEnc, key);
    // The pasted refresh token is spent; the stored one is the fresh one Slack gave back.
    expect(storedRefresh).not.toBe(pair.refreshToken);
    expect(fake.state.refreshTokens.has(pair.refreshToken)).toBe(false);
    expect(fake.state.refreshTokens.has(storedRefresh)).toBe(true);
    expect(row!.configTokenEnc).not.toContain("xoxe");
  });

  it("the scheduler rotates a token about to expire and persists the new pair (which works for the next rotation)", async () => {
    const { db, config } = t.hub.ctx;
    const before = (await db.select().from(slackWorkspace))[0]!;
    // Not due yet: nothing happens.
    await t.hub.ctx.slack.apps.maintain();
    expect((await db.select().from(slackWorkspace))[0]!.refreshTokenEnc).toBe(before.refreshTokenEnc);
    // Due (under an hour left): rotated, and the new pair stored before anything uses it.
    await db.update(slackWorkspace).set({ expiresAt: new Date(Date.now() + 5 * 60_000) });
    await t.hub.ctx.slack.apps.maintain();
    const after = (await db.select().from(slackWorkspace))[0]!;
    const oldRefresh = decryptSecret(before.refreshTokenEnc, config.secretsKey);
    const newRefresh = decryptSecret(after.refreshTokenEnc, config.secretsKey);
    expect(newRefresh).not.toBe(oldRefresh);
    expect(fake.state.refreshTokens.has(oldRefresh)).toBe(false);
    expect(fake.state.refreshTokens.has(newRefresh)).toBe(true);
    expect(fake.state.configToken(decryptSecret(after.configTokenEnc, config.secretsKey))).not.toBeNull();
    expect(after.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 11 * 3600_000);
    // Two rotations at once share one call to Slack (the refresh token can only be spent once).
    await db.update(slackWorkspace).set({ expiresAt: new Date(Date.now() + 60_000) });
    const rotations = fake.state.calls.filter((c) => c.method === "tooling.tokens.rotate").length;
    await Promise.all([t.hub.ctx.slack.apps.maintain(), t.hub.ctx.slack.apps.maintain()]);
    expect(fake.state.calls.filter((c) => c.method === "tooling.tokens.rotate").length).toBe(rotations + 1);
    expect((await db.select().from(slackWorkspace))[0]!.lastError).toBeNull();
  });

  it("a spent refresh token is shown to the admin and stops Anslut with a clear reason", async () => {
    const { db } = t.hub.ctx;
    const [saved] = await db.select().from(slackWorkspace);
    // Someone else spent it (e.g. a second hub with the same pair).
    fake.state.refreshTokens.clear();
    await db.update(slackWorkspace).set({ expiresAt: new Date(Date.now() + 60_000) });
    await t.hub.ctx.slack.apps.maintain();
    const ws = (await call(martin, "GET", "/admin/slack/workspace")).body.workspace;
    expect(ws.error).toContain("invalid_refresh_token");
    const bot = await newBot(martin, "Spärrad");
    expect((await call(martin, "GET", `/bots/${bot.id}/slack/install`)).body.install.available).toBe(false);
    const res = await call(martin, "POST", `/bots/${bot.id}/slack/install`);
    expect(res.status).toBe(409);
    expect(res.body.error.message).toContain("nytt token-par");
    void saved;
    // A new pair from the admin fixes it.
    await setWorkspace();
    expect((await call(martin, "GET", "/admin/slack/workspace")).body.workspace.error).toBeNull();
  });
});

describe("Anslut (owner only)", () => {
  it("creates the bot's own app, the owner allows it, the bot is connected and answers a DM", async () => {
    const bot = await newBot(martin, "Ankan Anslut", "Redaktionens anka");
    expect((await call(martin, "GET", `/bots/${bot.id}/slack/install`)).body.install).toMatchObject({ available: true, appId: null, installed: false });
    const creates = manifestCreates();
    const res = await call(martin, "POST", `/bots/${bot.id}/slack/install`);
    expect(res.status).toBe(200);
    expect(manifestCreates()).toBe(creates + 1);
    const url = new URL(res.body.authorizationUrl);
    expect(url.pathname).toBe("/oauth/v2/authorize");
    expect(url.searchParams.get("redirect_uri")).toBe(`${t.baseUrl}/slack/oauth/callback`);
    expect(url.searchParams.get("state")).toBeTruthy();

    // The manifest: the bot's name and label, Socket Mode, the bridge's scopes and events, DMs on.
    const [row] = await t.hub.ctx.db.select().from(slackApps).where(eq(slackApps.botId, bot.id));
    const app = fake.state.apps.get(row!.appId)!;
    expect(app.installed).toBe(false);
    const m = app.manifest as any;
    expect(m.display_information).toMatchObject({ name: "Ankan Anslut", description: "Redaktionens anka" });
    expect(m.features.bot_user).toMatchObject({ display_name: "Ankan Anslut", always_online: true });
    expect(m.features.app_home).toMatchObject({ messages_tab_enabled: true, messages_tab_read_only_enabled: false });
    expect(m.settings).toMatchObject({ socket_mode_enabled: true, interactivity: { is_enabled: true } });
    expect(m.settings.event_subscriptions.bot_events).toEqual(["app_mention", "message.channels", "message.groups", "message.im"]);
    expect(m.oauth_config.scopes.bot).toEqual(expect.arrayContaining(["app_mentions:read", "chat:write", "im:history", "im:write", "users:read.email"]));
    expect(m.oauth_config.redirect_urls).toEqual([`${t.baseUrl}/slack/oauth/callback`]);
    expect((await call(martin, "GET", `/bots/${bot.id}/slack/install`)).body.install).toMatchObject({ appId: app.appId, installed: false });

    const done = await allow(res.body.authorizationUrl, martin);
    expect(done.origin + done.pathname).toBe("http://app.test/slack-klar");
    expect(done.searchParams.get("status")).toBe("ok");
    await until(async () => (await call(martin, "GET", `/bots/${bot.id}/slack`)).body.connection?.status === "connected", 8000, "connected");
    const conn = (await call(martin, "GET", `/bots/${bot.id}/slack`)).body.connection;
    expect(conn).toMatchObject({ teamId: "T0FAKE01", botUserId: app.botUserId, canReadEmail: true });
    expect((await call(martin, "GET", `/bots/${bot.id}/slack/install`)).body.install).toMatchObject({ appId: app.appId, installed: true });
    // The state was single use.
    expect((await fetch(`${t.baseUrl}/slack/oauth/callback?state=${url.searchParams.get("state")}&code=x`, { redirect: "manual", headers: { cookie: martin.cookie } })).headers.get("location")).toContain("reason=invalid_state");

    // A DM to the bot is answered, through the ordinary bridge.
    const me = (await ctl<{ id: string }>("POST", "/_fake/users", { name: "Martin S", email: "nope@example.invalid" })).id;
    expect((await martin.put("/me/slack", { slackMemberId: me })).status).toBe(200);
    const dm = (await ctl<{ channel: string }>("POST", "/_fake/dm", { userId: me, appId: app.appId })).channel;
    t.script.push({ text: "Hej från Slack-appen." });
    await ctl("POST", "/_fake/messages", { user: me, channel: dm, text: "Hej Ankan" });
    await until(async () => {
      const posts = (await ctl<{ messages: { user: string; text: string }[] }>("GET", `/_fake/messages?channel=${dm}`)).messages;
      return posts.some((p) => p.user === app.botUserId && p.text === "Hej från Slack-appen.");
    }, 8000, "the bot's answer in the DM");
  });

  it("a second Anslut reuses the app not yet installed (one app, one create call); the newest Allow wins", async () => {
    const bot = await newBot(martin, "Bävern Anslut");
    const creates = manifestCreates();
    const first = await call(martin, "POST", `/bots/${bot.id}/slack/install`);
    const second = await call(martin, "POST", `/bots/${bot.id}/slack/install`);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(manifestCreates()).toBe(creates + 1);
    expect(new URL(first.body.authorizationUrl).searchParams.get("client_id")).toBe(new URL(second.body.authorizationUrl).searchParams.get("client_id"));
    expect((await t.hub.ctx.db.select().from(slackApps).where(eq(slackApps.botId, bot.id))).length).toBe(1);
    // The first window's state was replaced by the second's.
    expect((await allow(first.body.authorizationUrl, martin)).searchParams.get("reason")).toBe("invalid_state");
    expect((await allow(second.body.authorizationUrl, martin)).searchParams.get("status")).toBe("ok");
    await until(async () => (await call(martin, "GET", `/bots/${bot.id}/slack`)).body.connection?.status === "connected", 8000, "connected");
  });

  it("Avbryt in Slack leaves the app for the next try", async () => {
    const bot = await newBot(martin, "Cello Anslut");
    const res = await call(martin, "POST", `/bots/${bot.id}/slack/install`);
    await ctl("POST", "/_fake/oauth/deny-next");
    const done = await allow(res.body.authorizationUrl, martin);
    expect(done.searchParams.get("status")).toBe("error");
    expect(done.searchParams.get("reason")).toBe("denied");
    expect((await call(martin, "GET", `/bots/${bot.id}/slack`)).body.connection).toBeNull();
    const creates = manifestCreates();
    const again = await call(martin, "POST", `/bots/${bot.id}/slack/install`);
    expect(manifestCreates()).toBe(creates);
    expect((await allow(again.body.authorizationUrl, martin)).searchParams.get("status")).toBe("ok");
  });

  it("nobody but the owner can connect the bot, not even with the owner's Allow link", async () => {
    const bot = await newBot(martin, "Duvan Anslut");
    expect((await call(fredrik, "GET", `/bots/${bot.id}/slack/install`)).status).toBe(403);
    expect((await call(fredrik, "POST", `/bots/${bot.id}/slack/install`)).status).toBe(403);
    const res = await call(martin, "POST", `/bots/${bot.id}/slack/install`);
    // Fredrik's browser lands on the callback with Martin's state: refused, nothing stored.
    const done = await allow(res.body.authorizationUrl, fredrik);
    expect(done.searchParams.get("status")).toBe("error");
    expect(done.searchParams.get("reason")).toBe("wrong_session");
    expect((await call(martin, "GET", `/bots/${bot.id}/slack`)).body.connection).toBeNull();
    // No session at all: refused too.
    const res2 = await call(martin, "POST", `/bots/${bot.id}/slack/install`);
    const slack = await fetch(res2.body.authorizationUrl, { redirect: "manual" });
    const hub = await fetch(slack.headers.get("location")!, { redirect: "manual" });
    expect(hub.headers.get("location")).toContain("reason=wrong_session");
    // The bot moved to Fredrik after Martin started: Martin's Allow no longer counts.
    const res3 = await call(martin, "POST", `/bots/${bot.id}/slack/install`);
    await t.hub.ctx.db.update(bots).set({ ownerId: fredrik.user.id }).where(eq(bots.id, bot.id));
    expect((await allow(res3.body.authorizationUrl, martin)).searchParams.get("reason")).toBe("not_owner");
    expect(await t.hub.ctx.db.select().from(slackConnections).where(eq(slackConnections.botId, bot.id))).toEqual([]);
    await t.hub.ctx.db.update(bots).set({ ownerId: martin.user.id }).where(eq(bots.id, bot.id));
  });

  it("Koppla från disconnects and deletes the bot's Slack app in Slack", async () => {
    const bot = await newBot(martin, "Ejdern Anslut");
    const res = await call(martin, "POST", `/bots/${bot.id}/slack/install`);
    await allow(res.body.authorizationUrl, martin);
    await until(async () => (await call(martin, "GET", `/bots/${bot.id}/slack`)).body.connection?.status === "connected", 8000, "connected");
    const [row] = await t.hub.ctx.db.select().from(slackApps).where(eq(slackApps.botId, bot.id));
    expect(fake.state.apps.has(row!.appId)).toBe(true);
    expect((await call(martin, "DELETE", `/bots/${bot.id}/slack`)).status).toBe(204);
    expect(fake.state.apps.has(row!.appId)).toBe(false);
    expect(await t.hub.ctx.db.select().from(slackApps).where(eq(slackApps.botId, bot.id))).toEqual([]);
    expect((await call(martin, "GET", `/bots/${bot.id}/slack/install`)).body.install).toMatchObject({ available: true, appId: null, installed: false });
  });

  it("no secret ever came back from the hub", async () => {
    const { db, config } = t.hub.ctx;
    const secrets: string[] = [];
    for (const a of fake.state.apps.values()) secrets.push(a.clientSecret, a.appToken, a.botToken);
    for (const r of await db.select().from(slackWorkspace)) {
      secrets.push(decryptSecret(r.configTokenEnc, config.secretsKey), decryptSecret(r.refreshTokenEnc, config.secretsKey));
    }
    for (const c of fake.state.configTokens.values()) secrets.push(c.token, c.refreshToken);
    expect(secrets.length).toBeGreaterThan(5);
    const all = seen.join("\n");
    for (const s of secrets) expect(all).not.toContain(s);
  });
});
