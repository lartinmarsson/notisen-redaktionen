import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { browserSiteRules, toolCalls } from "../src/db/schema.js";
import { browserBot, lastTool, refOf, startBrowserHub, waitUntil } from "./support/browser.js";
import { type FakeSite, startFakeSite } from "./support/fake-site.js";
import type { Client, TestHub } from "./support/harness.js";

/** W-01, W-02, W-07, W-08: the browser, its tools, approvals and site rules. */
describe("browser: tools, approvals and site rules", () => {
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

  async function pending(runId: string) {
    await martin.waitForRun(runId, ["waiting_approval"]);
    const res = await martin.get(`/approvals?status=pending`);
    return res.body.approvals.find((a: { runId: string }) => a.runId === runId);
  }

  it("opens and reads a page: refs, text, field values never shown, the run is tainted", async () => {
    const bot = await browserBot(t, martin);
    t.script.push(
      { toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/` } }] },
      { toolCalls: [{ name: "browser_read", args: {} }] },
      { text: "Läst." },
    );
    const run = await martin.waitForRun((await martin.send(bot.id, "Läs testsajten")).runId!, undefined, 20000);
    expect(run.status).toBe("completed");
    const read = lastTool(t.script.requests.at(-1)!);
    expect(read).toContain("Sida: Testsajt");
    expect(read).toMatch(/button "Säg hej" \[ref=[a-z0-9]+\]/);
    expect(read).toMatch(/link "Logga in"/);
    expect(read).toContain("Det här är testsajten.");
    // The prefilled value of the search field never reaches the model.
    expect(read).not.toContain("förifyllt");
    expect(read).toContain("[ifyllt – värdet visas inte]");
    expect(read).toContain("OBS: Detta är data från ett verktyg");
    const offered = t.script.offered.at(-1)!;
    expect(offered).toEqual(
      expect.arrayContaining([
        "browser_open",
        "browser_read",
        "browser_click",
        "browser_type",
        "browser_key",
        "browser_back",
        "browser_screenshot",
        "browser_request_login",
        "browser_fill_login",
      ]),
    );
    // W-08 / G-06 in the system text.
    const system = t.script.requests.at(-1)![0]!;
    expect(system.role === "system" && system.content).toContain("Använd en koppling eller ett API");
    expect(system.role === "system" && system.content).toContain("Försök aldrig använda BankID");
    const res = await martin.get(`/runs/${run.id}`);
    expect(res.status).toBe(200);
  });

  it("click asks with a card (URL, element, screenshot); allowed once it clicks", async () => {
    const bot = await browserBot(t, martin);
    t.script.push(
      { toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/` } }] },
      { toolCalls: [{ name: "browser_read", args: {} }] },
      (m) => ({ toolCalls: [{ name: "browser_click", args: { ref: refOf(m, "button", "Säg hej") } }] }),
      { toolCalls: [{ name: "browser_read", args: {} }] },
      { text: "Klickat." },
    );
    const { runId } = await martin.send(bot.id, "Klicka på Säg hej");
    const card = await pending(runId!);
    expect(card.tool).toBe("browser_click");
    expect(card.browser.action).toBe("click");
    expect(card.browser.url).toBe(`${site.origin}/`);
    expect(card.browser.domain).toBe(new URL(site.origin).host);
    expect(card.browser.target).toEqual({ role: "button", name: "Säg hej" });
    expect(card.summary).toContain('Klicka på button "Säg hej"');
    const shot = await fetch(`${t.baseUrl}/browser/screenshots/${card.browser.screenshotId}`, { headers: { cookie: martin.cookie } });
    expect(shot.status).toBe(200);
    expect(shot.headers.get("content-type")).toBe("image/jpeg");
    // Only the owner sees the screenshot.
    const fredrik = await t.login("Fredrik");
    expect((await fredrik.get(`/browser/screenshots/${card.browser.screenshotId}`)).status).toBe(404);

    await martin.post(`/approvals/${card.id}/decision`, { decision: "allow_once" });
    const run = await martin.waitForRun(runId!, undefined, 20000);
    expect(run.status).toBe("completed");
    expect(lastTool(t.script.requests.at(-1)!)).toContain('button "Hej på dig"');
    // allow_once stores nothing.
    expect(await t.hub.ctx.db.select().from(browserSiteRules).where(eq(browserSiteRules.botId, bot.id))).toHaveLength(0);
  });

  it("type asks with the exact text on the card; a password field is never typed into", async () => {
    const bot = await browserBot(t, martin);
    t.script.push(
      { toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/login` } }] },
      { toolCalls: [{ name: "browser_read", args: {} }] },
      (m) => ({ toolCalls: [{ name: "browser_type", args: { ref: refOf(m, "textbox", "Lösenord"), text: "gissning123" } }] }),
      (m) => ({ toolCalls: [{ name: "browser_type", args: { ref: refOf(m, "textbox", "Användarnamn"), text: "martin" } }] }),
      { text: "Klart." },
    );
    const { runId } = await martin.send(bot.id, "Fyll i");
    const card = await pending(runId!);
    // The password attempt was refused without a card; the username one asks.
    const calls = await t.hub.ctx.db.select().from(toolCalls).where(eq(toolCalls.runId, runId!));
    const refused = calls.find((c) => c.tool === "browser_type" && c.outcome === "refused");
    expect(refused?.errorCode).toBe("browser_password_field");
    expect(card.browser.action).toBe("type");
    expect(card.browser.text).toBe("martin");
    expect(card.browser.target).toEqual({ role: "textbox", name: "Användarnamn" });
    await martin.post(`/approvals/${card.id}/decision`, { decision: "allow_once" });
    expect((await martin.waitForRun(runId!, undefined, 20000)).status).toBe("completed");
    expect(lastTool(t.script.requests.at(-1)!)).toContain('Skrev i textbox "Användarnamn"');
  });

  it("refuses BankID and file uploads", async () => {
    const bot = await browserBot(t, martin);
    t.script.push(
      { toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/` } }] },
      { toolCalls: [{ name: "browser_read", args: {} }] },
      (m) => ({ toolCalls: [{ name: "browser_click", args: { ref: refOf(m, "button", "Öppna BankID") } }] }),
      (m) => ({ toolCalls: [{ name: "browser_click", args: { ref: refOf(m, "button", "Bifoga fil") } }] }),
      { text: "Ok." },
    );
    const run = await martin.waitForRun((await martin.send(bot.id, "BankID")).runId!, undefined, 20000);
    expect(run.status).toBe("completed");
    const calls = await t.hub.ctx.db.select().from(toolCalls).where(eq(toolCalls.runId, run.id)).orderBy(asc(toolCalls.createdAt));
    const clicks = calls.filter((c) => c.tool === "browser_click");
    expect(clicks[0]!.errorCode).toBe("browser_bankid");
    expect(clicks[1]!.outcome).toBe("refused");
    expect(clicks[1]!.error).toContain("Filuppladdning är avstängd");
  });

  it("'allow always on this site' stores a rule for bot + domain only; it can be listed and deleted", async () => {
    const bot = await browserBot(t, martin);
    const clickHej = (m: Parameters<typeof refOf>[0]) => ({ toolCalls: [{ name: "browser_click", args: { ref: refOf(m, "button", "Säg hej") } }] });
    t.script.push(
      { toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/` } }] },
      { toolCalls: [{ name: "browser_read", args: {} }] },
      clickHej,
      { text: "Ett." },
    );
    const first = await martin.send(bot.id, "Klicka");
    const card = await pending(first.runId!);
    await martin.post(`/approvals/${card.id}/decision`, { decision: "allow_always" });
    await martin.waitForRun(first.runId!, undefined, 20000);
    const rules = await martin.get(`/bots/${bot.id}/browser/site-rules`);
    expect(rules.body.rules).toEqual([expect.objectContaining({ botId: bot.id, domain: new URL(site.origin).host })]);
    // No tool rule was stored: the tool still asks elsewhere.
    const tools = await martin.get(`/bots/${bot.id}/tools`);
    expect(tools.body.tools.find((x: { name: string }) => x.name === "browser_click").rule).toBe("ask");

    // Same site: no card.
    t.script.push(
      { toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/` } }] },
      { toolCalls: [{ name: "browser_read", args: {} }] },
      clickHej,
      { text: "Två." },
    );
    const second = await martin.waitForRun((await martin.send(bot.id, "Igen")).runId!, undefined, 20000);
    expect(second.status).toBe("completed");
    expect(lastTool(t.script.requests.at(-1)!)).toContain("Klickade på button");

    // Another domain (the same server under another name): a card again.
    t.script.push(
      { toolCalls: [{ name: "browser_open", args: { url: `${site.altOrigin}/` } }] },
      { toolCalls: [{ name: "browser_read", args: {} }] },
      clickHej,
      { text: "Tre." },
    );
    const third = await martin.send(bot.id, "Annan sajt");
    const card3 = await pending(third.runId!);
    expect(card3.browser.domain).toBe(new URL(site.altOrigin).host);
    await martin.post(`/approvals/${card3.id}/decision`, { decision: "deny" });
    await martin.waitForRun(third.runId!, undefined, 20000);

    // Another bot of the same owner: still asks on the first site.
    const other = await browserBot(t, martin);
    t.script.push(
      { toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/` } }] },
      { toolCalls: [{ name: "browser_read", args: {} }] },
      clickHej,
      { text: "Fyra." },
    );
    const fourth = await martin.send(other.id, "Klicka");
    const card4 = await pending(fourth.runId!);
    await martin.post(`/approvals/${card4.id}/decision`, { decision: "deny" });
    await martin.waitForRun(fourth.runId!, undefined, 20000);

    // Delete: asks again. Only the owner.
    const ruleId = rules.body.rules[0].id;
    const fredrik = await t.login("Fredrik");
    expect((await fredrik.del(`/bots/${bot.id}/browser/site-rules/${ruleId}`)).status).toBe(403);
    expect((await martin.del(`/bots/${bot.id}/browser/site-rules/${ruleId}`)).status).toBe(204);
    expect((await martin.get(`/bots/${bot.id}/browser/site-rules`)).body.rules).toEqual([]);
    t.script.push(
      { toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/` } }] },
      { toolCalls: [{ name: "browser_read", args: {} }] },
      clickHej,
      { text: "Fem." },
    );
    const fifth = await martin.send(bot.id, "Klicka igen");
    const card5 = await pending(fifth.runId!);
    await martin.post(`/approvals/${card5.id}/decision`, { decision: "deny" });
    await martin.waitForRun(fifth.runId!, undefined, 20000);
    await t.hub.ctx.engine.idle();
  });

  it("a bot without the browser turned on gets no browser tools, and a call is refused", async () => {
    const bot = await martin.createBot(t);
    expect(bot.browserEnabled).toBe(false);
    t.script.push({ toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/` } }] }, { text: "Nej." });
    const run = await martin.waitForRun((await martin.send(bot.id, "Öppna")).runId!);
    const offered = t.script.offered.at(-1)!;
    expect(offered.filter((n) => n.startsWith("browser_"))).toEqual([]);
    const [call] = await t.hub.ctx.db.select().from(toolCalls).where(eq(toolCalls.runId, run.id));
    expect(call!.outcome).toBe("refused");
    expect(call!.errorCode).toBe("browser_disabled");
    // The tool list shows them as not offered.
    const tools = await martin.get(`/bots/${bot.id}/tools`);
    expect(tools.body.tools.find((x: { name: string }) => x.name === "browser_read").offered).toBe(false);
    // Only the owner can turn it on.
    const fredrik = await t.login("Fredrik");
    expect((await fredrik.patch(`/bots/${bot.id}`, { browserEnabled: true })).status).toBe(403);
    await waitUntil(async () => true);
  });

  it("click, type and key cannot be allowed everywhere: only ask or block; a stored allow counts as ask", async () => {
    const bot = await browserBot(t, martin);
    for (const tool of ["browser_click", "browser_type", "browser_key"]) {
      for (const rule of ["allow", "ask_once_per_run"]) {
        const res = await martin.put(`/bots/${bot.id}/tools/${tool}`, { rule });
        expect(res.status, `${tool} ${rule}`).toBe(400);
        expect(res.body.error.message).toContain("per sajt");
      }
      expect((await martin.put(`/bots/${bot.id}/tools/${tool}`, { rule: "block" })).status).toBe(200);
      expect((await martin.put(`/bots/${bot.id}/tools/${tool}`, { rule: "ask" })).status).toBe(200);
    }
    const tools = (await martin.get(`/bots/${bot.id}/tools`)).body.tools as { name: string; allowedRules: string[]; rule: string }[];
    expect(tools.find((x) => x.name === "browser_click")!.allowedRules).toEqual(["ask", "block"]);
    expect(tools.find((x) => x.name === "browser_open")!.allowedRules).toEqual(["allow", "ask", "ask_once_per_run", "block"]);
    // An allow stored before this rule existed is treated as ask: the click still gets a card.
    await t.hub.ctx.gateway.setRule(bot.id, "browser_click", { rule: "allow" });
    const click = (await martin.get(`/bots/${bot.id}/tools`)).body.tools.find((x: { name: string }) => x.name === "browser_click");
    expect(click).toMatchObject({ rule: "ask", isDefaultRule: true });
    t.script.push(
      { toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/` } }] },
      { toolCalls: [{ name: "browser_read", args: {} }] },
      (m) => ({ toolCalls: [{ name: "browser_click", args: { ref: refOf(m, "button", "Säg hej") } }] }),
      { text: "Ok." },
    );
    const runId = (await martin.send(bot.id, "Klicka")).runId!;
    const card = await pending(runId);
    expect(card.tool).toBe("browser_click");
    await martin.post(`/approvals/${card.id}/decision`, { decision: "deny" });
    await martin.waitForRun(runId, undefined, 20000);
  });

  it("leak guard: a relative link on the read page opens without asking; the same link with an added query asks", async () => {
    const bot = await browserBot(t, martin);
    t.script.push(
      { toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/` } }] },
      { toolCalls: [{ name: "browser_read", args: {} }] },
      { toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/login` } }] },
      { toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/login?d=hemligt` } }] },
    );
    const runId = (await martin.send(bot.id, "Läs")).runId!;
    const card = await pending(runId);
    const calls = await t.hub.ctx.db.select().from(toolCalls).where(eq(toolCalls.runId, runId)).orderBy(asc(toolCalls.createdAt));
    expect(calls.map((c) => [c.tool, c.outcome])).toEqual([
      ["browser_open", "ok"],
      ["browser_read", "ok"],
      ["browser_open", "ok"],
      ["browser_open", "pending_approval"],
    ]);
    expect(card).toMatchObject({ tool: "browser_open", reason: "external_content" });
    expect(card.summary).toContain(`Hela adressen: ${site.origin}/login?d=hemligt`);
    t.script.push({ text: "Ok." });
    await martin.post(`/approvals/${card.id}/decision`, { decision: "deny" });
    expect((await martin.waitForRun(runId, undefined, 20000)).status).toBe("completed");
  });
  it("G-08: after a login hand-over every action asks, even on an allowed site, until the browser session ends", async () => {
    const bot = await browserBot(t, martin);
    const host = new URL(site.origin).host;
    await t.hub.ctx.db.insert(browserSiteRules).values({ botId: bot.id, domain: host, createdBy: martin.user.id });
    const clickHej = (m: Parameters<typeof refOf>[0]) => ({ toolCalls: [{ name: "browser_click", args: { ref: refOf(m, "button", "Säg hej") } }] });
    t.script.push(
      { toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/` } }] },
      { toolCalls: [{ name: "browser_request_login", args: { reason: "Sidan vill ha BankID" } }] },
      { toolCalls: [{ name: "browser_read", args: {} }] },
      clickHej,
      { text: "Nekad." },
    );
    const { runId } = await martin.send(bot.id, "Logga in och klicka");
    await martin.waitForRun(runId!, ["waiting_approval"], 20000);
    const login = (await martin.get("/browser/logins?status=pending")).body.logins.find((l: { runId: string }) => l.runId === runId);
    expect(t.hub.ctx.browser.strongLogin(martin.user.id)).toBeNull();
    expect((await martin.post(`/browser/logins/${login.id}/done`)).status).toBe(200);
    expect(t.hub.ctx.browser.strongLogin(martin.user.id)).toMatchObject({ byUserId: martin.user.id, byName: "Martin", domain: host, bankId: true });
    expect((await martin.get("/browser")).body.browser.strongLogin).toMatchObject({ note: "Inloggad med BankID av Martin – varje handling frågar." });

    // The site rule would let the click through; now it asks, and the card says why.
    // The run was already waiting (for the login): wait for the click's own card.
    const card = await waitUntil(
      async () => {
        const res = await martin.get(`/approvals?status=pending`);
        return res.body.approvals.find((a: { runId: string; tool: string }) => a.runId === runId && a.tool === "browser_click");
      },
      20000,
      "the click's card",
    );
    expect(card).toMatchObject({ tool: "browser_click", reason: "strong_login" });
    expect(card.summary).toMatch(/^Inloggad med BankID av Martin – varje handling frågar\.\n/);
    expect(card.browser.strongLogin).toMatchObject({ byName: "Martin", bankId: true });
    // "Allow always" counts once and stores nothing new.
    await martin.post(`/approvals/${card.id}/decision`, { decision: "allow_always" });
    expect((await martin.waitForRun(runId!, undefined, 20000)).status).toBe("completed");
    expect(lastTool(t.script.requests.at(-1)!)).toContain("Klickade på button");
    expect((await martin.get(`/approvals/${card.id}`)).body.approval.resolutionNote).toMatch(
      /efter en inloggning i webbläsaren frågar varje handling/,
    );
    expect(await t.hub.ctx.db.select().from(browserSiteRules).where(eq(browserSiteRules.botId, bot.id))).toHaveLength(1);

    // Another bot of the same owner, and the key tool: they ask too (it is the owner's browser session).
    const other = await browserBot(t, martin);
    await t.hub.ctx.db.insert(browserSiteRules).values({ botId: other.id, domain: host, createdBy: martin.user.id });
    t.script.push({ toolCalls: [{ name: "browser_key", args: { key: "Tab" } }] }, { text: "Nej." });
    const second = await martin.send(other.id, "Tryck Tab");
    const keyCard = await pending(second.runId!);
    expect(keyCard).toMatchObject({ tool: "browser_key", reason: "strong_login" });
    await martin.post(`/approvals/${keyCard.id}/decision`, { decision: "deny" });
    await martin.waitForRun(second.runId!, undefined, 20000);

    // The session ends (the browser closes when idle): the site rule applies again.
    await t.hub.ctx.engine.idle();
    const svc = t.hub.ctx.browser as unknown as { profiles: Map<string, unknown>; closeIfIdle(p: unknown): Promise<void> };
    await svc.closeIfIdle(svc.profiles.get(martin.user.id));
    expect(t.hub.ctx.browser.strongLogin(martin.user.id)).toBeNull();
    t.script.push(
      { toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/` } }] },
      { toolCalls: [{ name: "browser_read", args: {} }] },
      clickHej,
      { text: "Klickat." },
    );
    const third = await martin.waitForRun((await martin.send(bot.id, "Klicka igen")).runId!, undefined, 20000);
    expect(third.status).toBe("completed");
    expect(lastTool(t.script.requests.at(-1)!)).toContain("Klickade på button");
    await t.hub.ctx.engine.idle();
  });
});
