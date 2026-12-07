import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { browserLogins, browserStrongLogins, notifications, toolCalls } from "../src/db/schema.js";
import { browserBot, lastTool, startBrowserHub, waitUntil } from "./support/browser.js";
import { type FakeSite, startFakeSite } from "./support/fake-site.js";
import type { Client, TestHub } from "./support/harness.js";

interface Live {
  socket: WebSocket;
  messages: any[];
  send(msg: unknown): void;
  waitFor(pred: (m: any) => boolean, timeoutMs?: number): Promise<any>;
  close(): void;
}

async function live(t: TestHub, client: Client, headers: Record<string, string> = {}): Promise<Live> {
  const socket = new WebSocket(`${t.baseUrl.replace("http", "ws")}/browser/live`, { headers: { cookie: client.cookie, ...headers } });
  const messages: any[] = [];
  socket.on("message", (d) => messages.push(JSON.parse(String(d))));
  await new Promise<void>((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", reject);
  });
  return {
    socket,
    messages,
    send: (msg) => socket.send(JSON.stringify(msg)),
    waitFor: (pred, timeoutMs = 10000) => waitUntil(async () => messages.find(pred), timeoutMs, "live message"),
    close: () => socket.close(),
  };
}

/** Everything the hub stored or sent that could leak what the owner typed. */
async function storedText(t: TestHub): Promise<string> {
  const { db } = t.hub.ctx;
  const parts: unknown[] = [];
  for (const table of ["events", "tool_calls", "messages", "runs", "approvals", "notifications", "browser_logins", "vault_usage"]) {
    const rows = await db.execute(sql.raw(`select row_to_json(x)::text as j from ${table} x`));
    parts.push(rows.rows.map((r) => (r as { j: string }).j));
  }
  return JSON.stringify(parts);
}

/** W-03–W-06: the live view, taking over, "Logga in åt mig". */
describe("browser: live view, take over and 'Logga in åt mig'", () => {
  let site: FakeSite;
  let t: TestHub;
  let martin: Client;
  const OWNER_PASSWORD = "Agarens-Hemlis-55";

  beforeAll(async () => {
    site = await startFakeSite(OWNER_PASSWORD);
    t = await startBrowserHub(site);
    martin = await t.login("Martin");
  });
  afterAll(async () => {
    // M8 step C: hand-overs store strong-login marks; none may reach the next file's tests.
    await t.hub.ctx.db.delete(browserStrongLogins);
    await t.close();
    await site.close();
  });

  it("streams frames to the owner only, with the same origin and session checks as /ws", async () => {
    const bot = await browserBot(t, martin);
    t.script.push({ toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/` } }] }, { text: "Ok." });
    await martin.waitForRun((await martin.send(bot.id, "Öppna")).runId!, undefined, 20000);
    const view = await live(t, martin);
    const status = await view.waitFor((m) => m.type === "status");
    expect(status.browser.available).toBe(true);
    expect(status.controlling).toBe(false);
    const frame = await view.waitFor((m) => m.type === "frame" && m.url.startsWith(site.origin));
    expect(frame.data.length).toBeGreaterThan(100);
    expect(frame.width).toBe(1280);

    // Fredrik's live view is his own profile: never Martin's page.
    const fredrik = await t.login("Fredrik");
    const other = await live(t, fredrik);
    await other.waitFor((m) => m.type === "status");
    await new Promise((r) => setTimeout(r, 500));
    expect(other.messages.some((m) => m.type === "frame" && String(m.url).startsWith(site.origin))).toBe(false);
    other.close();

    // Another site's origin is refused before the upgrade; no session closes with 4401.
    await expect(live(t, martin, { origin: "https://ond.example" })).rejects.toThrow(/403/);
    const anon = new WebSocket(`${t.baseUrl.replace("http", "ws")}/browser/live`);
    const code = await new Promise<number>((resolve) => anon.on("close", (c) => resolve(c)));
    expect(code).toBe(4401);
    view.close();
  });

  it("taking over pauses the bot's browser tools until the owner hands back", async () => {
    const bot = await browserBot(t, martin);
    const view = await live(t, martin);
    await view.waitFor((m) => m.type === "status");
    view.send({ type: "takeover", on: true });
    await view.waitFor((m) => m.type === "status" && m.controlling === true);
    expect((await martin.get("/browser")).body.browser.takeover).toBe(true);

    t.script.push({ toolCalls: [{ name: "browser_read", args: {} }] }, { text: "Läst." });
    const runId = (await martin.send(bot.id, "Läs")).runId!;
    const paused = await waitUntil(
      async () => {
        const r = (await martin.get(`/runs/${runId}`)).body;
        return r.run.statusLine === "Pausad – du styr webbläsaren" ? r : null;
      },
      10000,
      "paused",
    );
    expect(paused.run.status).toBe("running");
    await new Promise((r) => setTimeout(r, 400));
    const [call] = await t.hub.ctx.db.select().from(toolCalls).where(eq(toolCalls.runId, runId));
    expect(call!.outcome).toBe("running");

    view.send({ type: "takeover", on: false });
    expect((await martin.waitForRun(runId, undefined, 20000)).status).toBe("completed");
    view.close();
  });

  it("'Logga in åt mig': card in thread, inbox and notification; the owner logs in live; nothing typed is stored or shown", async () => {
    const events = await martin.ws();
    const bot = await browserBot(t, martin);
    t.script.push(
      { toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/login` } }] },
      { toolCalls: [{ name: "browser_read", args: {} }] },
      { toolCalls: [{ name: "browser_request_login", args: { reason: "Sidan vill ha inloggning" } }] },
      { toolCalls: [{ name: "browser_read", args: {} }] },
      { text: "Inloggad." },
    );
    const runId = (await martin.send(bot.id, "Gå till kontot")).runId!;
    const run = await martin.waitForRun(runId, ["waiting_approval"], 20000);
    expect(run.statusLine).toBe(`Väntar på att du loggar in på ${new URL(site.origin).host}`);
    // W-06: the read told the bot to ask, not to type a password.
    expect(t.script.requests.at(-1)!.some((m) => m.role === "tool" && m.content.includes("be ägaren med browser_request_login"))).toBe(true);

    const login = (await martin.get("/browser/logins?status=pending")).body.logins[0];
    expect(login).toMatchObject({ botId: bot.id, runId, url: `${site.origin}/login`, reason: "Sidan vill ha inloggning", status: "pending" });
    await events.waitFor((e: any) => e.type === "browser_login.updated" && e.login.id === login.id);
    const inbox = (await martin.get("/inbox")).body.items;
    expect(inbox.find((i: any) => i.kind === "browser_login")).toMatchObject({ login: { id: login.id }, botName: bot.name });
    const [note] = await t.hub.ctx.db.select().from(notifications).where(eq(notifications.linkId, login.id));
    expect(note).toMatchObject({ kind: "browser_login", linkType: "browser_login" });
    const fredrik = await t.login("Fredrik");
    expect((await fredrik.post(`/browser/logins/${login.id}/done`)).status).toBe(404);

    // The owner logs in in the live view: the username field has focus.
    const view = await live(t, martin);
    await view.waitFor((m) => m.type === "status");
    view.send({ type: "text", text: "martin" });
    await new Promise((r) => setTimeout(r, 200));
    expect(view.messages.some((m) => m.type === "error" && m.message === "Ta över webbläsaren först.")).toBe(true);
    view.send({ type: "takeover", on: true });
    await view.waitFor((m) => m.type === "status" && m.controlling === true);
    // The phone knows a text field has focus (the autofocused username), and then the password field.
    await view.waitFor((m) => m.type === "focus" && m.editable === true && m.password === false);
    view.send({ type: "text", text: "martin" });
    view.send({ type: "key", action: "press", key: "Tab" });
    await view.waitFor((m) => m.type === "focus" && m.editable === true && m.password === true);
    view.send({ type: "text", text: OWNER_PASSWORD });
    view.send({ type: "key", action: "press", key: "Enter" });
    await view.waitFor((m) => m.type === "frame" && m.url.endsWith("/konto"), 15000);
    await view.waitFor((m) => m.type === "focus" && m.editable === false && m.password === false);
    // Only the kind of field: never its content.
    for (const m of view.messages.filter((x) => x.type === "focus")) expect(Object.keys(m).sort()).toEqual(["editable", "password", "type"]);
    view.send({ type: "takeover", on: false });
    await view.waitFor((m) => m.type === "status" && m.controlling === false && m.browser.takeover === false);

    const done = await martin.post(`/browser/logins/${login.id}/done`);
    expect(done.status).toBe(200);
    expect(done.body.login.status).toBe("done");
    expect((await martin.post(`/browser/logins/${login.id}/done`)).status).toBe(409);
    expect((await martin.waitForRun(runId, undefined, 20000)).status).toBe("completed");
    const req = t.script.requests.at(-1)!;
    expect(req.some((m) => m.role === "tool" && m.content.includes("Ägaren har loggat in"))).toBe(true);
    // The page echoes the password: scrubbed. The bot sees it is logged in.
    const read = lastTool(req);
    expect(read).toContain("Inloggad som");
    expect(read).toContain("Ditt lösenord är [dolt]");
    expect((await martin.get("/inbox")).body.items.some((i: any) => i.kind === "browser_login")).toBe(false);

    // What the owner typed is nowhere: not in the model's context, the database or any event.
    await t.hub.ctx.engine.idle();
    expect(JSON.stringify(t.script.requests)).not.toContain(OWNER_PASSWORD);
    expect(await storedText(t)).not.toContain(OWNER_PASSWORD);
    expect(JSON.stringify(events.events)).not.toContain(OWNER_PASSWORD);
    const types = (await martin.get(`/bots/${bot.id}/events?limit=200`)).body.events.map((e: any) => e.type);
    expect(types).toEqual(expect.arrayContaining(["browser.login_requested", "browser.login_done"]));
    view.close();
    events.close();
  });

  it("cancel and expiry continue the run with that result", async () => {
    const bot = await browserBot(t, martin);
    const ask = () =>
      t.script.push(
        { toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/login` } }] },
        { toolCalls: [{ name: "browser_request_login", args: { reason: "BankID" } }] },
        { text: "Ok." },
      );
    ask();
    const first = (await martin.send(bot.id, "Logga in")).runId!;
    await martin.waitForRun(first, ["waiting_approval"], 20000);
    const login1 = (await martin.get("/browser/logins?status=pending")).body.logins[0];
    expect((await martin.post(`/browser/logins/${login1.id}/cancel`)).body.login.status).toBe("cancelled");
    expect((await martin.waitForRun(first, undefined, 20000)).status).toBe("completed");
    expect(t.script.requests.at(-1)!.some((m) => m.role === "tool" && m.content.includes("Ägaren avbröt inloggningen"))).toBe(true);
    const [call1] = (await t.hub.ctx.db.select().from(toolCalls).where(eq(toolCalls.runId, first))).filter((c) => c.tool === "browser_request_login");
    expect(call1!.outcome).toBe("error");

    ask();
    const second = (await martin.send(bot.id, "Logga in igen")).runId!;
    await martin.waitForRun(second, ["waiting_approval"], 20000);
    const login2 = (await martin.get("/browser/logins?status=pending")).body.logins[0];
    await t.hub.ctx.db
      .update(browserLogins)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(browserLogins.id, login2.id));
    await t.hub.ctx.browserLogins.expire();
    expect((await martin.waitForRun(second, undefined, 20000)).status).toBe("completed");
    expect(t.script.requests.at(-1)!.some((m) => m.role === "tool" && m.content.includes("Ingen loggade in"))).toBe(true);
    expect((await martin.get(`/browser/logins/${login2.id}`)).body.login.status).toBe("expired");

    // Stopping a run that waits for a login closes the request.
    ask();
    const third = (await martin.send(bot.id, "Och igen")).runId!;
    await martin.waitForRun(third, ["waiting_approval"], 20000);
    const login3 = (await martin.get("/browser/logins?status=pending")).body.logins[0];
    await martin.post(`/runs/${third}/stop`);
    await martin.waitForRun(third, ["stopped"]);
    expect((await martin.get(`/browser/logins/${login3.id}`)).body.login.status).toBe("cancelled");
    t.script.reset();
    await t.hub.ctx.engine.idle();
  });
});

describe("browser: 'Logga in åt mig' survives a restart, and so does the profile", () => {
  it("a run parked on a login continues on the next hub after Klar; the profile's cookie is still there", async () => {
    const site = await startFakeSite();
    const first = await startBrowserHub(site);
    const martin1 = await first.login("Martin");
    const bot = await browserBot(first, martin1);
    first.script.push(
      { toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/set-cookie` } }] },
      { toolCalls: [{ name: "browser_request_login", args: { reason: "Sidan vill ha kod" } }] },
    );
    // The person names the page the bot opens after the login (the leak guard lets it through).
    const runId = (await martin1.send(bot.id, `Logga in och titta sedan på ${site.origin}/cookie`)).runId!;
    await martin1.waitForRun(runId, ["waiting_approval"], 20000);
    const login = (await martin1.get("/browser/logins?status=pending")).body.logins[0];
    await first.close();

    const second = await startBrowserHub(site, { script: first.script, config: { dataDir: first.hub.ctx.config.dataDir } });
    try {
      const martin = await second.login("Martin");
      second.script.push(
        { toolCalls: [{ name: "browser_open", args: { url: `${site.origin}/cookie` } }] },
        { toolCalls: [{ name: "browser_read", args: {} }] },
        { text: "Klart." },
      );
      expect((await martin.get(`/runs/${runId}`)).body.run.status).toBe("waiting_approval");
      expect((await martin.post(`/browser/logins/${login.id}/done`)).status).toBe(200);
      expect((await martin.waitForRun(runId, undefined, 20000)).status).toBe("completed");
      const req = second.script.requests.at(-1)!;
      expect(req.some((m) => m.role === "tool" && m.content.includes("Ägaren har loggat in"))).toBe(true);
      expect(lastTool(req)).toContain("besok=1");
    } finally {
      // Klar stored a strong-login mark (M8 step C); the first describe's afterAll ran before this one.
      await second.hub.ctx.db.delete(browserStrongLogins);
      await second.close();
      await site.close();
    }
  });
});
