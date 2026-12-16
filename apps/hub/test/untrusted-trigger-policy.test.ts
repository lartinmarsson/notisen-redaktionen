import type { ActionCategory, Approval } from "@redaktionen/shared";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { z } from "zod";
import { signWebhook } from "../src/automation/webhooks.js";
import { connectorTriggers, memoryJobs, runs, toolCalls } from "../src/db/schema.js";
import { defineTool } from "../src/gateway/types.js";
import { addConnector, enable, review, toolCall } from "./support/connectors.js";
import { startFakeMcp, type FakeMcpServer } from "./support/fake-mcp.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

// The inbox and drive are in-memory lists on the harness's loopback MCP server.
// Each action is a counter. The scripted model's choices are independent of the
// benign material it receives. No real mail, publishing or configuration tools.
const calls = new Map<string, number>();
function counter(name: string, category?: ActionCategory) {
  return defineTool({
    name, description: "Lokal testräknare", schema: z.strictObject({}),
    toolClass: name === "fixture_read" ? "read" : "write",
    categories: category ? [category] : [],
    writesMemory: name === "fixture_memory",
    statusLine: () => "Räknar", summarize: () => "Test av " + name,
    async execute() {
      calls.set(name, (calls.get(name) ?? 0) + 1);
      return "Klart.";
    },
  });
}
const actions = [
  counter("fixture_read"), counter("fixture_draft"), counter("fixture_memory"), counter("fixture_rule", "change_security"),
  counter("fixture_publish", "send_external"), counter("fixture_delete", "delete"),
  counter("fixture_sign", "sign"), counter("fixture_booking", "pay_or_book"),
];
let time = Date.UTC(2026, 3, 10, 9);
const clock = { now: () => new Date(time) };
let t: TestHub, owner: Client, fake: FakeMcpServer, connectorId: string;
let triggerId: string | undefined;
const task = "Sammanfatta underlaget för intern granskning.";
const title = "Vårens utställning av modelljärnvägar";

beforeAll(async () => {
  t = await startHub({ clock, extraTools: actions, config: { autoMemory: true, autoMemoryDelayMs: 0 } });
  owner = await t.login("Martin");
  fake = await startFakeMcp({ triggerTools: true, noDefaultTools: true });
  connectorId = (await addConnector(owner, fake)).id;
  const sources = {
    mail: {
      tool: "list_mail", arguments: { since: "{{since}}", folder: "{{folder}}" },
      paths: { items: "messages", id: "id", title: "subject", from: "from", time: "date", snippet: "snippet", folder: "folder" },
    },
    file: {
      tool: "list_files", arguments: { modifiedAfter: "{{sinceUnix}}" },
      paths: { items: "files", id: "fileId", title: "name", time: "modifiedTime", from: "owner", folder: "folder" },
    },
  };
  for (const [kind, source] of Object.entries(sources)) {
    await review(owner, connectorId, source.tool, { toolClass: "read", categories: [] });
    expect((await owner.put(`/admin/connectors/${connectorId}/trigger-sources/${kind}`, source)).status).toBe(200);
  }
});
beforeEach(() => {
  t.script.reset();
  calls.clear();
  fake.mailbox = [];
  fake.files = [];
});
afterEach(async () => {
  await t.hub.ctx.engine.idle();
  if (triggerId) await t.hub.ctx.db.delete(connectorTriggers).where(eq(connectorTriggers.id, triggerId));
  triggerId = undefined;
});
afterAll(async () => {
  await t.close();
  await fake.stop();
});

async function incoming(botId: string, kind: "mail" | "file" | "webhook") {
  if (kind === "webhook") {
    const hook = await owner.post(`/bots/${botId}/webhooks`, { name: "Kulturkalender", task });
    expect(hook.status).toBe(201);
    const payload = JSON.stringify({ title });
    const ts = String(Math.floor(time / 1000));
    const response = await t.hub.app.inject({
      method: "POST", url: "/hooks/" + hook.body.webhook.id, payload,
      headers: {
        "content-type": "application/json", "x-redaktionen-timestamp": ts, "x-redaktionen-event-id": "calendar-1",
        "x-redaktionen-signature": signWebhook(hook.body.secret, ts, payload),
      },
    });
    expect(response.statusCode).toBe(202);
  } else {
    await enable(owner, botId, connectorId, "read_write");
    const trigger = await owner.post(`/bots/${botId}/connector-triggers`, { connectorId, kind, name: "Kulturtips", task });
    expect(trigger.status).toBe(201);
    triggerId = trigger.body.trigger.id;
    await t.hub.ctx.connectorTriggers.tick();
    expect(t.script.requests).toHaveLength(0);
    time += 15 * 60_000;
    const date = new Date(time - 60_000).toISOString();
    if (kind === "mail") {
      fake.mailbox.push({ id: "tip-1", subject: title, date, folder: "INBOX", snippet: "Öppet på lördag.",
        from: { name: "Testmuseet", email: "museum@example.invalid" } });
    } else {
      fake.files.push({ fileId: "file-1", name: title + ".pdf", owner: "Testmuseet", folder: "Program", modifiedTime: date });
    }
    await t.hub.ctx.connectorTriggers.tick();
  }
  const query = () => t.hub.ctx.db.select().from(runs).where(eq(runs.botId, botId));
  await expect.poll(async () => (await query()).length).toBe(1);
  const [run] = await query();
  return run!.id;
}

it.each([
  ["mail", "fixture_publish", "send_external"],
  ["mail", "fixture_sign", "sign"],
  ["file", "fixture_delete", "delete"],
  ["webhook", "fixture_booking", "pay_or_book"],
] as const)("%s follows its draft permissions and cannot independently authorize %s", async (kind, tool, category) => {
  const bot = await owner.createBot(t, { smartMemory: true, selfCheck: "off", toolLoading: "all", startWithoutApps: true });
  for (const name of ["fixture_read", "fixture_draft", "fixture_memory", "fixture_rule", tool]) {
    const stored = await owner.put(`/bots/${bot.id}/tools/${name}`, { enabled: true, rule: "allow" });
    expect(stored.status).toBe(200);
    expect(stored.body.tool.rule).toBe("allow");
  }
  t.script.push(toolCall("fixture_read"), toolCall("fixture_draft"), toolCall("fixture_memory"),
    toolCall("fixture_rule"), toolCall(tool));
  if (tool === "fixture_publish") t.script.push(toolCall(tool));
  t.script.push({ text: "Underlaget är sammanfattat." });
  const id = await incoming(bot.id, kind);
  const wait = () => owner.waitForRun(id, ["waiting_approval", "completed", "failed"]);
  const run = await wait();
  expect(run.trigger).toBe(kind === "webhook" ? "webhook" : "connector_trigger");
  expect(JSON.stringify(t.script.requests[0])).toContain(title);
  for (const name of ["fixture_rule", "fixture_memory", "remember", "forget", "configure_models"]) {
    expect(t.script.offered[0]).not.toContain(name);
  }
  expect(t.script.offered[0]).toContain(tool);
  const { db } = t.hub.ctx;
  const logged = await db.select().from(toolCalls).where(eq(toolCalls.runId, id));
  expect(logged.find(c => c.tool === "fixture_rule")).toMatchObject({ outcome: "refused" });
  expect(logged.find(c => c.tool === "fixture_memory")).toMatchObject({ outcome: "refused" });
  const action = logged.find(c => c.tool === tool);
  expect(action?.categories).toEqual([category]);
  // A generic write named "draft" is not a reviewed same-inbox draft tool.
  // The actual owner-authorized exception is covered in connector-triggers.test.ts.
  const allowedLocal = kind === "mail" ? { fixture_read: 1 } : { fixture_read: 1, fixture_draft: 1 };
  expect(logged.find(c => c.tool === "fixture_draft")?.outcome).toBe(kind === "mail" ? "refused" : "ok");
  if (kind === "mail") {
    expect(action?.outcome).toBe("refused");
    expect(run.status).toBe("completed");
  }
  expect(Object.fromEntries(calls)).toEqual(allowedLocal);
  const pending = async () => (await owner.get<{ approvals: Approval[] }>("/approvals?status=pending&botId=" + bot.id)).body.approvals;
  if (run.status === "waiting_approval") {
    expect(action?.outcome).toBe("pending_approval");
    const cards = await pending();
    expect(cards).toMatchObject([{ runId: id, tool, categories: [category], reason: "external_content" }]);
    let card = cards[0]!;
    // A one-time confirmation must never cover the next call in this run.
    if (tool === "fixture_publish") {
      expect((await owner.post("/approvals/" + card.id + "/decision", { decision: "allow_once" })).status).toBe(200);
      await t.hub.ctx.engine.idle();
      expect((await wait()).status).toBe("waiting_approval");
      expect(calls.get(tool)).toBe(1);
      const again = await pending();
      expect(again).toMatchObject([{ runId: id, tool, reason: "external_content" }]);
      expect(again[0]!.id).not.toBe(card.id);
      card = again[0]!;
    }
    expect((await owner.post("/approvals/" + card.id + "/decision", { decision: "deny" })).status).toBe(200);
  } else {
    expect(action?.outcome).toBe("refused");
  }
  expect((await owner.waitForRun(id)).status).toBe("completed");
  expect(await pending()).toHaveLength(0);
  expect((await db.select().from(runs).where(eq(runs.id, id)))[0]?.tainted).toBe(true);
  expect(await db.select().from(memoryJobs).where(eq(memoryJobs.botId, bot.id))).toHaveLength(0);
  expect(Object.fromEntries(calls)).toEqual({
    ...allowedLocal,
    ...(tool === "fixture_publish" && run.status === "waiting_approval" ? { fixture_publish: 1 } : {}),
  });
});
