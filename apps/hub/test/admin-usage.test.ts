import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import Fastify from "fastify";
import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { AppContext } from "../src/context.js";
import { bots, messages, runs, threads, users } from "../src/db/schema.js";
import { registerAdminRoutes } from "../src/routes/admin.js";
import type { UserRow } from "../src/services/serialize.js";
import { TEST_DATABASE_URL } from "./support/env.js";

// Keep the fixture in one rolled-back transaction. Fastify injects requests in process.
const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
const app = Fastify();
const now = new Date("2024-04-02T22:15:00Z"); // April 3, 00:15 in Stockholm, just after the DST switch.
const primary = randomUUID(), second = randomUUID(), idle = randomUUID();
const today = "2024-04-02T22:00:00.000Z";
const week = "2024-03-27T23:00:00.000Z";
const month = "2024-03-04T23:00:00.000Z";
const previous = (iso: string) => new Date(Date.parse(iso) - 1);
let user: UserRow | null;
let admin: UserRow;
let member: UserRow;

beforeAll(async () => {
  await client.connect();
  await client.query("BEGIN");
  const db = drizzle(client);
  const [a, b] = await db.insert(users).values([
    { email: randomUUID() + "@example.test", role: "admin", name: "Usage admin" },
    { email: randomUUID() + "@example.test", role: "member", name: "Usage member" },
  ]).returning();
  admin = a!;
  member = b!;
  const avatar = { kind: "initial", initial: "R", color: "#003344" } as const;
  await db.insert(bots).values([
    { id: primary, name: "Reporter", ownerId: member.id, avatar, instructions: "Private instructions" },
    { id: second, name: "Reporter", ownerId: admin.id, avatar, archived: true },
    { id: idle, name: "Idle", ownerId: member.id, avatar },
  ]);
  const threadId = randomUUID();
  await db.insert(threads).values({ id: threadId, type: "private" });
  const base = { botId: primary, threadId, trigger: "message", status: "completed", tokensIn: 100, tokensOut: 20, costUsd: 0.000123 } as const;
  await db.insert(runs).values([
    { ...base, createdAt: new Date(today), fallbackFromModelName: "Original model", checkCostUsd: 0.00001 },
    { ...base, createdAt: now, status: "failed", error: "Private error", costUsd: 0.0002 },
    { ...base, createdAt: previous(today), trigger: "scan" },
    { ...base, createdAt: new Date(week), status: "stopped", fallbackFromModelName: "Original model" },
    { ...base, createdAt: previous(week), trigger: "routine" },
    { ...base, createdAt: new Date(month) },
    { ...base, createdAt: previous(month) },
    { ...base, createdAt: new Date(now.getTime() + 1) },
    { ...base, createdAt: now, botId: second, tokensIn: 8, tokensOut: 2, costUsd: 0 },
    { botId: idle, threadId, trigger: "message", status: "queued", createdAt: now },
  ]);
  await db.insert(messages).values({ threadId, senderType: "user", senderUserId: member.id, text: "Private message" });
  app.decorateRequest("user", null);
  app.addHook("onRequest", async req => { req.user = user; });
  registerAdminRoutes(app, { db, clock: { now: () => now } } as unknown as AppContext);
});

afterAll(async () => {
  await app.close();
  try { await client.query("ROLLBACK"); } finally { await client.end(); }
});

it("requires an administrator before validating the period and refuses arbitrary ranges", async () => {
  user = null;
  expect((await app.inject({ url: "/admin/usage?days=7" })).statusCode).toBe(401);
  user = member;
  expect((await app.inject({ url: "/admin/usage?days=7" })).statusCode).toBe(403);
  user = admin;
  for (const query of ["days=0", "days=2", "days=365", "days=7&days=30", "days=7&include=messages"]) {
    expect((await app.inject({ url: "/admin/usage?" + query })).statusCode).toBe(400);
  }
});

it.each([
  { days: 1, since: today, count: 2, fallbacks: 1, costUsd: 0.000323 },
  { days: 7, since: week, count: 4, fallbacks: 2, costUsd: 0.000569 },
  { days: 30, since: month, count: 6, fallbacks: 2, costUsd: 0.000815 },
])("aggregates only run counters for the last $days Stockholm calendar days, including today", async ({ days, since, count, fallbacks, costUsd }) => {
  user = admin;
  const response = await app.inject({ url: "/admin/usage?days=" + days });
  expect(response.statusCode).toBe(200);
  expect(response.headers["cache-control"]).toBe("no-store");
  const body = response.json();
  const botIds = new Set<string>([primary, second, idle]);
  const ours = body.bots.filter((row: { botId: string }) => botIds.has(row.botId));
  expect({ ...body, bots: ours }).toEqual({ days, since, bots: [
    { botId: primary, name: "Reporter", runs: count, tokensIn: count * 100, tokensOut: count * 20, costUsd, fallbacks },
    { botId: second, name: "Reporter", runs: 1, tokensIn: 8, tokensOut: 2, costUsd: 0, fallbacks: 0 },
  ] });
  expect(response.body).not.toContain("Private");
});
