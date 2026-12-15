import { createHash } from "node:crypto";
import { GOOGLE_WORKSPACE_SERVICES, type GoogleWorkspaceStatus } from "@redaktionen/shared";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { connectorConnections, connectors } from "../src/db/schema.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

const path = "/connectors/google-workspace";
const client = { clientId: "123-example.apps.googleusercontent.com", clientSecret: "only-in-the-hub" };
const gmail = GOOGLE_WORKSPACE_SERVICES.find((s) => s.key === "gmail")!;
const sheets = GOOGLE_WORKSPACE_SERVICES.find((s) => s.key === "google-sheets")!;
const drive = GOOGLE_WORKSPACE_SERVICES.find((s) => s.key === "google-drive")!;
let t: TestHub;
let admin: Client;
let member: Client;
let granted: string;
const exchanges: URLSearchParams[] = [];
const calls: string[] = [];

beforeAll(async () => {
  t = await startHub({
    connectorNet: {
      lookup: async () => [{ address: "8.8.8.8", family: 4 }],
      request: async (url, _, init) => {
        calls.push(url.href);
        if (url.href !== "https://oauth2.googleapis.com/token") throw new Error("Unplanned request");
        exchanges.push(new URLSearchParams(String(init?.body)));
        return Response.json({
          access_token: "test-access", refresh_token: "test-refresh", token_type: "Bearer",
          expires_in: 3600, scope: granted,
        });
      },
    },
  });
  admin = await t.login("Martin");
  member = await t.login("Fredrik");
  vi.spyOn(t.hub.ctx.connectors, "sync").mockImplementation(async (id) => ({
    connector: await t.hub.ctx.connectors.load(id), tools: [], added: [], changed: [], removed: [],
  }));
});

beforeEach(async () => {
  exchanges.length = 0;
  calls.length = 0;
  granted = sheets.scope;
  await t.hub.ctx.db.delete(connectors).where(inArray(connectors.url, GOOGLE_WORKSPACE_SERVICES.map((s) => s.url)));
});
afterAll(async () => { vi.restoreAllMocks(); await t.close(); });

async function seedGmail() {
  const res = await admin.post("/admin/connectors", {
    name: gmail.name, kind: "remote", url: gmail.url, auth: { mode: "oauth", oauth: { ...client, scope: gmail.scope } },
  });
  expect(res.status).toBe(201);
  return res.body.connector.id as string;
}
async function status(who = admin) {
  const res = await who.get<GoogleWorkspaceStatus>(path);
  expect(res.status).toBe(200);
  return res.body;
}
async function start(sourceId: string, who = admin, services = [sheets.key, drive.key] as string[]) {
  const res = await who.post(path + "/connect", { services, sourceId });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return new URL(res.body.authorizationUrl);
}
async function callback(url: URL, who = admin, error?: string) {
  const query = new URLSearchParams({ state: url.searchParams.get("state")!, ...(error ? { error } : { code: "demo-code" }) });
  const result = await fetch(t.baseUrl + "/connectors/oauth/callback?" + query, {
    redirect: "manual", headers: { cookie: who.cookie },
  });
  expect(result.status).toBe(302);
  return new URL(result.headers.get("location")!).searchParams;
}

it("reuses the Gmail web client, not the mailbox, and grants only the two selected apps in one PKCE exchange", async () => {
  const sourceId = await seedGmail();
  const catalog = await status();
  expect(catalog.sources).toEqual([{ id: sourceId, name: "Gmail" }]);
  expect(JSON.stringify(catalog)).not.toContain(client.clientSecret);
  const auth = await start(sourceId);
  expect(auth.origin + auth.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
  expect(auth.searchParams.get("client_id")).toBe(client.clientId);
  expect(auth.searchParams.get("scope")?.split(" ").sort()).toEqual(sheets.scope.split(" ").sort());
  expect(auth.searchParams.get("access_type")).toBe("offline");
  expect(auth.searchParams.get("code_challenge_method")).toBe("S256");
  expect(auth.href).not.toContain(client.clientSecret);
  const back = await callback(auth);
  expect(back.get("reason")).toBeNull();
  expect(back.get("workspace")).toBe("google");
  expect(back.get("connection")).toBe("connected");
  expect(exchanges).toHaveLength(1);
  expect(exchanges[0]!.get("client_secret")).toBe(client.clientSecret);
  expect(createHash("sha256").update(exchanges[0]!.get("code_verifier")!).digest("base64url"))
    .toBe(auth.searchParams.get("code_challenge"));
  const connected = (await status()).services.filter((s) => s.status === "connected");
  expect(connected.map((s) => s.key)).toEqual([drive.key, sheets.key]);
  expect((await status(member)).services.some((s) => s.status === "connected")).toBe(false);
  expect((await callback(auth)).get("reason")).toBe("invalid_state");
  const saved = await t.hub.ctx.db.select().from(connectorConnections).where(inArray(connectorConnections.connectorId,
    connected.map((s) => s.connectorId!)));
  expect(saved).toHaveLength(2);
  expect(JSON.stringify(saved)).not.toContain("test-refresh");
  expect(saved[0]!.refreshTokenEnc).not.toEqual(saved[1]!.refreshTokenEnc);
  expect((await admin.post(path + "/connect", { sourceId, services: [sheets.key] })).status).toBe(409);
  expect((await admin.del("/connectors/" + connected[0]!.connectorId + "/connection")).status).toBe(200);
  expect((await status()).services.filter((s) => s.status === "connected").map((s) => s.key)).toEqual([sheets.key]);
});

it("requires admin for setup but allows another user to connect configured services with their own consent", async () => {
  const sourceId = await seedGmail();
  const services = [drive.key, sheets.key];
  expect((await member.post(path + "/connect", { services, sourceId })).status).toBe(403);
  expect((await member.post(path + "/connect", { services, client })).status).toBe(403);
  expect((await callback(await start(sourceId), admin, "access_denied")).get("reason")).toBe("denied");
  expect((await callback(await start(sourceId, member), member)).get("connection")).toBe("connected");
  expect((await status()).services.some((s) => s.status === "connected")).toBe(false);
});

it("rejects partial consent, wrong session, expired configuration and duplicate or arbitrary services", async () => {
  const sourceId = await seedGmail();
  for (const services of [[sheets.key, sheets.key], ["other"], []]) {
    expect((await admin.post(path + "/connect", { services, sourceId })).status).toBe(400);
  }
  expect((await admin.post(path + "/connect", { services: [drive.key], sourceId, url: drive.url })).status).toBe(400);
  granted = drive.scope;
  expect((await callback(await start(sourceId))).get("reason")).toBe("incomplete_scopes");
  expect((await callback(await start(sourceId), member)).get("reason")).toBe("wrong_session");
  const url = await start(sourceId);
  const id = (await status()).services.find((s) => s.key === sheets.key)!.connectorId!;
  expect((await admin.patch("/admin/connectors/" + id, { enabled: false })).status).toBe(200);
  expect((await callback(url)).get("reason")).toBe("workspace_changed");
  expect(exchanges).toHaveLength(1);
  expect((await status()).services.some((s) => s.status === "connected")).toBe(false);
  expect((await admin.post(path + "/connect", { services: [sheets.key], sourceId })).status).toBe(409);
});

it("allows a first client once and never repurposes a stored secret for a different endpoint", async () => {
  const response = await admin.post(path + "/connect", { services: [gmail.key], client });
  expect(response.status).toBe(200);
  const sourceId = (await status()).sources[0]!.id;
  const input = {
    name: sheets.name, kind: "remote", url: sheets.url,
    auth: { mode: "oauth", oauth: { googleClientSourceId: sourceId, scope: sheets.scope } },
  };
  for (const extra of [
    { url: sheets.url + "?v=1" }, { url: sheets.url + "/other" }, { url: "https://example.org/mcp" },
    { headers: { "X-Test": "extra" } }, { auth: { mode: "oauth", oauth: { googleClientSourceId: sourceId, scope: gmail.scope } } },
  ]) {
    expect((await admin.post("/admin/connectors", { ...input, ...extra })).status).toBe(400);
  }
  const created = await admin.post("/admin/connectors", input);
  expect(created.status).toBe(201);
  expect(created.body.connector.auth.oauth).toMatchObject({ clientId: client.clientId, hasClientSecret: true });
  expect(JSON.stringify(created.body)).not.toContain(client.clientSecret);
  const id = created.body.connector.id;
  expect((await admin.patch("/admin/connectors/" + id, { url: "https://example.org/mcp" })).status).toBe(400);
  expect((await t.hub.ctx.db.select().from(connectors).where(eq(connectors.id, id)))[0]!.url).toBe(sheets.url);
});

it("preserves the original Gmail connection on cancellation, refresh and disconnect of Sheets", async () => {
  const sourceId = await seedGmail();
  granted = gmail.scope;
  const auth = await admin.post(`/connectors/${sourceId}/connect`);
  expect((await callback(new URL(auth.body.authorizationUrl))).get("connection")).toBe("connected");
  const readGmail = () => t.hub.ctx.db.select().from(connectorConnections).where(and(
    eq(connectorConnections.connectorId, sourceId), eq(connectorConnections.userId, admin.user.id)));
  const initial = await readGmail();
  const cancelled = await start(sourceId, admin, [sheets.key]);
  expect((await callback(cancelled, admin, "access_denied")).get("reason")).toBe("denied");
  expect(await readGmail()).toEqual(initial);
  granted = sheets.scope;
  const retry = await start(sourceId, admin, [sheets.key]);
  expect((await callback(retry)).get("connection")).toBe("connected");
  const id = (await status()).services.find((s) => s.key === sheets.key)!.connectorId!;
  await t.hub.ctx.db.update(connectorConnections).set({ expiresAt: new Date(0) }).where(eq(connectorConnections.connectorId, id));
  const row = await t.hub.ctx.connectors.load(id);
  const refreshed = await t.hub.ctx.connectors.credentials(row, admin.user.id);
  expect(refreshed.headers.Authorization).toBe("Bearer test-access");
  expect(exchanges.at(-1)?.get("grant_type")).toBe("refresh_token");
  expect((await admin.del(`/connectors/${id}/connection`)).status).toBe(200);
  expect(calls).toEqual(Array(3).fill("https://oauth2.googleapis.com/token"));
  expect(await readGmail()).toEqual(initial);
});

it("rolls back setup if a later service is blocked and rejects incomplete manual Google credentials", async () => {
  const sourceId = await seedGmail();
  const base = { name: sheets.name, kind: "remote", url: sheets.url };
  const incomplete = await admin.post("/admin/connectors", {
    ...base, auth: { mode: "oauth", oauth: { scope: sheets.scope, clientId: client.clientId } },
  });
  expect(incomplete.status).toBe(400);
  const disabled = await admin.post("/admin/connectors", {
    ...base, enabled: false, auth: { mode: "oauth", oauth: { ...client, scope: sheets.scope } },
  });
  expect(disabled.status).toBe(201);
  const batch = await admin.post(path + "/connect", { services: [drive.key, sheets.key], sourceId });
  expect(batch.status).toBe(409);
  expect((await status()).services.find((s) => s.key === drive.key)?.status).toBe("available");
  expect(calls).toEqual([]);
});
