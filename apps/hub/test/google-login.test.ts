import { randomBytes } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { configFromEnv } from "../src/config.js";
import { type FakeFaults, type FakeIdentity, type FakeOidc, startFakeOidc } from "../src/auth/fake/server.js";
import { OidcClient } from "../src/auth/oidc.js";
import { safeReturnTo } from "../src/auth/google.js";
import { bots, events, sessions, users } from "../src/db/schema.js";
import { RateLimiter } from "../src/lib/rate-limit.js";
import { startHub, type TestHub } from "./support/harness.js";
import { TEST_DATABASE_URL } from "./support/env.js";

/**
 * M7 (U-01): Google sign-in, against a fake OpenID provider (no test reaches Google).
 */

const CLIENT_ID = "test-client.apps.googleusercontent.com";
const CLIENT_SECRET = "test-secret";
const REDIRECT = "http://app.test/api/auth/google/callback";
const DOMAIN = "notisen-test.se";

let fake: FakeOidc;
let t: TestHub;

const uniq = () => randomBytes(4).toString("hex");

function cookiesOf(res: Response): Record<string, string> {
  const out: Record<string, string> = {};
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(";");
    const i = pair!.indexOf("=");
    out[pair!.slice(0, i)] = pair!.slice(i + 1);
  }
  return out;
}

interface SignIn {
  status: number;
  location: string | null;
  html: string;
  /** Cookies the hub set on the callback. */
  cookies: Record<string, string>;
  /** The callback address with code and state, and the cookie header that went with it (for replays). */
  callbackPath: string;
  cookieHeader: string;
}

/** start → fake /authorize → hub callback, as a browser would (redirects followed by hand). */
async function signIn(identity: FakeIdentity | null, faults: FakeFaults = {}, opts: { returnTo?: string; hub?: TestHub } = {}): Promise<SignIn> {
  const hub = opts.hub ?? t;
  const start = await fetch(
    `${hub.baseUrl}/auth/google/start${opts.returnTo !== undefined ? `?returnTo=${encodeURIComponent(opts.returnTo)}` : ""}`,
    {
      redirect: "manual",
    },
  );
  expect(start.status).toBe(302);
  const loginCookie = Object.entries(cookiesOf(start))
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
  if (identity) fake.next(identity, faults);
  const authorize = await fetch(start.headers.get("location")!, { redirect: "manual" });
  expect(authorize.status).toBe(302);
  const back = new URL(authorize.headers.get("location")!);
  expect(back.origin + back.pathname).toBe(REDIRECT);
  const callbackPath = `/auth/google/callback${back.search}`;
  const res = await fetch(`${hub.baseUrl}${callbackPath}`, { redirect: "manual", headers: { cookie: loginCookie } });
  return {
    status: res.status,
    location: res.headers.get("location"),
    html: await res.text(),
    cookies: cookiesOf(res),
    callbackPath,
    cookieHeader: loginCookie,
  };
}

async function addUser(over: Partial<typeof users.$inferInsert> = {}) {
  const email = `p-${uniq()}@${DOMAIN}`;
  const [row] = await t.hub.ctx.db
    .insert(users)
    .values({ email, name: `Person ${uniq()}`, role: "member", ...over })
    .returning();
  return row!;
}

async function lastRefusal() {
  const [row] = await t.hub.ctx.db.select().from(events).where(eq(events.type, "auth.login_refused")).orderBy(desc(events.createdAt)).limit(1);
  return row!;
}

function googleConfig(issuer: string, extra: Record<string, unknown> = {}) {
  return {
    authMode: "google",
    google: { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, issuer, redirectUri: REDIRECT, allowedDomains: [DOMAIN] },
    loginRateLimitPerMin: 10_000,
    ...extra,
  } as never;
}

beforeAll(async () => {
  fake = await startFakeOidc({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
  t = await startHub({ config: googleConfig(fake.issuer) });
});

afterAll(async () => {
  await t?.close();
  await fake?.close();
});

describe("Google sign-in (M7, U-01)", () => {
  it("GET /auth/config tells the app how to sign in; the dev login does not exist", async () => {
    expect((await (await fetch(`${t.baseUrl}/auth/config`)).json()) as unknown).toEqual({ authMode: "google", loginUrl: "/api/auth/google/start" });
    expect((await fetch(`${t.baseUrl}/auth/dev-users`)).status).toBe(404);
    expect((await fetch(`${t.baseUrl}/auth/dev-login`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(
      404,
    );
  });

  it("start sends the browser to the provider with PKCE S256, state and nonce, and sets a state cookie", async () => {
    const res = await fetch(`${t.baseUrl}/auth/google/start`, { redirect: "manual" });
    expect(res.status).toBe(302);
    const url = new URL(res.headers.get("location")!);
    expect(url.origin + url.pathname).toBe(`${fake.issuer}/authorize`);
    const p = url.searchParams;
    expect(p.get("client_id")).toBe(CLIENT_ID);
    expect(p.get("response_type")).toBe("code");
    expect(p.get("scope")).toBe("openid email profile");
    expect(p.get("redirect_uri")).toBe(REDIRECT);
    expect(p.get("code_challenge_method")).toBe("S256");
    expect(p.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(p.get("state")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(p.get("nonce")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(cookiesOf(res).redaktionen_login).toBe(p.get("state"));
    expect(res.headers.getSetCookie()[0]).toMatch(/HttpOnly/i);
    expect(res.headers.getSetCookie()[0]).toMatch(/SameSite=Lax/i);
  });

  it("a known person signs in: matched on the verified e-mail (any case), linked by Google's id, sent back to returnTo", async () => {
    const person = await addUser();
    const sub = `sub-${uniq()}`;
    const r = await signIn({ sub, email: person.email.toUpperCase(), email_verified: true, name: "Annat Namn" }, {}, { returnTo: "/bots?x=1" });
    expect(r.status).toBe(302);
    expect(r.location).toBe("/bots?x=1");
    const session = r.cookies.redaktionen_session;
    expect(session).toBeTruthy();
    const me = await fetch(`${t.baseUrl}/auth/me`, { headers: { cookie: `redaktionen_session=${session}` } });
    expect(me.status).toBe(200);
    expect(((await me.json()) as { user: { id: string; name: string } }).user).toMatchObject({ id: person.id, name: person.name });
    const [row] = await t.hub.ctx.db.select().from(users).where(eq(users.id, person.id));
    expect(row!.googleSub).toBe(sub);
    expect(row!.lastLoginAt).not.toBeNull();
    // A first sign-in gets the default bot, as with the dev login.
    expect((await t.hub.ctx.db.select().from(bots).where(eq(bots.ownerId, person.id))).length).toBe(1);
    const [login] = await t.hub.ctx.db
      .select()
      .from(events)
      .where(and(eq(events.type, "auth.login"), eq(events.actorId, person.id)));
    expect(login!.payload).toEqual({ method: "google", linked: true });

    // Next time Google's id is enough, even if the address at Google changed.
    const again = await signIn({ sub, email: `ny-${uniq()}@example.com`, email_verified: true });
    expect(again.status).toBe(302);
    expect(again.cookies.redaktionen_session).toBeTruthy();
  });

  it('email_verified as the string "true" is accepted (Google has sent both forms)', async () => {
    const person = await addUser();
    expect((await signIn({ sub: `sub-${uniq()}`, email: person.email, email_verified: "true" })).status).toBe(302);
  });

  it.each([
    ["wrong audience", { aud: "someone-else.apps.googleusercontent.com" }, "audience"],
    ["wrong audience among several", { aud: ["someone-else", "another"] }, "audience"],
    ["wrong issuer", { iss: "https://evil.example" }, "issuer"],
    ["expired token", { expiredBy: 600 }, "expired"],
    ["bad signature", { badSignature: true }, "signature"],
    ["wrong nonce", { nonce: "not-the-one" }, "nonce"],
    ["unsigned (alg none)", { alg: "none" }, "algorithm"],
  ] as [string, FakeFaults, string][])("refuses a token with %s", async (_label, faults, detail) => {
    const person = await addUser();
    const before = (await t.hub.ctx.db.select().from(sessions).where(eq(sessions.userId, person.id))).length;
    const r = await signIn({ sub: `sub-${uniq()}`, email: person.email, email_verified: true }, faults);
    expect(r.status).toBe(403);
    expect(r.cookies.redaktionen_session).toBeUndefined();
    expect(r.html).toContain("Inloggningen gick inte att verifiera");
    expect(r.html).toContain('href="/logga-in"');
    expect((await t.hub.ctx.db.select().from(sessions).where(eq(sessions.userId, person.id))).length).toBe(before);
    const ev = await lastRefusal();
    expect(ev.payload).toEqual({ method: "google", reason: "token", detail });
    // Not linked: the token was not trusted.
    const [row] = await t.hub.ctx.db.select().from(users).where(eq(users.id, person.id));
    expect(row!.googleSub).toBeNull();
  });

  it("refuses an unverified e-mail", async () => {
    const person = await addUser();
    const r = await signIn({ sub: `sub-${uniq()}`, email: person.email, email_verified: false });
    expect(r.status).toBe(403);
    expect(r.html).toContain("E-postadressen är inte bekräftad");
    expect((await lastRefusal()).payload).toEqual({ method: "google", reason: "email_unverified" });
  });

  it("a replayed or foreign state is refused (single use, and bound to the browser's cookie)", async () => {
    const person = await addUser();
    const ok = await signIn({ sub: `sub-${uniq()}`, email: person.email, email_verified: true });
    expect(ok.status).toBe(302);
    // The same callback again (a replay): the state is used up.
    const replay = await fetch(`${t.baseUrl}${ok.callbackPath}`, { redirect: "manual", headers: { cookie: ok.cookieHeader } });
    expect(replay.status).toBe(403);
    expect(await replay.text()).toContain("Inloggningen gick inte att slutföra");
    expect((await lastRefusal()).payload).toEqual({ method: "google", reason: "state", detail: "used_or_expired" });
    // A callback without the state cookie (another browser, or a link someone was sent).
    const start = await fetch(`${t.baseUrl}/auth/google/start`, { redirect: "manual" });
    fake.next({ sub: `sub-${uniq()}`, email: person.email, email_verified: true });
    const back = new URL((await fetch(start.headers.get("location")!, { redirect: "manual" })).headers.get("location")!);
    const foreign = await fetch(`${t.baseUrl}/auth/google/callback${back.search}`, { redirect: "manual" });
    expect(foreign.status).toBe(403);
    expect((await lastRefusal()).payload).toEqual({ method: "google", reason: "state", detail: "cookie_mismatch" });
    // An expired state.
    const start2 = await fetch(`${t.baseUrl}/auth/google/start`, { redirect: "manual" });
    const cookie2 = Object.entries(cookiesOf(start2))
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
    const { authLoginStates } = await import("../src/db/schema.js");
    await t.hub.ctx.db.update(authLoginStates).set({ expiresAt: new Date(Date.now() - 1000) });
    fake.next({ sub: `sub-${uniq()}`, email: person.email, email_verified: true });
    const back2 = new URL((await fetch(start2.headers.get("location")!, { redirect: "manual" })).headers.get("location")!);
    const expired = await fetch(`${t.baseUrl}/auth/google/callback${back2.search}`, { redirect: "manual", headers: { cookie: cookie2 } });
    expect(expired.status).toBe(403);
  });

  it("an unknown person is refused with a Swedish page, and the attempt is logged without token contents", async () => {
    const email = `okand-${uniq()}@example.com`;
    const r = await signIn({ sub: `sub-${uniq()}`, email, email_verified: true, name: "Okänd" });
    expect(r.status).toBe(403);
    expect(r.html).toContain("Du har inte tillgång till Redaktionen");
    expect(r.html).toContain('<html lang="sv">');
    const ev = await lastRefusal();
    expect(ev.payload).toEqual({ method: "google", reason: "unknown_person", email });
    expect(JSON.stringify(ev.payload)).not.toMatch(/eyJ|sub-/);
    expect((await t.hub.ctx.db.select().from(users).where(eq(users.email, email))).length).toBe(0);
  });

  it("refusal events (with the verified e-mail) are readable by admins only", async () => {
    const email = `okand-${uniq()}@example.com`;
    expect((await signIn({ sub: `sub-${uniq()}`, email, email_verified: true })).status).toBe(403);
    const sessionOf = async (person: { email: string }) => {
      const r = await signIn({ sub: `sub-${uniq()}`, email: person.email, email_verified: true });
      expect(r.status).toBe(302);
      const cookie = `redaktionen_session=${r.cookies.redaktionen_session}`;
      return (path: string) => fetch(`${t.baseUrl}${path}`, { headers: { cookie } });
    };
    const member = await sessionOf(await addUser());
    const admin = await sessionOf(await addUser({ role: "admin" }));

    // A member: no admin log, and the bot logs (their own bots) never carry account events.
    expect((await member("/admin/events")).status).toBe(403);
    const me = (await (await member("/auth/me")).json()) as { user: { id: string } };
    const own = await t.hub.ctx.db.select({ id: bots.id }).from(bots).where(eq(bots.ownerId, me.user.id));
    expect(own.length).toBeGreaterThan(0);
    for (const b of own) {
      const res = await member(`/bots/${b.id}/events?limit=200`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { events: { type: string }[] };
      expect(body.events.some((e) => e.type.startsWith("auth.") || e.type.startsWith("user."))).toBe(false);
      expect(JSON.stringify(body)).not.toContain(email);
    }
    // Even an event wrongly tied to a bot is not shown in the bot log.
    await t.hub.ctx.db
      .insert(events)
      .values({ actorType: "system", type: "auth.login_refused", botId: own[0]!.id, payload: { method: "google", email } });
    expect(JSON.stringify(await (await member(`/bots/${own[0]!.id}/events?limit=200`)).json())).not.toContain(email);

    // An admin sees it in /admin/events.
    let cursor: string | null = null;
    let found = false;
    for (let page = 0; page < 10 && !found; page++) {
      const res = await admin(`/admin/events?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { events: { type: string; payload: Record<string, unknown> }[]; nextCursor: string | null };
      found = body.events.some((e) => e.type === "auth.login_refused" && e.payload.email === email);
      cursor = body.nextCursor;
      if (!cursor) break;
    }
    expect(found).toBe(true);
  });

  it("an allowed domain lets a Workspace member in as a member on first sign-in; a consumer account with the same domain is not enough", async () => {
    const email = `ny-${uniq()}@${DOMAIN}`;
    // No hd claim: a private Google account that merely uses the address. Google's docs: check hd.
    const consumer = await signIn({ sub: `sub-${uniq()}`, email, email_verified: true });
    expect(consumer.status).toBe(403);
    expect((await lastRefusal()).payload).toMatchObject({ reason: "unknown_person" });
    // Another domain's Workspace.
    const other = await signIn({ sub: `sub-${uniq()}`, email: `x-${uniq()}@annan.se`, email_verified: true, hd: "annan.se" });
    expect(other.status).toBe(403);

    const sub = `sub-${uniq()}`;
    const r = await signIn({ sub, email, email_verified: true, hd: DOMAIN, name: "Ny Person" });
    expect(r.status).toBe(302);
    const [row] = await t.hub.ctx.db.select().from(users).where(eq(users.email, email));
    expect(row).toMatchObject({ name: "Ny Person", role: "member", googleSub: sub, deactivatedAt: null });
    const created = await t.hub.ctx.db
      .select()
      .from(events)
      .where(and(eq(events.type, "user.created"), eq(events.objectId, row!.id)));
    expect(created[0]!.payload).toEqual({ via: "allowed_domain", domain: DOMAIN, role: "member" });
  });

  it("a deactivated person is refused", async () => {
    const person = await addUser({ deactivatedAt: new Date() });
    const r = await signIn({ sub: `sub-${uniq()}`, email: person.email, email_verified: true });
    expect(r.status).toBe(403);
    expect(r.html).toContain("Ditt konto är avstängt");
    expect((await lastRefusal()).payload).toEqual({ method: "google", reason: "deactivated", email: person.email });
  });

  it("an address linked to another Google account is refused", async () => {
    const person = await addUser({ googleSub: `sub-${uniq()}` });
    const r = await signIn({ sub: `sub-${uniq()}`, email: person.email, email_verified: true });
    expect(r.status).toBe(403);
    expect((await lastRefusal()).payload).toMatchObject({ reason: "account_mismatch" });
  });

  it("the provider saying no (access_denied) gives the refusal page", async () => {
    const r = await signIn(null);
    expect(r.status).toBe(403);
    expect((await lastRefusal()).payload).toEqual({ method: "google", reason: "provider_error", detail: "access_denied" });
  });

  it("returnTo only allows paths inside the app", async () => {
    const person = await addUser();
    const r = await signIn({ sub: `sub-${uniq()}`, email: person.email, email_verified: true }, {}, { returnTo: "//evil.example/x" });
    expect(r.location).toBe("/");
    expect(safeReturnTo("/ok")).toBe("/ok");
    expect(safeReturnTo("https://evil.example")).toBe("/");
    expect(safeReturnTo("/\\evil.example")).toBe("/");
    expect(safeReturnTo("/a\nb")).toBe("/");
  });

  it("start and callback are rate limited per address", async () => {
    const limited = await startHub({ config: googleConfig(fake.issuer, { loginRateLimitPerMin: 2 }) });
    try {
      expect((await fetch(`${limited.baseUrl}/auth/google/start`, { redirect: "manual" })).status).toBe(302);
      expect((await fetch(`${limited.baseUrl}/auth/google/start`, { redirect: "manual" })).status).toBe(302);
      const third = await fetch(`${limited.baseUrl}/auth/google/start`, { redirect: "manual" });
      expect(third.status).toBe(429);
      expect(await third.text()).toContain("För många inloggningsförsök");
    } finally {
      await limited.close();
    }
  });

  it("the refusal page and the hub's responses carry security headers", async () => {
    const r = await fetch(`${t.baseUrl}/auth/google/callback?state=x&code=y`, { redirect: "manual" });
    expect(r.status).toBe(403);
    expect(r.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("x-frame-options")).toBe("DENY");
    expect(r.headers.get("cache-control")).toBe("no-store");
    // M7 step B: the wordmark, a dark mode, and still no script; the closed CSP allows the inline <style> only.
    const html = await r.text();
    expect(html).toContain('<div class="wordmark" aria-label="Redaktionen">Redaktionen</div>');
    expect(html).toContain("@media (prefers-color-scheme:dark)");
    expect(html).not.toMatch(/<script|\son\w+=|javascript:|<link|url\(|@import/i);
    const csp = r.headers.get("content-security-policy")!;
    expect(csp).toContain("style-src 'unsafe-inline'");
    expect(csp).not.toContain("script-src");
  });
});

describe("OIDC client details", () => {
  it("fetches the keys again when the token's kid is unknown, but not in a loop", async () => {
    const client = new OidcClient({ issuer: fake.issuer, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, redirectUri: REDIRECT });
    const fakeToken = (kid: string) =>
      `${Buffer.from(JSON.stringify({ alg: "RS256", kid })).toString("base64url")}.${Buffer.from("{}").toString("base64url")}.AAAA`;
    const before = fake.counters.jwks;
    await expect(client.verifyIdToken(fakeToken("unknown-1"), "n")).rejects.toMatchObject({ reason: "unknown_key" });
    await expect(client.verifyIdToken(fakeToken("unknown-2"), "n")).rejects.toMatchObject({ reason: "unknown_key" });
    // One fetch for the first token; the second unknown kid within a minute does not hammer the provider.
    expect(fake.counters.jwks - before).toBe(1);
  });

  it("RateLimiter counts per key and window", () => {
    let now = 0;
    const rl = new RateLimiter(2, 60_000, () => now);
    expect([rl.hit("a"), rl.hit("a"), rl.hit("a"), rl.hit("b")]).toEqual([true, true, false, true]);
    now = 60_000;
    expect(rl.hit("a")).toBe(true);
  });
});

describe("configuration (M7)", () => {
  const base = { DATABASE_URL: TEST_DATABASE_URL, SECRETS_KEY: randomBytes(32).toString("base64") };
  const google = { AUTH_MODE: "google", GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" };

  it("the dev login can never be on together with Google sign-in", () => {
    expect(() => configFromEnv({ ...base, ...google, WEB_ORIGIN: "https://r.example.se", DEV_AUTH_ALLOW_REMOTE: "true" })).toThrow(
      /DEV_AUTH_ALLOW_REMOTE/,
    );
  });

  it("Google sign-in needs a client and https (localhost excepted)", () => {
    expect(() => configFromEnv({ ...base, AUTH_MODE: "google", WEB_ORIGIN: "https://r.example.se" })).toThrow(/GOOGLE_CLIENT_ID/);
    expect(() => configFromEnv({ ...base, ...google, WEB_ORIGIN: "http://r.example.se" })).toThrow(/https/);
    expect(configFromEnv({ ...base, ...google, WEB_ORIGIN: "http://localhost:3000" }).authMode).toBe("google");
  });

  it("the dev login still refuses a non-loopback address unless explicitly allowed", () => {
    expect(() => configFromEnv({ ...base, HOST: "0.0.0.0" })).toThrow(/DEV_AUTH_ALLOW_REMOTE/);
    expect(configFromEnv({ ...base, HOST: "0.0.0.0", DEV_AUTH_ALLOW_REMOTE: "true" }).devAuthAllowRemote).toBe(true);
  });

  it("behind https the session cookie is Secure and __Host- prefixed; defaults follow WEB_ORIGIN", () => {
    const c = configFromEnv({
      ...base,
      ...google,
      WEB_ORIGIN: "https://r.example.se/",
      AUTH_ALLOWED_DOMAINS: "Notisen.se, @exempel.se",
      TRUST_PROXY: "10.0.0.0/8, 127.0.0.1",
    });
    expect(c.webOrigin).toBe("https://r.example.se");
    expect(c.cookieSecure).toBe(true);
    expect(c.sessionCookieName).toBe("__Host-redaktionen_session");
    expect(c.google).toMatchObject({
      redirectUri: "https://r.example.se/api/auth/google/callback",
      allowedDomains: ["notisen.se", "exempel.se"],
      issuer: "https://accounts.google.com",
    });
    expect(c.trustProxy).toEqual(["10.0.0.0/8", "127.0.0.1"]);
    const dev = configFromEnv({ ...base });
    expect(dev.sessionCookieName).toBe("redaktionen_session");
    expect(dev.trustProxy).toBe(false);
  });
});
