import { eq, sql } from "drizzle-orm";
import { chromium } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { browserScreenshots, browserSiteRules, models, toolCalls, vaultUsage } from "../src/db/schema.js";
import { browserBot, lastTool, startBrowserHub } from "./support/browser.js";
import { type FakeSite, startFakeSite } from "./support/fake-site.js";
import type { Client, TestHub } from "./support/harness.js";

async function storedText(t: TestHub): Promise<string> {
  const parts: unknown[] = [];
  for (const table of ["events", "tool_calls", "messages", "runs", "approvals", "notifications", "browser_logins", "vault_usage", "vault_access"]) {
    const rows = await t.hub.ctx.db.execute(sql.raw(`select row_to_json(x)::text as j from ${table} x`));
    parts.push(rows.rows.map((r) => (r as { j: string }).j));
  }
  return JSON.stringify(parts);
}

/** The centre pixel of a JPEG, decoded by Chromium itself. */
async function centrePixel(jpeg: Buffer, executablePath: string | null): Promise<[number, number, number]> {
  const browser = await chromium.launch({ executablePath: executablePath ?? chromium.executablePath(), headless: true });
  try {
    const page = await browser.newPage();
    return await page.evaluate(
      async (src: string) => {
        const g = globalThis as any;
        const img = new g.Image();
        img.src = src;
        await img.decode();
        const canvas = g.document.createElement("canvas");
        canvas.width = img.width;
        canvas.height = img.height;
        const c = canvas.getContext("2d");
        c.drawImage(img, 0, 0);
        const d = c.getImageData(Math.floor(img.width / 2), Math.floor(img.height / 2), 1, 1).data;
        return [d[0]!, d[1]!, d[2]!] as [number, number, number];
      },
      `data:image/jpeg;base64,${jpeg.toString("base64")}`,
    );
  } finally {
    await browser.close();
  }
}

/** A-01–A-05: the vault. */
describe("browser: the vault", () => {
  let site: FakeSite;
  let t: TestHub;
  let martin: Client;
  let loginId: string;
  const host = () => new URL(site.origin).host;

  beforeAll(async () => {
    site = await startFakeSite();
    t = await startBrowserHub(site);
    martin = await t.login("Martin");
    const res = await martin.post("/vault/logins", { title: "Testsajten", site: host(), username: "martin", password: site.password });
    expect(res.status).toBe(201);
    loginId = res.body.login.id;
  });
  afterAll(async () => {
    await t.close();
    await site.close();
  });

  function fillScript(args: Record<string, unknown> = {}) {
    t.script.push(
      { toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/login` } }] },
      { toolCalls: [{ name: "browser_fill_login", args } as { name: string; args: Record<string, unknown> }] },
    );
  }

  it("lists logins without passwords; only the owner sees and grants them, only to own bots", async () => {
    const list = await martin.get("/vault");
    expect(list.body.provider).toMatchObject({ id: "dev", development: true });
    expect(list.body.logins).toEqual([expect.objectContaining({ id: loginId, title: "Testsajten", site: host(), username: "martin", access: [] })]);
    expect(JSON.stringify(list.body)).not.toContain(site.password);
    const fredrik = await t.login("Fredrik");
    expect((await fredrik.get(`/vault/logins/${loginId}`)).status).toBe(404);
    expect((await fredrik.get("/vault")).body.logins).toEqual([]);
    const fbot = await fredrik.createBot(t);
    expect((await martin.put(`/vault/logins/${loginId}/access`, { access: [{ botId: fbot.id, requireApproval: false }] })).status).toBe(400);
    // A-05: only username and password; anything else is not part of the contract.
    const card = await martin.post("/vault/logins", { title: "Kort", site: "bank.se", username: "x", password: "y", cardNumber: "4111111111111111" });
    expect(card.status).toBe(201);
    expect(JSON.stringify(card.body)).not.toContain("4111");
    expect((await martin.del(`/vault/logins/${card.body.login.id}`)).status).toBe(204);
  });

  it("sends created, changed, access and deleted events to the owner's sessions only, never the password", async () => {
    const events = await martin.ws();
    const fredrik = await t.login("Fredrik");
    const theirs = await fredrik.ws();
    const bot = await browserBot(t, martin);
    const created = await martin.post("/vault/logins", {
      title: "Händelser",
      site: "handelser.example",
      username: "m",
      password: "Hemligt-Valv-91",
      access: [{ botId: bot.id, requireApproval: false }],
    });
    const id = created.body.login.id;
    const c = await events.waitFor((e: any) => e.type === "vault_login.updated" && e.login.id === id);
    expect(c).toMatchObject({ change: "created", login: { title: "Händelser", access: [{ botId: bot.id, requireApproval: false }] } });
    await martin.patch(`/vault/logins/${id}`, { password: "Nytt-Valv-92", title: "Händelser 2" });
    await events.waitFor((e: any) => e.type === "vault_login.updated" && e.change === "updated" && e.login.title === "Händelser 2");
    await martin.put(`/vault/logins/${id}/access`, { access: [] });
    await events.waitFor(
      (e: any) => e.type === "vault_login.updated" && e.change === "access_changed" && e.login.id === id && e.login.access.length === 0,
    );
    await martin.del(`/vault/logins/${id}`);
    await events.waitFor((e: any) => e.type === "vault_login.deleted" && e.loginId === id);
    // One event per change: creating with access is one "created".
    expect(events.events.filter((e: any) => e.type === "vault_login.updated" && e.login.id === id).map((e: any) => e.change)).toEqual([
      "created",
      "updated",
      "access_changed",
    ]);
    const all = JSON.stringify(events.events);
    expect(all).not.toContain("Hemligt-Valv-91");
    expect(all).not.toContain("Nytt-Valv-92");
    await new Promise((r) => setTimeout(r, 200));
    expect(theirs.events.some((e: any) => String(e.type).startsWith("vault_login."))).toBe(false);
    events.close();
    theirs.close();
  });

  it("only bots the owner allowed may fill; the attempt is refused", async () => {
    const bot = await browserBot(t, martin);
    fillScript();
    t.script.push({ text: "Nej." });
    const run = await martin.waitForRun((await martin.send(bot.id, "Logga in")).runId!, undefined, 20000);
    const call = (await t.hub.ctx.db.select().from(toolCalls).where(eq(toolCalls.runId, run.id))).find((c) => c.tool === "browser_fill_login")!;
    expect(call.outcome).toBe("refused");
    expect(call.errorCode).toBe("vault_not_allowed");
    // Naming the login explicitly: refused and logged (A-04).
    fillScript({ login: loginId });
    t.script.push({ text: "Nej." });
    const run2 = await martin.waitForRun((await martin.send(bot.id, "Logga in")).runId!, undefined, 20000);
    expect(
      (await t.hub.ctx.db.select().from(toolCalls).where(eq(toolCalls.runId, run2.id))).find((c) => c.tool === "browser_fill_login")!.errorCode,
    ).toBe("vault_not_allowed");
  });

  it("approval per use: the card shows the login, never the password; allowed, the hub fills the fields; masked and scrubbed after", async () => {
    const events = await martin.ws();
    const bot = await browserBot(t, martin);
    expect((await martin.put(`/vault/logins/${loginId}/access`, { access: [{ botId: bot.id, requireApproval: true }] })).status).toBe(200);
    // Enter needs no card on this site: a site rule (a blanket allow for browser_key is not possible).
    await t.hub.ctx.db.insert(browserSiteRules).values({ botId: bot.id, domain: host(), createdBy: martin.user.id });
    fillScript();
    t.script.push(
      { toolCalls: [{ name: "browser_read", args: {} }] },
      { toolCalls: [{ name: "browser_screenshot", args: {} }] },
      { toolCalls: [{ name: "browser_key", args: { key: "Enter" } }] },
      { toolCalls: [{ name: "browser_read", args: {} }] },
      { text: "Inloggad." },
    );
    const runId = (await martin.send(bot.id, "Logga in")).runId!;
    await martin.waitForRun(runId, ["waiting_approval"], 20000);
    const card = (await martin.get("/approvals?status=pending")).body.approvals.find((a: { runId: string }) => a.runId === runId);
    expect(card.reason).toBe("confirm");
    expect(card.browser).toMatchObject({ action: "fill_login", domain: host(), login: { id: loginId, title: "Testsajten", username: "martin" } });
    expect(JSON.stringify(card)).not.toContain(site.password);
    await martin.post(`/approvals/${card.id}/decision`, { decision: "allow_once" });
    expect((await martin.waitForRun(runId, undefined, 20000)).status).toBe("completed");

    const reqs = t.script.requests.slice(-5);
    const afterFill = reqs[0]!;
    expect(lastTool(afterFill)).toContain('Fyllde i användarnamn och lösenord för "Testsajten"');
    const read = lastTool(reqs[1]!);
    expect(read).toMatch(/textbox "Lösenord"[^\n]*: \[ifyllt – värdet visas inte\]/);
    expect(read).toMatch(/textbox "Användarnamn"[^\n]*: \[ifyllt – värdet visas inte\]/);
    // After submitting, the page echoes the password: the exact string is scrubbed.
    const konto = lastTool(reqs[4]!);
    expect(konto).toContain("Inloggad som martin");
    expect(konto).toContain("Ditt lösenord är [dolt]");

    const [use] = await t.hub.ctx.db.select().from(vaultUsage).where(eq(vaultUsage.runId, runId));
    expect(use).toMatchObject({ loginId, botId: bot.id, domain: host(), outcome: "filled" });
    const usage = (await martin.get(`/vault/usage?loginId=${loginId}`)).body.usage;
    expect(usage[0]).toMatchObject({ loginTitle: "Testsajten", outcome: "filled", botId: bot.id });
    // Realtime: the access change and the use reached the owner's sessions (the same row as /vault/usage).
    const access: any = await events.waitFor((e: any) => e.type === "vault_login.updated" && e.change === "access_changed" && e.login.id === loginId);
    expect(access.login.access).toEqual([{ botId: bot.id, requireApproval: true }]);
    const used: any = await events.waitFor((e: any) => e.type === "vault_login.used" && e.usage.runId === runId);
    expect(used.usage).toEqual(usage[0]);

    // The password string is in no tool result, event, log entry or stored tool call.
    await t.hub.ctx.engine.idle();
    expect(JSON.stringify(t.script.requests)).not.toContain(site.password);
    expect(await storedText(t)).not.toContain(site.password);
    expect(JSON.stringify(events.events)).not.toContain(site.password);
    events.close();
  });

  it("without approval per use it fills directly; a denied card is logged; the wrong site is refused", async () => {
    const bot = await browserBot(t, martin);
    await martin.put(`/vault/logins/${loginId}/access`, { access: [{ botId: bot.id, requireApproval: false }] });
    fillScript();
    t.script.push({ text: "Ok." });
    const run = await martin.waitForRun((await martin.send(bot.id, "Logga in")).runId!, undefined, 20000);
    expect(run.status).toBe("completed");
    expect(lastTool(t.script.requests.at(-1)!)).toContain("Fyllde i användarnamn och lösenord");

    await martin.put(`/vault/logins/${loginId}/access`, { access: [{ botId: bot.id, requireApproval: true }] });
    fillScript();
    t.script.push({ text: "Ok." });
    const runId = (await martin.send(bot.id, "Logga in")).runId!;
    await martin.waitForRun(runId, ["waiting_approval"], 20000);
    const card = (await martin.get("/approvals?status=pending")).body.approvals.find((a: { runId: string }) => a.runId === runId);
    await martin.post(`/approvals/${card.id}/decision`, { decision: "deny" });
    await martin.waitForRun(runId, undefined, 20000);
    expect((await t.hub.ctx.db.select().from(vaultUsage).where(eq(vaultUsage.runId, runId)))[0]).toMatchObject({ outcome: "denied" });

    // A login for another site, allowed for the bot: refused on this page.
    const other = await martin.post("/vault/logins", {
      title: "Annan sajt",
      site: "annan.example.se",
      username: "m",
      password: "Annat-Losen-1",
      access: [{ botId: bot.id, requireApproval: false }],
    });
    fillScript({ login: other.body.login.id });
    t.script.push({ text: "Ok." });
    const wrong = await martin.waitForRun((await martin.send(bot.id, "Logga in")).runId!, undefined, 20000);
    const call = (await t.hub.ctx.db.select().from(toolCalls).where(eq(toolCalls.runId, wrong.id))).find((c) => c.tool === "browser_fill_login")!;
    expect(call.outcome).toBe("refused");
    expect(call.error).toContain("hör till annan.example.se");
    expect((await t.hub.ctx.db.select().from(vaultUsage).where(eq(vaultUsage.runId, wrong.id)))[0]).toMatchObject({
      outcome: "refused",
      domain: host(),
    });
    await t.hub.ctx.engine.idle();
  });

  it("fills only over https: an http page outside the tests' own origins is refused and logged", async () => {
    const bot = await browserBot(t, martin);
    const alt = new URL(site.altOrigin);
    const login = await martin.post("/vault/logins", {
      title: "Alt-sajten",
      site: alt.host,
      username: "martin",
      password: "Alt-Losen-9",
      access: [{ botId: bot.id, requireApproval: false }],
    });
    const allowed = t.hub.ctx.config.browser.testAllowOrigins;
    t.script.push(
      { toolCalls: [{ name: "browser_open", args: { url: `${site.altOrigin}/login` } }] },
      () => {
        // The page is loaded; from now on its origin is an ordinary http origin (no test exception).
        allowed.splice(allowed.indexOf(site.altOrigin), 1);
        return { toolCalls: [{ name: "browser_fill_login", args: { login: login.body.login.id } }] };
      },
      { text: "Ok." },
    );
    try {
      const run = await martin.waitForRun((await martin.send(bot.id, "Logga in")).runId!, undefined, 20000);
      const call = (await t.hub.ctx.db.select().from(toolCalls).where(eq(toolCalls.runId, run.id))).find((c) => c.tool === "browser_fill_login")!;
      expect(call).toMatchObject({ outcome: "refused", errorCode: "vault_insecure_page" });
      expect(call.error).toContain("https");
      expect(lastTool(t.script.requests.at(-1)!)).toContain("bara i på sidor med krypterad anslutning (https)");
      expect((await t.hub.ctx.db.select().from(vaultUsage).where(eq(vaultUsage.runId, run.id)))[0]).toMatchObject({ outcome: "refused" });
    } finally {
      if (!allowed.includes(site.altOrigin)) allowed.push(site.altOrigin);
    }
  });

  it("screenshots for the model mask fields, and reach a model that takes images", async () => {
    const bot = await browserBot(t, martin);
    await t.hub.ctx.db.update(models).set({ supportsImages: true }).where(eq(models.id, t.scriptedModelId));
    try {
      t.script.push(
        { toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/mask` } }] },
        { toolCalls: [{ name: "browser_screenshot", args: {} }] },
        { text: "Ok." },
      );
      const run = await martin.waitForRun((await martin.send(bot.id, "Skärmbild")).runId!, undefined, 20000);
      const [shot] = await t.hub.ctx.db.select().from(browserScreenshots).where(eq(browserScreenshots.runId, run.id));
      expect(shot!.purpose).toBe("model");
      // The field fills the page in bright red; masked, the centre is the mask colour (slate).
      const [r, g, b] = await centrePixel(shot!.data, t.hub.ctx.config.browser.executablePath);
      expect(r).toBeLessThan(120);
      expect(Math.abs(r - 0x33) + Math.abs(g - 0x41) + Math.abs(b - 0x55)).toBeLessThan(60);
      const tool = t.script.requests.at(-1)!.find((m) => m.role === "tool" && m.content.includes("Skärmbild av"));
      expect(tool && tool.role === "tool" && tool.images?.[0]?.mediaType).toBe("image/jpeg");
    } finally {
      await t.hub.ctx.db.update(models).set({ supportsImages: false }).where(eq(models.id, t.scriptedModelId));
    }
  });
});
