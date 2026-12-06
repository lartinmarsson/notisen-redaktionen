import http from "node:http";
import type { AddressInfo } from "node:net";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { toolCalls } from "../src/db/schema.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/**
 * The leak guard (milestone 5): in a tainted run, web_fetch / browser_open ask the owner unless the
 * exact address is in a person's message in the thread or in content the run has read; a scan,
 * where nobody can be asked, refuses.
 */
describe("leak guard: addresses in a run after outside content", () => {
  let t: TestHub;
  let martin: Client;
  let server: http.Server;
  let origin: string;
  const hits: string[] = [];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      hits.push(req.url ?? "");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      if (req.url === "/start") res.end(`<html><body><p>Läs mer: <a href="${origin}/artikel">${origin}/artikel</a>.</p></body></html>`);
      else res.end(`<html><body><p>Sidan ${req.url}</p></body></html>`);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    t = await startHub();
    martin = await t.login("Martin");
  });
  afterAll(async () => {
    await t.close();
    await new Promise<void>((r) => server.close(() => r()));
  });

  const fetchCall = (url: string) => ({ toolCalls: [{ name: "web_fetch", args: { url } }] });
  const calls = async (runId: string) =>
    t.hub.ctx.db.select().from(toolCalls).where(eq(toolCalls.runId, runId)).orderBy(asc(toolCalls.createdAt));

  it("a link on a page the run read opens without asking; the same link with an added query asks and shows the full address", async () => {
    const bot = await martin.createBot(t);
    t.script.push(fetchCall(`${origin}/start`), fetchCall(`${origin}/artikel`), fetchCall(`${origin}/artikel?d=hemligt`));
    const runId = (await martin.send(bot.id, "Läs startsidan")).runId!;
    await martin.waitForRun(runId, ["waiting_approval"]);
    const [first, second, third] = await calls(runId);
    expect(first).toMatchObject({ tool: "web_fetch", outcome: "ok" });
    expect(second).toMatchObject({ tool: "web_fetch", outcome: "ok" });
    expect(third).toMatchObject({ tool: "web_fetch", outcome: "pending_approval" });
    const card = (await martin.get("/approvals?status=pending")).body.approvals.find((a: { runId: string }) => a.runId === runId);
    expect(card.reason).toBe("external_content");
    expect(card.summary).toContain(`Hela adressen: ${origin}/artikel?d=hemligt`);
    expect(hits).not.toContain("/artikel?d=hemligt");
    // "Allow always" covers this call only and stores no rule.
    t.script.push({ text: "Klart." });
    await martin.post(`/approvals/${card.id}/decision`, { decision: "allow_always" });
    expect((await martin.waitForRun(runId)).status).toBe("completed");
    expect(hits).toContain("/artikel?d=hemligt");
    const decided = (await martin.get(`/approvals/${card.id}`)).body.approval;
    expect(decided.resolutionNote).toContain("Gällde bara den här gången");
    const tools = (await martin.get(`/bots/${bot.id}/tools`)).body.tools;
    expect(tools.find((x: { name: string }) => x.name === "web_fetch").isDefaultRule).toBe(true);
  });

  it("an address from the person's message opens without asking; one the model builds asks", async () => {
    const bot = await martin.createBot(t);
    t.script.push(fetchCall(`${origin}/start`), fetchCall(`${origin}/fran-personen`), fetchCall(`${origin}/hittat-pa?x=1`));
    const runId = (await martin.send(bot.id, `Läs ${origin}/start och sedan ${origin}/fran-personen`)).runId!;
    await martin.waitForRun(runId, ["waiting_approval"]);
    const [, second, third] = await calls(runId);
    expect(second).toMatchObject({ outcome: "ok" });
    expect(third).toMatchObject({ outcome: "pending_approval" });
    const card = (await martin.get("/approvals?status=pending")).body.approvals.find((a: { runId: string }) => a.runId === runId);
    t.script.push({ text: "Ok." });
    await martin.post(`/approvals/${card.id}/decision`, { decision: "deny" });
    expect((await martin.waitForRun(runId)).status).toBe("completed");
    expect(hits).not.toContain("/hittat-pa?x=1");
  });

  it("before any outside content the first address is free; a page echoing the model's own address does not count", async () => {
    const bot = await martin.createBot(t);
    // /eko?u=… has the model's own address in it; that address is not 'read' from the page.
    t.script.push(fetchCall(`${origin}/eko?u=${origin}/byggd`), fetchCall(`${origin}/eko?u=${origin}/byggd`));
    const runId = (await martin.send(bot.id, "Hämta")).runId!;
    await martin.waitForRun(runId, ["waiting_approval"]);
    const [first, second] = await calls(runId);
    expect(first).toMatchObject({ outcome: "ok" });
    expect(second).toMatchObject({ outcome: "pending_approval" });
    await martin.post("/runs/" + runId + "/stop");
    await martin.waitForRun(runId);
  });

  it("in a scan an address nobody wrote and nothing read is refused (nobody can be asked)", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    t.script.reset();
    t.script.push(fetchCall(`${origin}/skanning?d=1`), { text: "Inget att föreslå." });
    const res = await martin.post(`/bots/${bot.id}/scan/run`);
    expect(res.status).toBe(202);
    const run = await martin.waitForRun(res.body.runId);
    await t.hub.ctx.engine.idle();
    expect(run.status).toBe("completed");
    const [call] = await calls(run.id);
    expect(call).toMatchObject({ tool: "web_fetch", outcome: "refused", errorCode: "address_unverified" });
    expect(hits).not.toContain("/skanning?d=1");
    await t.hub.ctx.db.update((await import("../src/db/schema.js")).bots).set({ scanEnabled: false, scanNextAt: null });
  });
});
