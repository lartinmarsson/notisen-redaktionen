import { randomUUID } from "node:crypto";
import { type Bot, BotMetricsResponseSchema, RunDetailResponseSchema } from "@redaktionen/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { approvals, runs } from "../src/db/schema.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

let t: TestHub;
let owner: Client;
let admin: Client;

beforeAll(async () => {
  t = await startHub();
  owner = await t.login("Fredrik");
  admin = await t.login("Martin");
});
afterAll(() => t.close());

function card(bot: Bot, runId: string, createdAt: Date, decidedAt: Date | null): typeof approvals.$inferInsert {
  return {
    id: randomUUID(), botId: bot.id, threadId: bot.threadId, ownerId: owner.user.id, runId,
    tool: "web_fetch", toolCallId: randomUUID(), categories: [], summary: "Private approval summary",
    arguments: { url: "https://example.test/private" }, status: decidedAt ? "allowed_once" : "pending",
    createdAt, decidedAt, expiresAt: new Date(Date.now() + 3600_000),
  };
}

describe("performance in the owner's detail views", () => {
  it("only exposes timestamps for this run, including the open card, and keeps them out of the chat list", async () => {
    const bot = await owner.createBot(t);
    const { db } = t.hub.ctx;
    const start = Date.now() - 60_000;
    const at = (seconds: number) => new Date(start + seconds * 1000);
    const row = { botId: bot.id, threadId: bot.threadId, trigger: "message" as const };
    const id = randomUUID(), otherId = randomUUID();
    await db.insert(runs).values([
      { ...row, id: otherId, status: "completed", createdAt: at(0), startedAt: at(0), endedAt: at(7) },
      { ...row, id, status: "waiting_approval", createdAt: at(10), startedAt: at(10) },
    ]);
    const done = card(bot, id, at(11), at(16));
    const open = card(bot, id, at(21), null);
    await db.insert(approvals).values([done, open, card(bot, otherId, at(1), at(4))]);

    const res = await owner.get(`/runs/${id}`);
    expect(res.status).toBe(200);
    const detail = RunDetailResponseSchema.parse(res.body);
    expect(detail.approvalTimes).toHaveLength(2);
    // Check the raw response too. Schema parsing would silently drop any leaked card fields.
    expect(res.body.approvalTimes).toEqual(expect.arrayContaining([
      { id: done.id, createdAt: at(11).toISOString(), decidedAt: at(16).toISOString() },
      { id: open.id, createdAt: at(21).toISOString(), decidedAt: null },
    ]));
    const list = await owner.get(`/bots/${bot.id}/runs?summary=1`);
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain("approvalTimes");
    expect((await admin.get(`/runs/${id}`)).status).toBe(404);
    expect((await admin.get(`/bots/${bot.id}/metrics`)).status).toBe(403);
  });

  it("clips and merges waits per task, orders durations for median and P90, and ignores non-tasks", async () => {
    const bot = await owner.createBot(t);
    const { db } = t.hub.ctx;
    const metrics = async (days: number) => {
      const res = await owner.get(`/bots/${bot.id}/metrics?days=${days}`);
      expect(res.status).toBe(200);
      return BotMetricsResponseSchema.parse(res.body).metrics.performance;
    };
    expect(await metrics(7)).toBeUndefined();
    const start = Date.now() - 180_000;
    const at = (ms: number) => new Date(start + ms);
    const base = {
      botId: bot.id, threadId: bot.threadId, trigger: "message" as const, status: "completed" as const,
      createdAt: at(0), startedAt: at(0), endedAt: at(60_000), tokensIn: 100, tokensOut: 25,
    };
    const tasks = [10, 5, 7, 1, 2, 3, 4, 6, 8, 9].map((s, i) => ({
      ...base, id: randomUUID(), createdAt: at(i * 10_000), startedAt: at(i * 10_000), endedAt: at(i * 10_000 + s * 1000),
    }));
    const old = -8 * 86400_000;
    const scanId = randomUUID();
    await db.insert(runs).values([
      ...tasks,
      { ...base, createdAt: at(old), startedAt: at(old), endedAt: at(old + 60_000) },
      { ...base, id: scanId, trigger: "scan" },
      { ...base, trigger: "group_routing" },
      { ...base, trigger: "reflection" },
      { ...base, trigger: "brief" },
      { ...base, status: "failed" },
      { ...base, status: "stopped", stopKind: "user" },
      { ...base, startedAt: null },
      { ...base, endedAt: null },
      { ...base, endedAt: at(-1) },
    ]);
    const first = tasks[0]!.id;
    await db.insert(approvals).values([
      card(bot, first, at(3500), at(5500)),
      card(bot, first, at(2000), at(3500)),
      card(bot, first, at(1000), at(4000)),
      card(bot, first, at(9500), at(12_500)),
      card(bot, tasks[1]!.id, at(9500), at(10_500)),
      card(bot, scanId, at(0), at(60_000)),
    ]);
    // First task waits [1000, 5500) and [9500, 10000), second waits [10000, 10500).
    expect(await metrics(7)).toEqual({
      completed: 10, totalMs: 55_000, medianMs: 5500, p90Ms: 9000,
      approvalMs: 5500, approvals: 5, tokensIn: 1000, tokensOut: 250,
    });
    expect(await metrics(30)).toMatchObject({ completed: 11, totalMs: 115_000, medianMs: 6000, p90Ms: 10_000 });
  });
});
