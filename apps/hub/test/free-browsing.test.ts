import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomBytes } from "node:crypto";
import type { Bot, User } from "@redaktionen/shared";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bots, browserSiteRules, browserStrongLogins, toolCalls } from "../src/db/schema.js";
import { browserBot, lastTool, refOf, startBrowserHub } from "./support/browser.js";
import { type FakeSite, startFakeSite } from "./support/fake-site.js";
import type { Client, TestHub } from "./support/harness.js";

/**
 * Fri surfning (bots.freeBrowsing): the owner lets one bot skip the leak guard's card for addresses it built
 * itself, and the per-site card for click/type/key. A scan or reflection still refuses such an address, a strong
 * login (G-08) still asks, a block rule still blocks, and only the owner can turn it on (L-08).
 */
describe("Fri surfning", () => {
  let site: FakeSite;
  let t: TestHub;
  let martin: Client;
  let fredrik: Client;
  let server: http.Server;
  let origin: string;
  const hits: string[] = [];
  const uniq = () => randomBytes(4).toString("hex");

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      hits.push(req.url ?? "");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<html><body><p>Sidan ${req.url}</p></body></html>`);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    site = await startFakeSite();
    t = await startBrowserHub(site);
    martin = await t.login("Martin");
    fredrik = await t.login("Fredrik");
  });
  afterAll(async () => {
    await t.hub.ctx.db.delete(browserStrongLogins);
    await t.close();
    await site.close();
    await new Promise<void>((r) => server.close(() => r()));
  });
  beforeEach(() => t.script.reset());

  const fetchCall = (url: string) => ({ toolCalls: [{ name: "web_fetch", args: { url } }] });
  const calls = async (runId: string) => t.hub.ctx.db.select().from(toolCalls).where(eq(toolCalls.runId, runId)).orderBy(asc(toolCalls.createdAt));
  const pendingFor = async (runId: string) =>
    ((await martin.get("/approvals?status=pending")).body.approvals as { runId: string; id: string; tool: string; reason: string }[]).filter(
      (a) => a.runId === runId,
    );
  const setFree = async (bot: Bot, on: boolean) => {
    const res = await martin.patch(`/bots/${bot.id}`, { freeBrowsing: on });
    expect(res.status).toBe(200);
    expect((res.body.bot as Bot).freeBrowsing).toBe(on);
  };

  it("off (default): an address the bot built after reading a page asks, as before", async () => {
    const bot = await martin.createBot(t);
    expect(bot.freeBrowsing).toBe(false);
    t.script.push(fetchCall(`${origin}/start`), fetchCall(`${origin}/byggd?d=av`));
    const runId = (await martin.send(bot.id, "Läs")).runId!;
    await martin.waitForRun(runId, ["waiting_approval"]);
    expect((await calls(runId)).map((c) => c.outcome)).toEqual(["ok", "pending_approval"]);
    const [card] = await pendingFor(runId);
    expect(card).toMatchObject({ tool: "web_fetch", reason: "external_content" });
    expect(hits).not.toContain("/byggd?d=av");
    t.script.push({ text: "Ok." });
    await martin.post(`/approvals/${card!.id}/decision`, { decision: "deny" });
    await martin.waitForRun(runId);
  });

  it("on: web_fetch to built addresses after outside content goes straight through, also side by side; no card", async () => {
    const bot = await martin.createBot(t);
    await setFree(bot, true);
    t.script.push(
      fetchCall(`${origin}/start`),
      fetchCall(`${origin}/byggd?d=pa`),
      { toolCalls: [{ name: "web_fetch", args: { url: `${origin}/en?x=1` } }, { name: "web_fetch", args: { url: `${origin}/tva?x=2` } }] },
      { text: "Klart." },
    );
    const run = await martin.waitForRun((await martin.send(bot.id, "Läs")).runId!);
    expect(run.status).toBe("completed");
    expect((await calls(run.id)).map((c) => c.outcome)).toEqual(["ok", "ok", "ok", "ok"]);
    expect(await pendingFor(run.id)).toEqual([]);
    expect(hits).toEqual(expect.arrayContaining(["/byggd?d=pa", "/en?x=1", "/tva?x=2"]));
    // The prompt says it in one line; the browser is off, so that part of the prompt is not there.
    const system = t.script.requests.at(-1)![0]!.content as string;
    expect(system).not.toContain("Fri surfning är på");
  });

  it("Självständighet above \"ask\" counts as Fri surfning: a built address goes through without the old switch", async () => {
    for (const level of ["independent", "free"]) {
      const bot = await martin.createBot(t);
      const res = await martin.patch(`/bots/${bot.id}`, { autonomy: level });
      expect(res.body.bot).toMatchObject({ autonomy: level, freeBrowsing: false });
      t.script.push(fetchCall(`${origin}/start`), fetchCall(`${origin}/byggd?niva=${level}`), { text: "Klart." });
      const run = await martin.waitForRun((await martin.send(bot.id, "Läs")).runId!);
      expect(run.status).toBe("completed");
      expect((await calls(run.id)).map((c) => c.outcome)).toEqual(["ok", "ok"]);
      expect(hits).toContain(`/byggd?niva=${level}`);
    }
  });

  it("on, in a scan: an address nobody wrote and nothing read is still refused", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    await setFree(bot, true);
    t.script.push(fetchCall(`${origin}/skanning?d=fri`), { text: "Inget att föreslå." });
    const res = await martin.post(`/bots/${bot.id}/scan/run`);
    expect(res.status).toBe(202);
    const run = await martin.waitForRun(res.body.runId);
    await t.hub.ctx.engine.idle();
    expect(run.status).toBe("completed");
    const [call] = await calls(run.id);
    expect(call).toMatchObject({ tool: "web_fetch", outcome: "refused", errorCode: "address_unverified" });
    expect(hits).not.toContain("/skanning?d=fri");
    await t.hub.ctx.db.update(bots).set({ scanEnabled: false, scanNextAt: null }).where(eq(bots.id, bot.id));
  });

  it("on: browser_open, click and type go through on a site without a site rule; the prompt says so; a block rule still blocks", async () => {
    const bot = await browserBot(t, martin);
    await setFree(bot, true);
    t.script.push(
      { toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/` } }] },
      { toolCalls: [{ name: "browser_read", args: {} }] },
      (m) => ({ toolCalls: [{ name: "browser_click", args: { ref: refOf(m, "button", "Säg hej") } }] }),
      { toolCalls: [{ name: "browser_read", args: {} }] },
      (m) => ({ toolCalls: [{ name: "browser_type", args: { ref: refOf(m, "textbox", "Sök"), text: "hej" } }] }),
      // A built address after reading the page.
      { toolCalls: [{ name: "browser_open", args: { url: `${site.altOrigin}/login?d=fri` } }] },
      { text: "Klart." },
    );
    const run = await martin.waitForRun((await martin.send(bot.id, "Klicka och skriv")).runId!, undefined, 30000);
    expect(run.status).toBe("completed");
    expect((await calls(run.id)).map((c) => [c.tool, c.outcome])).toEqual([
      ["browser_open", "ok"],
      ["browser_read", "ok"],
      ["browser_click", "ok"],
      ["browser_read", "ok"],
      ["browser_type", "ok"],
      ["browser_open", "ok"],
    ]);
    expect(await pendingFor(run.id)).toEqual([]);
    // Nothing was stored as a site rule.
    expect(await t.hub.ctx.db.select().from(browserSiteRules).where(eq(browserSiteRules.botId, bot.id))).toEqual([]);
    const system = t.script.requests.at(-1)![0]!.content as string;
    expect(system).toContain("Fri surfning är på");
    expect(system).toContain("Webbläsaren är sista utvägen");

    // A block rule on the tool beats Fri surfning.
    expect((await martin.put(`/bots/${bot.id}/tools/browser_click`, { rule: "block" })).status).toBe(200);
    t.script.reset();
    t.script.push(
      { toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/` } }] },
      { toolCalls: [{ name: "browser_read", args: {} }] },
      (m) => ({ toolCalls: [{ name: "browser_click", args: { ref: refOf(m, "button", "Säg hej") } }] }),
      { text: "Spärrat." },
    );
    const blocked = await martin.waitForRun((await martin.send(bot.id, "Klicka")).runId!, undefined, 30000);
    expect(blocked.status).toBe("completed");
    const click = (await calls(blocked.id)).find((c) => c.tool === "browser_click");
    expect(click).toMatchObject({ outcome: "refused", errorCode: "tool_blocked" });
    await t.hub.ctx.engine.idle();
  });

  it("on, with a strong login on the site: click still asks (G-08)", async () => {
    const bot = await browserBot(t, martin);
    await setFree(bot, true);
    await t.hub.ctx.db.insert(browserStrongLogins).values({
      ownerId: martin.user.id,
      domain: "127.0.0.1",
      byUserId: martin.user.id,
      byName: "Martin",
      bankId: true,
      note: "Inloggad med BankID av Martin – varje handling frågar.",
      since: new Date(),
    });
    try {
      t.script.push(
        { toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/` } }] },
        { toolCalls: [{ name: "browser_read", args: {} }] },
        (m) => ({ toolCalls: [{ name: "browser_click", args: { ref: refOf(m, "button", "Säg hej") } }] }),
        { text: "Nekad." },
      );
      const runId = (await martin.send(bot.id, "Klicka")).runId!;
      await martin.waitForRun(runId, ["waiting_approval"], 30000);
      const [card] = await pendingFor(runId);
      expect(card).toMatchObject({ tool: "browser_click", reason: "strong_login" });
      await martin.post(`/approvals/${card!.id}/decision`, { decision: "deny" });
      await martin.waitForRun(runId, undefined, 30000);
      expect(lastTool(t.script.requests.at(-1)!)).not.toContain("Klickade på button");
    } finally {
      await t.hub.ctx.db.delete(browserStrongLogins).where(eq(browserStrongLogins.ownerId, martin.user.id));
    }
  });

  it("only the owner sets it: a colleague is refused, update_bot cannot set it, a copy and a moved bot start with it off", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    expect((await fredrik.patch(`/bots/${bot.id}`, { freeBrowsing: true })).status).toBe(403);
    expect(((await martin.get(`/bots/${bot.id}`)).body.bot as Bot).freeBrowsing).toBe(false);
    // A colleague sees only the public view, never the flag.
    expect((await fredrik.get(`/bots/${bot.id}`)).body.publicBot).not.toHaveProperty("freeBrowsing");

    // update_bot (the main bot, on the owner's yes): the field is not part of the tool.
    const previousPrimary = ((await martin.get("/bots")).body.bots as Bot[]).find((b) => b.isPrimary);
    const chief = await martin.createBot(t, { name: `Chefen ${uniq()}`, isPrimary: true, selfCheck: "off" });
    try {
      t.script.push({ toolCalls: [{ name: "update_bot", args: { bot: bot.name, label: "Ny etikett", freeBrowsing: true } }] }, { text: "Ok." });
      const runId = (await martin.send(chief.id, "Slå på fri surfning")).runId!;
      await martin.waitForRun(runId, ["waiting_approval"]);
      const [card] = await pendingFor(runId);
      expect(card).toMatchObject({ tool: "update_bot" });
      await martin.post(`/approvals/${card!.id}/decision`, { decision: "allow_once" });
      await martin.waitForRun(runId);
      const after = (await martin.get(`/bots/${bot.id}`)).body.bot as Bot;
      expect(after.label).toBe("Ny etikett");
      expect(after.freeBrowsing).toBe(false);
    } finally {
      if (previousPrimary) await martin.patch(`/bots/${previousPrimary.id}`, { isPrimary: true });
      else await martin.patch(`/bots/${chief.id}`, { isPrimary: false });
    }

    // The owner turns it on; a copy starts with it off.
    await setFree(bot, true);
    const copy = await martin.post(`/bots/${bot.id}/duplicate`, { name: `Kopia ${uniq()}` });
    expect(copy.status).toBe(201);
    expect((copy.body.bot as Bot).freeBrowsing).toBe(false);
    expect(((await martin.get(`/bots/${bot.id}`)).body.bot as Bot).freeBrowsing).toBe(true);

    // Moved to another person (U-08): off, the new owner decides.
    const made = await martin.post("/admin/users", { email: `fri-${uniq()}@exempel.se`, name: `Mottagare ${uniq()}` });
    expect(made.status).toBe(201);
    const to = made.body.user as User;
    const moved = await martin.post(`/admin/users/${martin.user.id}/bots/transfer`, { botIds: [bot.id], toUserId: to.id });
    expect(moved.status).toBe(200);
    const [row] = await t.hub.ctx.db.select().from(bots).where(eq(bots.id, bot.id));
    expect(row).toMatchObject({ ownerId: to.id, freeBrowsing: false });
  });
});
