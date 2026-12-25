import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { AppContext } from "../src/context.js";
import { registerAdminRoutes } from "../src/routes/admin.js";
import { readModelQuota } from "../src/services/model-quota.js";
import type { UserRow } from "../src/services/serialize.js";

const measuredAt = "2026-12-16T08:30:00.000Z";
const now = Date.parse(measuredAt);
const fiveHour = { remaining: 0, resetAt: "2026-12-16T09:00:00+00:00" };
const account = { provider: "codex", slot: 1, fiveHour, week: null };
const quota = {
  measuredAt,
  accounts: [
    account,
    { provider: "claude", slot: 1, fiveHour: null, week: { remaining: 45.5, resetAt: null } },
    { ...account, slot: 2, fiveHour: { remaining: 100, resetAt: null } },
  ],
};
let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "stringer-quota-"));
  file = path.join(dir, "cli-proxy-quota.json");
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

it("keeps unknown windows distinct from exhausted ones, and uses the measurement time rather than file mtime", async () => {
  await writeFile(file, JSON.stringify(quota));
  expect(await readModelQuota(dir, now)).toEqual(quota);
  expect(await readModelQuota(dir, now + 7_200_000)).toEqual(quota);
  expect(await readModelQuota(dir, now + 7_200_001)).toBeUndefined();
  expect(await readModelQuota(dir, now - 1)).toBeUndefined();
});

it("only accepts a complete regular file of at most 32 KiB", async () => {
  expect(await readModelQuota(dir, now)).toBeUndefined();
  const atLimit = JSON.stringify(quota).padEnd(32 * 1024);
  await writeFile(file, atLimit);
  expect(await readModelQuota(dir, now)).toEqual(quota);
  await writeFile(file, atLimit + " ");
  expect(await readModelQuota(dir, now)).toBeUndefined();
  await writeFile(file, '{"measuredAt":');
  expect(await readModelQuota(dir, now)).toBeUndefined();
  await rm(file);
  await mkdir(file);
  expect(await readModelQuota(dir, now)).toBeUndefined();
});

it("refuses a symbolic link even to a valid quota file", async context => {
  const target = path.join(dir, "target.json");
  await writeFile(target, JSON.stringify(quota));
  try {
    await symlink(target, file, "file");
  } catch (error) {
    if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM") {
      return context.skip("This Windows account cannot create file symlinks");
    }
    throw error;
  }
  expect(await readModelQuota(dir, now)).toBeUndefined();
});

it.each([
  { reason: "extra top-level data", value: { ...quota, metadata: {} } },
  { reason: "non-UTC measurement", value: { ...quota, measuredAt: "2026-12-16T09:30:00+01:00" } },
  { reason: "invalid date", value: { ...quota, measuredAt: "2026-02-31T12:00:00Z" } },
  { reason: "duplicate slots", value: { measuredAt, accounts: [account, account] } },
  { reason: "nonconsecutive slots", value: { measuredAt, accounts: [{ ...account, slot: 2 }] } },
])("omits a malformed snapshot ($reason)", async ({ value }) => {
  await writeFile(file, JSON.stringify(value));
  expect(await readModelQuota(dir, now)).toBeUndefined();
});

it.each([
  { provider: "other" }, { slot: 0 }, { slot: 1.5 }, { email: "example@example.test" }, { week: undefined },
  { fiveHour: { ...fiveHour, remaining: -1 } }, { fiveHour: { ...fiveHour, remaining: 101 } },
  { fiveHour: { ...fiveHour, remaining: "42" } }, { fiveHour: { ...fiveHour, resetAt: "tomorrow" } },
  { fiveHour: { ...fiveHour, extra: true } },
])("rejects the whole snapshot when an account has invalid or unexpected fields %j", async fields => {
  await writeFile(file, JSON.stringify({ measuredAt, accounts: [{ ...account, ...fields }] }));
  expect(await readModelQuota(dir, now)).toBeUndefined();
});

it("returns only current sanitized quota to admins and always preserves cooldowns on file errors", async () => {
  const app = Fastify();
  const url = "/admin/model-cooldowns";
  const cooldowns = [{ modelId: "example", until: "2026-12-16T10:00:00Z" }];
  const fresh = { ...quota, measuredAt: new Date().toISOString() };
  let user: UserRow | null = null;
  app.decorateRequest("user", null);
  app.addHook("onRequest", async req => { req.user = user; });
  registerAdminRoutes(app, { config: { dataDir: dir }, engine: {
    modelCooldowns: () => cooldowns, modelQuotaPlan: () => undefined,
  } } as unknown as AppContext);
  try {
    await writeFile(file, JSON.stringify(fresh));
    expect((await app.inject({ url })).statusCode).toBe(401);
    user = { role: "member" } as UserRow;
    expect((await app.inject({ url })).statusCode).toBe(403);
    user = { role: "admin" } as UserRow;
    const response = await app.inject({ url });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toEqual({ cooldowns, quota: fresh });
    await writeFile(file, JSON.stringify({ ...fresh, unexpected: "private" }));
    expect((await app.inject({ url })).json()).toEqual({ cooldowns });
    await rm(file);
    expect((await app.inject({ url })).json()).toEqual({ cooldowns });
  } finally {
    await app.close();
  }
});
