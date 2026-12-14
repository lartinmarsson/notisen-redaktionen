import { BotSchema } from "@redaktionen/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectorConnections, connectorOAuthStates } from "../src/db/schema.js";
import type { ChatMessage } from "../src/providers/types.js";
import { addConnector, review, toolCall } from "./support/connectors.js";
import { type FakeMcpServer, startFakeMcp } from "./support/fake-mcp.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

let t: TestHub;
let martin: Client;
let fredrik: Client;
let fake: FakeMcpServer;

beforeAll(async () => {
  t = await startHub();
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
  fake = await startFakeMcp({ auth: "oauth", dcr: true });
});
afterAll(async () => {
  await t.close();
  await fake.stop();
});
beforeEach(() => t.script.reset());

const lastToolResult = (msgs: ChatMessage[]) =>
  [...msgs].reverse().find((m): m is Extract<ChatMessage, { role: "tool" }> => m.role === "tool")!.content;

describe("a server under a path of a shared host", () => {
  it("is found through the address its 401 gives: the hub registers itself and sends the person to sign in", async () => {
    const nested = await startFakeMcp({ auth: "oauth", dcr: true, underPath: true });
    try {
      const connector = await addConnector(martin, nested, { mode: "oauth" });
      const res = await martin.post(`/connectors/${connector.id}/connect`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const authUrl = new URL(res.body.authorizationUrl);
      expect(authUrl.origin + authUrl.pathname).toBe(`${nested.baseUrl}/authorize`);
      expect(authUrl.searchParams.get("client_id")).toBeTruthy();
      expect(authUrl.searchParams.get("resource")).toBe(`${nested.baseUrl}/mcp`);
      // The whole way: sign in at the provider, come back, connected.
      const provider = await fetch(authUrl, { redirect: "manual", headers: { "x-fake-user": "martin" } });
      expect(provider.status).toBe(302);
      await callback(martin, provider.headers.get("location")!);
      expect((await martin.get(`/connectors/${connector.id}`)).body.connector.status).toBe("connected");
    } finally {
      await nested.stop();
    }
  });
});

/** Starts a sign-in and lets the fake provider log `account` in; returns the hub callback URL. */
async function signInAtProvider(c: Client, connectorId: string, account: string): Promise<string> {
  const res = await c.post(`/connectors/${connectorId}/connect`);
  expect(res.status).toBe(200);
  expect(res.body.connector.status).not.toBe("connected");
  const authUrl = new URL(res.body.authorizationUrl);
  expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
  expect(authUrl.searchParams.get("redirect_uri")).toBe(`${t.baseUrl}/connectors/oauth/callback`);
  const provider = await fetch(authUrl, { redirect: "manual", headers: { "x-fake-user": account } });
  expect(provider.status).toBe(302);
  return provider.headers.get("location")!;
}

async function callback(c: Client | null, url: string): Promise<URL> {
  const res = await fetch(url, { redirect: "manual", headers: c ? { cookie: c.cookie } : {} });
  expect(res.status).toBe(302);
  return new URL(res.headers.get("location")!);
}

describe("OAuth connectors", () => {
  it("full sign-in through the hub, refresh, revocation → needs_auth, disconnect", async () => {
    const connector = await addConnector(martin, fake, { mode: "oauth" });
    expect(connector.auth.oauth).toMatchObject({ clientId: null, hasRegisteredClient: false });

    // A callback from another person's browser is refused, and the state is spent.
    const stolen = await signInAtProvider(martin, connector.id, "martin@konto");
    expect((await martin.get(`/connectors/${connector.id}`)).body.connector).toMatchObject({
      status: "needs_auth",
      statusMessage: "Inloggningen påbörjades men har inte slutförts.",
    });
    const asFredrik = await callback(fredrik, stolen);
    expect(asFredrik.searchParams.get("connection")).toBe("error");
    expect(asFredrik.searchParams.get("reason")).toBe("wrong_session");
    expect((await callback(martin, stolen)).searchParams.get("reason")).toBe("invalid_state");
    expect((await callback(null, stolen)).searchParams.get("reason")).toBe("invalid_state");
    expect((await fredrik.get(`/connectors/${connector.id}`)).body.connector.status).toBe("not_connected");

    // The real sign-in.
    const ws = await martin.ws();
    const cb = await signInAtProvider(martin, connector.id, "martin@konto");
    const back = await callback(martin, cb);
    expect(back.origin + back.pathname).toBe("http://app.test/kopplingar");
    expect(back.searchParams.get("connection")).toBe("connected");
    expect(back.searchParams.get("connector")).toBe(connector.id);
    await ws.waitFor((e) => e.type === "connection.updated" && e.connectorId === connector.id && e.status === "connected");
    expect(fake.pkceVerified).toContain("martin@konto");
    // Dynamic client registration with the hub's callback.
    const registered = [...fake.clients.values()].find((c) => c.redirectUris.includes(`${t.baseUrl}/connectors/oauth/callback`));
    expect(registered).toBeDefined();
    // Replaying the callback does nothing.
    expect((await callback(martin, cb)).searchParams.get("reason")).toBe("invalid_state");
    expect((await martin.get(`/connectors/${connector.id}`)).body.connector.status).toBe("connected");
    expect((await fredrik.get(`/connectors/${connector.id}`)).body.connector.status).toBe("not_connected");

    // Tokens are stored encrypted.
    const [conn] = await t.hub.ctx.db
      .select()
      .from(connectorConnections)
      .where(and(eq(connectorConnections.connectorId, connector.id), eq(connectorConnections.userId, martin.user.id)));
    expect(conn!.accessTokenEnc).toMatch(/^v1:/);
    expect(conn!.refreshTokenEnc).toMatch(/^v1:/);
    for (const secret of fake.issuedSecrets()) {
      expect(conn!.accessTokenEnc).not.toContain(secret);
    }

    // Sync with the admin's own account, review, call.
    const sync = await martin.post(`/admin/connectors/${connector.id}/sync`);
    expect(sync.status).toBe(200);
    await review(martin, connector.id, "list_notes", { toolClass: "read", categories: [] });
    const bot = await martin.createBot(t);
    await martin.put(`/bots/${bot.id}/connectors/${connector.id}`, { access: "read" });
    const notes = `${connector.slug}__list_notes`;
    t.script.push(toolCall(notes), { text: "Klart." });
    await martin.waitForRun((await martin.send(bot.id, "1")).runId!);
    expect(lastToolResult(t.script.requests.at(-1)!)).toContain("hemligt-martin@konto-1");

    // The server forgets the access token: refreshed transparently on 401.
    fake.expireAccessTokens();
    t.script.push(toolCall(notes), { text: "Klart." });
    await martin.waitForRun((await martin.send(bot.id, "2")).runId!);
    expect(lastToolResult(t.script.requests.at(-1)!)).toContain("hemligt-martin@konto-1");
    expect(fake.tokenRequests.filter((r) => r.grant === "refresh_token")).toHaveLength(1);

    // An access token past its expiry time is refreshed before the request.
    await t.hub.ctx.db
      .update(connectorConnections)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(connectorConnections.connectorId, connector.id));
    t.script.push(toolCall(notes), { text: "Klart." });
    await martin.waitForRun((await martin.send(bot.id, "3")).runId!);
    expect(lastToolResult(t.script.requests.at(-1)!)).toContain("hemligt-martin@konto-1");
    expect(fake.tokenRequests.filter((r) => r.grant === "refresh_token")).toHaveLength(2);

    // Nothing secret in any API response or event.
    const bodies = [
      (await martin.get("/admin/connectors")).body,
      (await martin.get("/connectors")).body,
      (await martin.get(`/bots/${bot.id}/tools`)).body,
      (await martin.get("/admin/events?limit=200")).body,
      (await martin.get(`/bots/${bot.id}/events?limit=200`)).body,
      (await martin.get(`/bots/${bot.id}/messages`)).body,
    ];
    for (const secret of fake.issuedSecrets()) {
      for (const body of bodies) expect(JSON.stringify(body)).not.toContain(secret);
    }
    const realtime = JSON.stringify(ws.events);
    for (const secret of fake.issuedSecrets()) expect(realtime).not.toContain(secret);

    // The person revokes access at the provider: the refresh fails → needs_auth, the bot says so.
    fake.revokeAccount("martin@konto");
    t.script.push(toolCall(notes), { text: "Jag kommer inte åt appen." });
    const run4 = await martin.waitForRun((await martin.send(bot.id, "4")).runId!);
    expect(run4.status).toBe("completed");
    expect(lastToolResult(t.script.requests.at(-1)!)).toContain("loggar in igen");
    await ws.waitFor((e) => e.type === "connection.updated" && e.connectorId === connector.id && e.status === "needs_auth");
    const status = (await martin.get(`/connectors/${connector.id}`)).body.connector;
    expect(status).toMatchObject({ status: "needs_auth", statusMessage: "Inloggningen har gått ut eller återkallats. Koppla om kontot." });
    const thread = (await martin.get(`/bots/${bot.id}/messages`)).body.messages as { senderType: string; text: string; runId: string }[];
    const told = thread.filter((m) => m.senderType === "bot" && m.text.includes("inloggningen behöver förnyas"));
    expect(told).toHaveLength(1);
    expect(told[0]!.runId).toBe(run4.id);
    const botView = BotSchema.parse((await martin.get(`/bots/${bot.id}`)).body.bot);
    expect(botView.attention).toBe(true);
    expect(botView.connectorsNeedingAuth).toEqual([connector.id]);
    await ws.waitFor((e) => e.type === "bot.updated" && e.bot.id === bot.id && e.bot.connectorsNeedingAuth.length === 1);
    const evs = (await martin.get("/admin/events?limit=50")).body.events as { type: string; objectId: string }[];
    expect(evs.some((e) => e.type === "connection.needs_auth" && e.objectId === connector.id)).toBe(true);

    // The next run: the tool is still offered, so the bot can explain — once per run.
    t.script.push(toolCall(notes), toolCall(notes), { text: "Okej." });
    const run5 = await martin.waitForRun((await martin.send(bot.id, "5")).runId!);
    const after = (await martin.get(`/bots/${bot.id}/messages`)).body.messages as { text: string; runId: string }[];
    expect(after.filter((m) => m.runId === run5.id && m.text.includes("inloggningen behöver förnyas"))).toHaveLength(1);

    // Signing in again restores it and clears the bot's attention.
    await callback(martin, await signInAtProvider(martin, connector.id, "martin@konto"));
    expect((await martin.get(`/connectors/${connector.id}`)).body.connector.status).toBe("connected");
    expect(BotSchema.parse((await martin.get(`/bots/${bot.id}`)).body.bot).attention).toBe(false);

    // Disconnect deletes the tokens (and tells the provider).
    const revokedBefore = fake.revocations.length;
    const del = await martin.del(`/connectors/${connector.id}/connection`);
    expect(del.status).toBe(200);
    expect(del.body.connector.status).toBe("not_connected");
    expect(fake.revocations.length).toBeGreaterThan(revokedBefore);
    const rows = await t.hub.ctx.db.select().from(connectorConnections).where(eq(connectorConnections.connectorId, connector.id));
    expect(rows).toHaveLength(0);
    expect(t.hub.ctx.connectors.pool.has(connector.id, martin.user.id)).toBe(false);
    ws.close();
  });

  it("a provider outage during refresh keeps the connection; a later call refreshes", async () => {
    const connector = await addConnector(martin, fake, { mode: "oauth" });
    await callback(martin, await signInAtProvider(martin, connector.id, "martin@avbrott"));
    expect((await martin.post(`/admin/connectors/${connector.id}/sync`)).status).toBe(200);
    await review(martin, connector.id, "list_notes", { toolClass: "read", categories: [] });
    const bot = await martin.createBot(t);
    await martin.put(`/bots/${bot.id}/connectors/${connector.id}`, { access: "read" });
    const notes = `${connector.slug}__list_notes`;
    const expire = () =>
      t.hub.ctx.db
        .update(connectorConnections)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(connectorConnections.connectorId, connector.id));
    const outages = [
      { status: 503, contentType: "text/html", body: "<html><body>Service Unavailable</body></html>" },
      { status: 400, contentType: "application/json", body: JSON.stringify({ error: "temporarily_unavailable" }) },
      { status: 429, contentType: "application/json", body: JSON.stringify({ error: "too_many_requests" }) },
      { status: 500, contentType: "application/json", body: JSON.stringify({ error: "server_error" }) },
    ];
    for (const [i, outage] of outages.entries()) {
      await expire();
      fake.tokenOutage = outage;
      t.script.push(toolCall(notes), { text: "Jag försöker senare." });
      await martin.waitForRun((await martin.send(bot.id, `avbrott ${i}`)).runId!);
      expect(lastToolResult(t.script.requests.at(-1)!)).not.toContain("loggar in igen");
      expect((await martin.get(`/connectors/${connector.id}`)).body.connector.status).toBe("connected");
    }
    fake.tokenOutage = null;
    const refreshesBefore = fake.tokenRequests.filter((r) => r.grant === "refresh_token").length;
    t.script.push(toolCall(notes), { text: "Klart." });
    await martin.waitForRun((await martin.send(bot.id, "igen")).runId!);
    expect(lastToolResult(t.script.requests.at(-1)!)).toContain("hemligt-martin@avbrott");
    expect(fake.tokenRequests.filter((r) => r.grant === "refresh_token").length).toBe(refreshesBefore + 1);
    expect((await martin.get(`/connectors/${connector.id}`)).body.connector.status).toBe("connected");
  });

  it("an unfinished sign-in expires after 10 minutes", async () => {
    const connector = await addConnector(martin, fake, { mode: "oauth" });
    const cb = await signInAtProvider(martin, connector.id, "martin@konto");
    const [state] = await t.hub.ctx.db.select().from(connectorOAuthStates).where(eq(connectorOAuthStates.connectorId, connector.id));
    // createdAt is set by the database and expiresAt by the hub, so allow a small clock difference.
    const ttlMs = state!.expiresAt.getTime() - state!.createdAt.getTime();
    expect(Math.abs(ttlMs - 10 * 60_000)).toBeLessThan(2000);
    await t.hub.ctx.db
      .update(connectorOAuthStates)
      .set({ expiresAt: new Date(Date.now() - 1) })
      .where(eq(connectorOAuthStates.connectorId, connector.id));
    expect((await martin.get(`/connectors/${connector.id}`)).body.connector.status).toBe("not_connected");
    // Listing does not clean up; the periodic sweep does.
    await martin.get("/connectors");
    const states = () => t.hub.ctx.db.select().from(connectorOAuthStates).where(eq(connectorOAuthStates.connectorId, connector.id));
    expect(await states()).toHaveLength(1);
    expect(await t.hub.ctx.connectors.cleanupOAuthStates()).toBeGreaterThanOrEqual(1);
    expect(await states()).toHaveLength(0);
    expect((await callback(martin, cb)).searchParams.get("reason")).toMatch(/expired|invalid_state/);
    expect((await martin.get(`/connectors/${connector.id}`)).body.connector.status).toBe("not_connected");
  });

  it("the provider declining sign-in returns to the app with an error", async () => {
    const connector = await addConnector(martin, fake, { mode: "oauth" });
    const res = await martin.post(`/connectors/${connector.id}/connect`);
    const provider = await fetch(res.body.authorizationUrl, { redirect: "manual" }); // nobody signed in
    const back = await callback(martin, provider.headers.get("location")!);
    expect(back.searchParams.get("reason")).toBe("denied");
  });

  it("without dynamic registration an admin-entered client id and secret are used", async () => {
    const noDcr = await startFakeMcp({ auth: "oauth", dcr: false, staticClient: { clientId: "redaktionen", clientSecret: "klienthemlighet" } });
    const bare = await addConnector(martin, noDcr, { mode: "oauth" });
    const fail = await martin.post(`/connectors/${bare.id}/connect`);
    expect(fail.status).toBe(400);
    expect(fail.body.error.message).toContain("klient-id");

    const configured = await addConnector(martin, noDcr, {
      mode: "oauth",
      oauth: { clientId: "redaktionen", clientSecret: "klienthemlighet", scope: "notes.read" },
    });
    expect(configured.auth.oauth).toMatchObject({ clientId: "redaktionen", hasClientSecret: true, scope: "notes.read" });
    expect(JSON.stringify(configured)).not.toContain("klienthemlighet");
    const start = await martin.post(`/connectors/${configured.id}/connect`);
    expect(new URL(start.body.authorizationUrl).searchParams.get("scope")).toBe("notes.read");
    const provider = await fetch(start.body.authorizationUrl, { redirect: "manual", headers: { "x-fake-user": "martin@annat" } });
    const back = await callback(martin, provider.headers.get("location")!);
    expect(back.searchParams.get("connection")).toBe("connected");
    expect(noDcr.tokenRequests.at(-1)).toMatchObject({ grant: "authorization_code", clientId: "redaktionen" });
    await noDcr.stop();
  });
});
