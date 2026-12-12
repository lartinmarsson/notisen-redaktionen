import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { suggestFromAnnotations } from "../src/connectors/classify.js";
import { OAuthClientRejectedError, OAuthSetupError, webApiTokenResponses } from "../src/connectors/oauth.js";
import { connectorConnections } from "../src/db/schema.js";
import type { ChatMessage } from "../src/providers/types.js";
import { addConnector, review, toolCall } from "./support/connectors.js";
import { type FakeMcpServer, startFakeMcp } from "./support/fake-mcp.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/**
 * Slack's MCP server (mcp.slack.com): no dynamic registration, so an admin enters the Slack
 * app's client id and secret; the token endpoint (oauth.v2.user.access) answers like Slack's
 * web API: HTTP 200 with `ok`, errors as `{ ok: false, error }`, scopes comma-separated.
 */

const SCOPE = "search:read.public,chat:write";
const CLIENT = { clientId: "slackapp", clientSecret: "slackhemlighet" };

let t: TestHub;
let martin: Client;
let top: FakeMcpServer;
let nested: FakeMcpServer;

beforeAll(async () => {
  t = await startHub();
  martin = await t.login("Martin");
  top = await startFakeMcp({ auth: "oauth", dcr: false, staticClient: CLIENT, webApiTokens: "top" });
  nested = await startFakeMcp({ auth: "oauth", dcr: false, staticClient: CLIENT, webApiTokens: "authed_user" });
});
afterAll(async () => {
  await t.close();
  await top.stop();
  await nested.stop();
});
beforeEach(() => t.script.reset());

const lastToolResult = (msgs: ChatMessage[]) =>
  [...msgs].reverse().find((m): m is Extract<ChatMessage, { role: "tool" }> => m.role === "tool")!.content;

async function signIn(c: Client, connectorId: string, account: string): Promise<URL> {
  const start = await c.post(`/connectors/${connectorId}/connect`);
  expect(start.status).toBe(200);
  const authUrl = new URL(start.body.authorizationUrl);
  // The scopes go to the provider exactly as the admin wrote them (Slack: comma-separated).
  expect(authUrl.searchParams.get("scope")).toBe(SCOPE);
  const provider = await fetch(authUrl, { redirect: "manual", headers: { "x-fake-user": account } });
  expect(provider.status).toBe(302);
  const res = await fetch(provider.headers.get("location")!, { redirect: "manual", headers: { cookie: c.cookie } });
  expect(res.status).toBe(302);
  return new URL(res.headers.get("location")!);
}

async function connection(connectorId: string) {
  const [row] = await t.hub.ctx.db
    .select()
    .from(connectorConnections)
    .where(and(eq(connectorConnections.connectorId, connectorId), eq(connectorConnections.userId, martin.user.id)));
  return row;
}

describe("Slack-shaped OAuth (web API token responses)", () => {
  it("top-level tokens: sign-in, tool call, refresh with rotation, revoked refresh → needs_auth", async () => {
    const connector = await addConnector(martin, top, { mode: "oauth", oauth: { ...CLIENT, scope: SCOPE } });
    const back = await signIn(martin, connector.id, "martin@slack");
    expect(back.searchParams.get("connection")).toBe("connected");
    const conn = await connection(connector.id);
    expect(conn).toMatchObject({ status: "connected", scope: SCOPE, tokenType: "user" });
    expect(conn!.refreshTokenEnc).toMatch(/^v1:/);
    expect(top.tokenRequests.at(-1)).toMatchObject({ grant: "authorization_code", clientId: "slackapp" });

    expect((await martin.post(`/admin/connectors/${connector.id}/sync`)).status).toBe(200);
    await review(martin, connector.id, "list_notes", { toolClass: "read", categories: [] });
    const bot = await martin.createBot(t);
    await martin.put(`/bots/${bot.id}/connectors/${connector.id}`, { access: "read" });
    const notes = `${connector.slug}__list_notes`;
    t.script.push(toolCall(notes), { text: "Klart." });
    await martin.waitForRun((await martin.send(bot.id, "1")).runId!);
    expect(lastToolResult(t.script.requests.at(-1)!)).toContain("hemligt-martin@slack-1");

    // The access token stops working: refreshed with a web-API-shaped answer, then the call succeeds.
    top.expireAccessTokens();
    t.script.push(toolCall(notes), { text: "Klart." });
    await martin.waitForRun((await martin.send(bot.id, "2")).runId!);
    expect(lastToolResult(t.script.requests.at(-1)!)).toContain("hemligt-martin@slack-1");
    expect(top.tokenRequests.filter((r) => r.grant === "refresh_token")).toHaveLength(1);
    const rotated = await connection(connector.id);
    expect(rotated!.refreshTokenEnc).not.toBe(conn!.refreshTokenEnc);

    // The person revokes the app in Slack: { ok: false, error: "invalid_refresh_token" } → needs_auth.
    top.revokeAccount("martin@slack");
    t.script.push(toolCall(notes), { text: "Jag kommer inte åt Slack." });
    await martin.waitForRun((await martin.send(bot.id, "3")).runId!);
    expect((await martin.get(`/connectors/${connector.id}`)).body.connector.status).toBe("needs_auth");
  });

  it("tokens under authed_user are read too", async () => {
    const connector = await addConnector(martin, nested, { mode: "oauth", oauth: { ...CLIENT, scope: SCOPE } });
    const back = await signIn(martin, connector.id, "martin@slack");
    expect(back.searchParams.get("connection")).toBe("connected");
    const conn = await connection(connector.id);
    expect(conn).toMatchObject({ status: "connected", scope: SCOPE });
    expect(conn!.accessTokenEnc).toMatch(/^v1:/);
    expect(conn!.refreshTokenEnc).toMatch(/^v1:/);
    expect(conn!.expiresAt).not.toBeNull();
  });

  it("a wrong client secret (ok: false with HTTP 200) comes back as client_rejected, not connected", async () => {
    const connector = await addConnector(martin, top, {
      mode: "oauth",
      oauth: { clientId: CLIENT.clientId, clientSecret: "fel-hemlighet", scope: SCOPE },
    });
    const back = await signIn(martin, connector.id, "martin@slack");
    expect(back.searchParams.get("connection")).toBe("error");
    expect(back.searchParams.get("reason")).toBe("client_rejected");
    expect((await martin.get(`/connectors/${connector.id}`)).body.connector.status).not.toBe("connected");
  });
});

describe("webApiTokenResponses", () => {
  const reply = (status: number, body: unknown, type = "application/json; charset=utf-8") =>
    webApiTokenResponses(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": type } }));
  const call = (f: typeof fetch) => f("https://slack.example/api/oauth.v2.user.access", { method: "POST" });

  it("ok: false becomes a Swedish error naming the code", async () => {
    const err = await call(reply(200, { ok: false, error: "invalid_code" })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OAuthSetupError);
    expect(err).not.toBeInstanceOf(OAuthClientRejectedError);
    expect((err as Error).message).toBe("Tjänsten nekade inloggningen (invalid_code). Inloggningskoden gick inte att använda. Logga in igen.");

    const app = await call(reply(200, { ok: false, error: "bad_redirect_uri" })).catch((e: unknown) => e);
    expect(app).toBeInstanceOf(OAuthClientRejectedError);
    expect((app as Error).message).toContain("Redirect URLs");

    const unknown = await call(reply(200, { ok: false, error: "nytt_fel<script>" })).catch((e: unknown) => e);
    expect((unknown as Error).message).toBe("Tjänsten nekade inloggningen (nytt_felscript). Logga in igen.");
  });

  it("ratelimited is not a rejection (the connection is kept)", async () => {
    const err = await call(reply(200, { ok: false, error: "ratelimited" })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(OAuthSetupError);
    expect((err as Error).message).toContain("Försök igen om en stund");
  });

  it("normalises the token shapes", async () => {
    const flat = await (await call(reply(200, { ok: true, access_token: "xoxp-1", scope: "chat:write", team: { id: "T" } }))).json();
    expect(flat).toEqual({ access_token: "xoxp-1", token_type: "Bearer", scope: "chat:write" });
    const under = await (
      await call(
        reply(200, {
          ok: true,
          access_token: null,
          authed_user: { id: "U1", access_token: "xoxp-2", token_type: "user", refresh_token: "xoxe-1", expires_in: 43200, scope: "a,b" },
        }),
      )
    ).json();
    expect(under).toEqual({ access_token: "xoxp-2", token_type: "user", refresh_token: "xoxe-1", expires_in: 43200, scope: "a,b" });
    await expect(call(reply(200, { ok: true, authed_user: { id: "U1" } }))).rejects.toBeInstanceOf(OAuthSetupError);
  });

  it("leaves standard responses alone", async () => {
    const standard = { access_token: "at", token_type: "Bearer", expires_in: 3600 };
    expect(await (await call(reply(200, standard))).json()).toEqual(standard);
    const error = await call(reply(400, { error: "invalid_grant" }));
    expect(error.status).toBe(400);
    expect(await error.json()).toEqual({ error: "invalid_grant" });
    expect(await (await call(reply(200, { ok: true }, "text/plain"))).text()).toBe('{"ok":true}');
  });
});

describe("classification of Slack's MCP tools", () => {
  it("reading and searching is read; sending, scheduling, drafts and canvases are write and ask first", () => {
    for (const name of ["slack_search_public", "slack_search_public_and_private", "slack_read_channel", "slack_read_thread", "slack_search_users", "slack_read_user_profile"]) {
      expect(suggestFromAnnotations({}, name)).toEqual({ toolClass: "read", categories: [] });
    }
    for (const name of ["slack_send_message", "slack_schedule_message", "slack_send_message_draft", "slack_create_canvas", "slack_update_canvas"]) {
      // Whatever the server's annotations claim.
      expect(suggestFromAnnotations({ readOnlyHint: true }, name)).toEqual({ toolClass: "write", categories: ["send_external"] });
    }
    // A known read tool the server marks destructive is not read.
    expect(suggestFromAnnotations({ destructiveHint: true }, "slack_read_thread")).toEqual({ toolClass: "write", categories: ["send_external", "delete"] });
    // Unknown names follow the annotations as before.
    expect(suggestFromAnnotations({ readOnlyHint: true }, "list_notes")).toEqual({ toolClass: "read", categories: [] });
    expect(suggestFromAnnotations({}, "list_notes")).toEqual({ toolClass: "write", categories: ["send_external"] });
  });
});
