import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ConnectorNet } from "../src/connectors/net.js";
import { addConnector } from "./support/connectors.js";
import { type FakeMcpServer, startFakeMcp } from "./support/fake-mcp.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/**
 * "Public" without real DNS: an injected resolver gives the test hosts public or private
 * addresses, and an injected transport delivers requests for the public test host to the fake
 * server on loopback. The checks themselves (https, public addresses only) are the real ones.
 */
const PUBLIC_HOST = "mcp.publik.test";
const hosts: Record<string, string> = {
  [PUBLIC_HOST]: "93.184.216.34",
  "auth.publik.test": "93.184.216.35",
  "intern.test": "10.0.0.7",
};
let fake: FakeMcpServer;
const requested: string[] = [];

const net: Partial<ConnectorNet> = {
  lookup: async (host) => {
    const address = hosts[host];
    if (!address) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" });
    return [{ address, family: 4 }];
  },
  request: async (url, addresses, init) => {
    requested.push(url.href);
    expect(addresses.every((a) => Object.values(hosts).includes(a.address))).toBe(true);
    const real = new URL(url.pathname + url.search, fake.baseUrl);
    const res = await fetch(real, { ...init, redirect: "manual" });
    // Like the real transport: the response does not reveal where it was delivered.
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: res.headers });
  },
};

let t: TestHub;
let martin: Client;
beforeAll(async () => {
  t = await startHub({ connectorNet: net });
  martin = await t.login("Martin");
});
afterAll(async () => {
  await t.close();
  await fake?.stop();
});

async function publicConnector(overrides: { metadata?: Record<string, string>; authorizationServers?: string[] }) {
  await fake?.stop();
  fake = await startFakeMcp({ auth: "oauth", dcr: true, publishedBase: `https://${PUBLIC_HOST}`, ...overrides });
  const res = await martin.post("/admin/connectors", {
    name: `Publik ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    kind: "remote",
    url: `https://${PUBLIC_HOST}/mcp`,
    auth: { mode: "oauth" },
  });
  expect(res.status).toBe(201);
  return res.body.connector as { id: string };
}

describe("connector addresses (SSRF)", () => {
  it("a connector on a public address must use https; internal addresses may use http", async () => {
    const base = { kind: "remote", auth: { mode: "none" } };
    const bad = await martin.post("/admin/connectors", { ...base, name: "Publik http", url: `http://${PUBLIC_HOST}/mcp` });
    expect(bad.status).toBe(400);
    expect(bad.body.error.message).toContain("https://");
    // A name that cannot be resolved is treated as public.
    expect((await martin.post("/admin/connectors", { ...base, name: "Okänd http", url: "http://finns-inte.test/mcp" })).status).toBe(400);
    const odd = await martin.post("/admin/connectors", { ...base, name: "Fil", url: "file:///etc/passwd" });
    expect(odd.status).toBe(400);
    // Internal: a private name and plain loopback are fine over http (admins are trusted).
    const internal = await martin.post("/admin/connectors", { ...base, name: "Intern http", url: "http://intern.test/mcp" });
    expect(internal.status).toBe(201);
    // Changing an existing connector to a public http address is refused too.
    const patched = await martin.patch(`/admin/connectors/${internal.body.connector.id}`, { url: `http://${PUBLIC_HOST}/mcp` });
    expect(patched.status).toBe(400);
  });

  it("refuses a token endpoint on a loopback address", async () => {
    const c = await publicConnector({ metadata: { token_endpoint: "http://127.0.0.1:9/token" } });
    const res = await martin.post(`/connectors/${c.id}/connect`);
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain("tokenadressen");
    expect(res.body.error.message).toContain("https");
  });

  it("refuses a token endpoint whose https name resolves to a private address", async () => {
    const c = await publicConnector({ metadata: { token_endpoint: "https://intern.test/token" } });
    const res = await martin.post(`/connectors/${c.id}/connect`);
    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe(
      "Servern pekar tokenadressen till en intern eller privat adress (intern.test). Det är inte tillåtet för en koppling på en publik adress.",
    );
  });

  it("refuses a registration endpoint on a private address before calling it", async () => {
    const c = await publicConnector({ metadata: { registration_endpoint: "https://10.1.2.3/register" } });
    requested.length = 0;
    const res = await martin.post(`/connectors/${c.id}/connect`);
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain("registreringsadressen");
    expect(requested.some((u) => u.includes("10.1.2.3"))).toBe(false);
  });

  it("refuses an authorization server that the resource metadata points at an internal address", async () => {
    const c = await publicConnector({ authorizationServers: ["https://intern.test"] });
    requested.length = 0;
    const res = await martin.post(`/connectors/${c.id}/connect`);
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain("intern.test");
    expect(requested.every((u) => new URL(u).hostname === PUBLIC_HOST)).toBe(true);
  });

  it("refuses an authorization page that is not http(s)", async () => {
    const c = await publicConnector({ metadata: { authorization_endpoint: "javascript:alert(1)" } });
    const res = await martin.post(`/connectors/${c.id}/connect`);
    expect(res.status).toBe(400);
  });

  it("a public connector with public https endpoints signs in through the guarded path", async () => {
    const c = await publicConnector({});
    requested.length = 0;
    const res = await martin.post(`/connectors/${c.id}/connect`);
    expect(res.status).toBe(200);
    const authUrl = new URL(res.body.authorizationUrl);
    expect(authUrl.origin).toBe(`https://${PUBLIC_HOST}`);
    // Discovery and registration went through the guarded transport only.
    expect(requested.some((u) => u.endsWith("/register"))).toBe(true);
    expect(requested.every((u) => u.startsWith(`https://${PUBLIC_HOST}/`))).toBe(true);
    // The code exchange at the callback also goes through it.
    const atFake = new URL(authUrl.pathname + authUrl.search, fake.baseUrl);
    const provider = await fetch(atFake, { redirect: "manual", headers: { "x-fake-user": "martin@publik" } });
    const back = await fetch(provider.headers.get("location")!, { redirect: "manual", headers: { cookie: martin.cookie } });
    expect(new URL(back.headers.get("location")!).searchParams.get("connection")).toBe("connected");
    expect(requested).toContain(`https://${PUBLIC_HOST}/token`);
  });
});

describe("internal connectors", () => {
  it("a connector on loopback with loopback endpoints still signs in", async () => {
    const internalFake = await startFakeMcp({ auth: "oauth", dcr: true });
    try {
      const c = await addConnector(martin, internalFake, { mode: "oauth" });
      requested.length = 0;
      const res = await martin.post(`/connectors/${c.id}/connect`);
      expect(res.status).toBe(200);
      const authUrl = new URL(res.body.authorizationUrl);
      expect(authUrl.origin).toBe(internalFake.baseUrl);
      const provider = await fetch(authUrl, { redirect: "manual", headers: { "x-fake-user": "martin@intern" } });
      const back = await fetch(provider.headers.get("location")!, { redirect: "manual", headers: { cookie: martin.cookie } });
      expect(new URL(back.headers.get("location")!).searchParams.get("connection")).toBe("connected");
      expect((await martin.get(`/connectors/${c.id}`)).body.connector.status).toBe("connected");
      // The guarded transport is only for public connectors.
      expect(requested).toEqual([]);
    } finally {
      await internalFake.stop();
    }
  });
});
