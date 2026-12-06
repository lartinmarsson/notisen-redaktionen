import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { toolCalls } from "../src/db/schema.js";
import { browserBot, lastTool, refOf, startBrowserHub, waitUntil } from "./support/browser.js";
import { type FakeSite, startFakeSite } from "./support/fake-site.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/** W-01: the network lock, the queue per profile, persistent and separate profiles. */
describe("browser: network lock, queue and profiles", () => {
  let site: FakeSite;
  let t: TestHub;
  let martin: Client;

  beforeAll(async () => {
    site = await startFakeSite();
    t = await startBrowserHub(site);
    martin = await t.login("Martin");
  });
  afterAll(async () => {
    await t.close();
    await site.close();
  });

  async function openRun(client: Client, botId: string, url: string) {
    t.script.push({ toolCalls: [{ name: "browser_open", args: { url } }] }, { text: "Ok." });
    const run = await client.waitForRun((await client.send(botId, "Öppna")).runId!, undefined, 20000);
    const calls = await t.hub.ctx.db.select().from(toolCalls).where(eq(toolCalls.runId, run.id));
    return calls.find((c) => c.tool === "browser_open")!;
  }

  it("refuses private and internal addresses directly, the hub itself and file: URLs", async () => {
    const bot = await browserBot(t, martin);
    for (const url of [
      `${site.internOrigin}/direkt`,
      "http://10.0.0.1/",
      "http://169.254.169.254/latest/meta-data",
      "http://[::1]:80/",
      `${t.baseUrl}/health`,
    ]) {
      const call = await openRun(martin, bot.id, url);
      expect(call.outcome, url).toBe("refused");
      expect(call.errorCode, url).toBe("browser_blocked_address");
    }
    const file = await openRun(martin, bot.id, "file:///etc/passwd");
    expect(file.outcome).toBe("refused");
    expect(file.error).toContain("bara http- och https-adresser");
    // Even if the hub's own origin were let through the test mode, the hub is never reachable.
    t.hub.ctx.config.browser.testAllowOrigins.push(t.baseUrl);
    try {
      const hub = await openRun(martin, bot.id, `${t.baseUrl}/health`);
      expect(hub.outcome).toBe("refused");
      expect(hub.error).toContain("aldrig nå hubben");
    } finally {
      t.hub.ctx.config.browser.testAllowOrigins.pop();
    }
    expect(site.internHits).toEqual([]);
  });

  it("checks every request: a redirect to an internal address and internal subresources are refused", async () => {
    const bot = await browserBot(t, martin);
    const redirect = await openRun(martin, bot.id, `${site.origin}/redirect-private`);
    expect(redirect.outcome).toBe("refused");
    expect(redirect.error).toContain("internt eller privat nät");
    // The page itself loads; its image and fetches to internal addresses never leave.
    t.script.push(
      { toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/subresource` } }] },
      { toolCalls: [{ name: "browser_read", args: {} }] },
      { text: "Ok." },
    );
    await martin.waitForRun((await martin.send(bot.id, "Öppna")).runId!, undefined, 20000);
    expect(lastTool(t.script.requests.at(-1)!)).toContain("Bilder och anrop.");
    await new Promise((r) => setTimeout(r, 300));
    expect(site.internHits).toEqual([]);
  });

  it("an admin can block a domain for every bot (every request)", async () => {
    const admin = await t.login("Martin");
    const bot = await browserBot(t, martin);
    const res = await admin.post("/admin/browser/blocked-domains", { domain: "localhost" });
    expect(res.status).toBe(201);
    const fredrik = await t.login("Fredrik");
    expect((await fredrik.post("/admin/browser/blocked-domains", { domain: "x.se" })).status).toBe(403);
    try {
      const call = await openRun(martin, bot.id, `${site.altOrigin}/`);
      expect(call.outcome).toBe("refused");
      expect(call.error).toContain("spärrad av en admin");
      expect((await openRun(martin, bot.id, `${site.origin}/`)).outcome).toBe("ok");
    } finally {
      expect((await admin.del(`/admin/browser/blocked-domains/${res.body.domain.id}`)).status).toBe(204);
    }
    expect((await openRun(martin, bot.id, `${site.altOrigin}/`)).outcome).toBe("ok");
  });

  it("keeps cookies in the person's profile between runs; another person's profile is separate", async () => {
    const bot = await browserBot(t, martin);
    await openRun(martin, bot.id, `${site.origin}/set-cookie`);
    t.script.push(
      { toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/cookie` } }] },
      { toolCalls: [{ name: "browser_read", args: {} }] },
      { text: "Ok." },
    );
    await martin.waitForRun((await martin.send(bot.id, "Kakor")).runId!, undefined, 20000);
    expect(lastTool(t.script.requests.at(-1)!)).toContain("besok=1");
    // Another bot of the same person shares the profile.
    const other = await browserBot(t, martin);
    t.script.push(
      { toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/cookie` } }] },
      { toolCalls: [{ name: "browser_read", args: {} }] },
      { text: "Ok." },
    );
    await martin.waitForRun((await martin.send(other.id, "Kakor")).runId!, undefined, 20000);
    expect(lastTool(t.script.requests.at(-1)!)).toContain("besok=1");
    // Fredrik's bot: his own profile, no cookie.
    const fredrik = await t.login("Fredrik");
    const fbot = await browserBot(t, fredrik);
    t.script.push(
      { toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/cookie` } }] },
      { toolCalls: [{ name: "browser_read", args: {} }] },
      { text: "Ok." },
    );
    await fredrik.waitForRun((await fredrik.send(fbot.id, "Kakor")).runId!, undefined, 20000);
    const read = lastTool(t.script.requests.at(-1)!);
    expect(read).toContain("Kakor: []");
  });

  it("one task at a time per profile: the next waits in line with a clear status, then runs", async () => {
    const a = await browserBot(t, martin, { name: "Kö A" });
    const b = await browserBot(t, martin, { name: "Kö B" });
    // A holds the profile while parked on a click card.
    t.script.push(
      { toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/` } }] },
      { toolCalls: [{ name: "browser_read", args: {} }] },
      (m) => ({ toolCalls: [{ name: "browser_click", args: { ref: refOf(m, "button", "Säg hej") } }] }),
    );
    const runA = (await martin.send(a.id, "Klicka")).runId!;
    await martin.waitForRun(runA, ["waiting_approval"], 20000);
    t.script.push({ toolCalls: [{ name: "browser_read", args: {} }] }, { text: "B klar." });
    const runB = (await martin.send(b.id, "Läs")).runId!;
    const status = await waitUntil(
      async () => {
        const s = (await martin.get("/browser")).body.browser;
        return s.queue.length === 1 ? s : null;
      },
      10000,
      "queue",
    );
    expect(status.state).toBe("busy");
    expect(status.holder).toMatchObject({ botId: a.id, botName: "Kö A", runId: runA });
    expect(status.queue[0]).toMatchObject({ botId: b.id, botName: "Kö B", runId: runB });
    const waiting = await waitUntil(
      async () => {
        const r = (await martin.get(`/runs/${runB}`)).body.run;
        return r.statusLine?.startsWith("Väntar på webbläsaren") ? r : null;
      },
      5000,
      "status line",
    );
    expect(waiting.statusLine).toContain("Kö A använder den");
    // A's card is denied; A finishes, B gets the profile and finishes.
    t.script.push({ text: "A klar." });
    const card = (await martin.get("/approvals?status=pending")).body.approvals.find((x: { runId: string }) => x.runId === runA);
    await martin.post(`/approvals/${card.id}/decision`, { decision: "deny" });
    expect((await martin.waitForRun(runA, undefined, 20000)).status).toBe("completed");
    expect((await martin.waitForRun(runB, undefined, 20000)).status).toBe("completed");
    await t.hub.ctx.engine.idle();
    expect((await martin.get("/browser")).body.browser.queue).toEqual([]);
  });
});

describe("browser: the demo model", () => {
  it("has commands to open, read, click, ask for login and fill from the vault", async () => {
    const site = await startFakeSite();
    const t = await startBrowserHub(site);
    try {
      const martin = await t.login("Martin");
      const bot = await browserBot(t, martin, { modelId: t.demoModelId });
      const say = async (text: string, statuses?: ("completed" | "waiting_approval" | "failed" | "stopped")[]) => {
        const runId = (await martin.send(bot.id, text)).runId!;
        const run = await martin.waitForRun(runId, statuses, 20000);
        const calls = await t.hub.ctx.db.select().from(toolCalls).where(eq(toolCalls.runId, runId));
        return { run, call: calls[0]! };
      };
      expect((await say(`öppna ${site.origin}/`)).call).toMatchObject({ tool: "browser_open", outcome: "ok" });
      expect((await say("läs sidan")).call).toMatchObject({ tool: "browser_read", outcome: "ok" });
      const click = await say("klicka på e2", ["completed", "waiting_approval"]);
      expect(click.call.tool).toBe("browser_click");
      if (click.run.status === "waiting_approval") {
        const card = (await martin.get("/approvals?status=pending")).body.approvals[0];
        await martin.post(`/approvals/${card.id}/decision`, { decision: "deny" });
        await martin.waitForRun(click.run.id, undefined, 20000);
      }
      const login = await say("logga in åt mig: testa", ["waiting_approval"]);
      expect(login.call.tool).toBe("browser_request_login");
      const pending = (await martin.get("/browser/logins?status=pending")).body.logins[0];
      await martin.post(`/browser/logins/${pending.id}/cancel`);
      await martin.waitForRun(login.run.id, undefined, 20000);
      expect((await say("fyll i inloggningen")).call).toMatchObject({ tool: "browser_fill_login", errorCode: "vault_not_allowed" });
      await t.hub.ctx.engine.idle();
    } finally {
      await t.close();
      await site.close();
    }
  });
});

describe("browser: not installed", () => {
  it("the hub starts, GET /browser says why, and the tools answer with a clear error", async () => {
    const t = await startHub({ config: {} });
    t.hub.ctx.config.browser.executablePath = "/finns/inte/chromium";
    // A fresh service reads the path lazily: rebuild it with the missing path.
    const { PlaywrightBrowserService, hubAddressOf } = await import("../src/browser/service.js");
    t.hub.ctx.browser = new PlaywrightBrowserService(t.hub.ctx, hubAddressOf(t.hub.app, t.hub.ctx.config));
    try {
      const martin = await t.login("Martin");
      const status = (await martin.get("/browser")).body.browser;
      expect(status.available).toBe(false);
      expect(status.unavailableReason).toContain("BROWSER_EXECUTABLE_PATH");
      const bot = await browserBot(t, martin);
      t.script.push({ toolCalls: [{ name: "browser_open", args: { url: "https://exempel.se" } }] }, { text: "Ok." });
      const run = await martin.waitForRun((await martin.send(bot.id, "Öppna")).runId!);
      const [call] = await t.hub.ctx.db.select().from(toolCalls).where(eq(toolCalls.runId, run.id));
      expect(call!.outcome).toBe("error");
      expect(call!.errorCode).toBe("browser_unavailable");
      expect(call!.error).toContain("Webbläsaren finns inte på hubben");
    } finally {
      await t.close();
    }
  });
});

describe("browser: Chromium's sandbox (BROWSER_SANDBOX)", () => {
  it("auto is on unless the hub runs as root; on and off are as given; it reaches the launch", async () => {
    const { resolveSandbox, configFromEnv } = await import("../src/config.js");
    expect(resolveSandbox("auto", 1000)).toBe(true);
    expect(resolveSandbox("auto", 0)).toBe(false);
    expect(resolveSandbox("on", 0)).toBe(true);
    expect(resolveSandbox("off", 1000)).toBe(false);
    const base = { DATABASE_URL: "postgres://x/y", SECRETS_KEY: Buffer.alloc(32).toString("base64"), AUTH_MODE: "dev" };
    expect(configFromEnv({ ...base, BROWSER_SANDBOX: "on" }).browser.sandbox).toBe(true);
    expect(configFromEnv({ ...base, BROWSER_SANDBOX: "off" }).browser.sandbox).toBe(false);
    expect(() => configFromEnv({ ...base, BROWSER_SANDBOX: "kanske" })).toThrow();
    const source = await import("node:fs").then((fs) => fs.readFileSync(new URL("../src/browser/service.ts", import.meta.url), "utf8"));
    expect(source).toContain("chromiumSandbox: this.app.config.browser.sandbox");
  });
});
