import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "../src/db/client.js";
import { runMigrations } from "../src/db/migrate.js";
import { RotationError, rotateSecrets } from "../src/db/rotate-secrets.js";
import { bots, connectorConnections, connectors, providers, pushVapid, slackConnections, users, vaultItems, webhooks } from "../src/db/schema.js";
import { decryptSecret, encryptSecret } from "../src/lib/crypto.js";
import { requestLogSerializers } from "../src/security.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";
import { TEST_DATABASE_URL } from "./support/env.js";

/**
 * M7: production hardening – the Origin check, security headers, rate limits on public endpoints,
 * request logs, SECRETS_KEY rotation and the migration lock.
 */

let t: TestHub;
let martin: Client;

beforeAll(async () => {
  t = await startHub({ config: { webhookRateLimitPerMin: 3 } as never });
  martin = await t.login("Martin");
});

afterAll(async () => {
  await t?.close();
});

describe("Origin check (CSRF)", () => {
  const origin = () => t.hub.ctx.config.webOrigin;

  async function post(path: string, headers: Record<string, string>) {
    return fetch(`${t.baseUrl}${path}`, {
      method: "POST",
      headers: { cookie: martin.cookie, "content-type": "application/json", ...headers },
      body: JSON.stringify({ name: `Bot ${randomBytes(3).toString("hex")}`, modelId: t.scriptedModelId }),
    });
  }

  it("a state-changing request with the session cookie from another origin is refused", async () => {
    const res = await post("/bots", { origin: "https://evil.example" });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { message: string } }).error.message).toBe("Förfrågan kom från en annan webbplats och nekades.");
    expect((await post("/bots", { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await post("/bots", { "sec-fetch-site": "same-site", origin: "https://sub.example" })).status).toBe(403);
  });

  it("the app's own origin, and clients that send no Origin (scripts, tests), pass", async () => {
    expect((await post("/bots", { origin: origin(), "sec-fetch-site": "same-origin" })).status).toBe(201);
    expect((await post("/bots", {})).status).toBe(201);
  });

  it("reads and requests without a session are not affected", async () => {
    expect((await fetch(`${t.baseUrl}/bots`, { headers: { cookie: martin.cookie, origin: "https://evil.example" } })).status).toBe(200);
    const anon = await fetch(`${t.baseUrl}/auth/logout`, { method: "POST", headers: { origin: "https://evil.example" } });
    expect(anon.status).toBe(200);
  });
});

describe("security headers and logs", () => {
  it("every hub response says nosniff, no framing, a closed CSP", async () => {
    for (const path of ["/health", "/auth/me", "/finns-inte"]) {
      const res = await fetch(`${t.baseUrl}${path}`);
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("x-frame-options")).toBe("DENY");
      expect(res.headers.get("referrer-policy")).toBe("same-origin");
      expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    }
  });

  it("GET /auth/config in dev mode", async () => {
    expect(await (await fetch(`${t.baseUrl}/auth/config`)).json()).toEqual({ authMode: "dev", loginUrl: null });
  });

  it("request logs drop the query string (sign-in codes and states)", () => {
    expect(requestLogSerializers.req({ method: "GET", url: "/auth/google/callback?code=abc&state=def", ip: "10.0.0.1" })).toEqual({
      method: "GET",
      url: "/auth/google/callback",
      remoteAddress: "10.0.0.1",
    });
  });
});

describe("rate limit on public webhooks", () => {
  it("answers 429 before reading the body once an address or a hook sends too much", async () => {
    const bot = await martin.createBot(t);
    const hook = (await martin.post(`/bots/${bot.id}/webhooks`, { name: "Flod", task: "Sammanfatta" })).body.webhook as { id: string };
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      const res = await fetch(`${t.baseUrl}/hooks/${hook.id}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      statuses.push(res.status);
    }
    // Unsigned: refused by the signature check (401) until the limit, then 429.
    expect(statuses.slice(0, 3).every((s) => s !== 429)).toBe(true);
    expect(statuses[3]).toBe(429);
  });
});

describe("SECRETS_KEY rotation", () => {
  const dbName = `redaktionen_rotate_${randomBytes(3).toString("hex")}`;
  const url = TEST_DATABASE_URL.replace(/\/[^/]+$/, `/${dbName}`);
  const admin = createDatabase(TEST_DATABASE_URL);

  beforeAll(async () => {
    await admin.db.execute(sql.raw(`CREATE DATABASE ${dbName}`));
  });
  afterAll(async () => {
    // Without FORCE: a backend still closing must not be killed under another pool (an unhandled
    // "terminating connection" error). Retry until every connection to it is gone.
    for (let i = 0; ; i++) {
      try {
        await admin.db.execute(sql.raw(`DROP DATABASE IF EXISTS ${dbName}`));
        break;
      } catch (err) {
        if (i >= 50) throw err;
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    await admin.close();
  });

  it("re-encrypts every secret in one transaction; a repeat is harmless; a foreign value changes nothing", async () => {
    const database = createDatabase(url);
    const { db } = database;
    try {
      await runMigrations(db, { lockPool: database.pool });
      const oldKey = randomBytes(32);
      const newKey = randomBytes(32);
      const enc = (s: string) => encryptSecret(s, oldKey);
      const [u] = await db.insert(users).values({ email: "a@x.se", name: "A" }).returning();
      const [p] = await db
        .insert(providers)
        .values({ name: "P", kind: "openai-compatible", baseUrl: "http://x", apiKeyEncrypted: enc("sk-provider") })
        .returning();
      const [c] = await db
        .insert(connectors)
        .values({
          slug: "c",
          name: "C",
          iconInitial: "C",
          iconColor: "#000",
          kind: "remote",
          authMode: "oauth",
          secretsEnc: enc('{"sharedSecret":"s"}'),
          oauthState: { registered: { clientId: "cid", clientSecretEnc: enc("client-secret"), redirectUri: "http://x", registeredAt: "2026-01-01" } },
        } as never)
        .returning();
      await db
        .insert(connectorConnections)
        .values({ connectorId: c!.id, userId: u!.id, status: "connected", accessTokenEnc: enc("at"), refreshTokenEnc: enc("rt") });
      const [b] = await db
        .insert(bots)
        .values({ ownerId: u!.id, name: "B", avatar: { kind: "shape", shape: "circle", color: "#112233" } } as never)
        .returning();
      await db
        .insert(webhooks)
        .values({ botId: b!.id, ownerId: u!.id, name: "W", task: "T", secretEnc: enc("whsec"), secretCreatedAt: new Date() } as never);
      await db.insert(vaultItems).values({ ownerId: u!.id, title: "V", site: "x.se", username: "u", passwordEncrypted: enc("pw") });
      await db
        .insert(slackConnections)
        .values({ botId: b!.id, ownerId: u!.id, teamId: "T", appTokenEnc: enc("xapp"), botTokenEnc: enc("xoxb") } as never);

      await db.insert(pushVapid).values({ publicKey: "pub", privateKeyEnc: enc("vapid-private") });

      const out = await rotateSecrets(db, oldKey, newKey);
      expect(out.rotated).toMatchObject({
        providers: 1,
        connectors: 1,
        connector_connections: 2,
        webhooks: 1,
        vault_items: 1,
        slack_connections: 2,
        push_vapid: 1,
        connector_oauth_clients: 1,
      });
      const [p2] = await db.select().from(providers).where(eq(providers.id, p!.id));
      expect(decryptSecret(p2!.apiKeyEncrypted!, newKey)).toBe("sk-provider");
      expect(() => decryptSecret(p2!.apiKeyEncrypted!, oldKey)).toThrow();
      const [c2] = await db.select().from(connectors).where(eq(connectors.id, c!.id));
      expect(decryptSecret(c2!.oauthState.registered!.clientSecretEnc!, newKey)).toBe("client-secret");
      const [s2] = await db.select().from(slackConnections);
      expect(decryptSecret(s2!.botTokenEnc, newKey)).toBe("xoxb");

      // Running it again (e.g. after a crash before SECRETS_KEY was changed) does nothing harmful.
      const again = await rotateSecrets(db, oldKey, newKey);
      expect(Object.values(again.rotated).reduce((a, n) => a + n, 0)).toBe(0);
      expect(again.alreadyNew).toBe(10);

      // A value under a third key: the rotation stops and nothing changes.
      await db.update(vaultItems).set({ passwordEncrypted: encryptSecret("pw", randomBytes(32)) });
      const third = randomBytes(32);
      await expect(rotateSecrets(db, newKey, third)).rejects.toBeInstanceOf(RotationError);
      const [p3] = await db.select().from(providers).where(eq(providers.id, p!.id));
      expect(p3!.apiKeyEncrypted).toBe(p2!.apiKeyEncrypted);
      await expect(rotateSecrets(db, newKey, newKey)).rejects.toBeInstanceOf(RotationError);
    } finally {
      await database.close();
    }
  });

  it("two migration runners at once: one waits for the other (advisory lock), both finish", async () => {
    const a = createDatabase(url);
    const b = createDatabase(url);
    try {
      await Promise.all([runMigrations(a.db, { lockPool: a.pool }), runMigrations(b.db, { lockPool: b.pool })]);
      const rows = await a.db.execute(sql`select count(*)::int as n from drizzle.__drizzle_migrations`);
      expect((rows.rows[0] as { n: number }).n).toBeGreaterThan(20);
    } finally {
      await a.close();
      await b.close();
    }
  });
});
