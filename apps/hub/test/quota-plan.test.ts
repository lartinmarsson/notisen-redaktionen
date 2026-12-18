import { expect, it, vi } from "vitest";
import { nextQuotaReview, preferReserve, quotaDecision, QuotaPlanner } from "../src/engine/quota-plan.js";
import type { ModelQuota } from "../src/services/model-quota.js";

const now = Date.parse("2026-12-18T08:10:00Z");
const hour = 3600_000;
const iso = (ms: number) => new Date(ms).toISOString();
function quota(short = 0, long = 31, days = 6): ModelQuota {
  return { measuredAt: iso(now - 4 * 60_000), accounts: [
    { provider: "codex", slot: 1, fiveHour: { remaining: short, resetAt: iso(now + hour / 4) },
      week: { remaining: long, resetAt: iso(now + days * 24 * hour) } },
    ...[90, 84].map((remaining, index) => ({ provider: "claude" as const, slot: index + 1,
      fiveHour: { remaining: 91, resetAt: iso(now + 2 * hour) },
      week: { remaining, resetAt: iso(now + (5 - index) * 24 * hour) } })),
  ] };
}

it("keeps the fixed Stockholm checks across midnight, DST and year boundaries", () => {
  for (const [from, to] of [
    ["2026-12-18T04:59:59Z", "2026-12-18T05:00:00Z"],
    ["2026-12-18T05:00:00Z", "2026-12-18T10:00:00Z"],
    ["2026-12-18T10:00:00Z", "2026-12-18T15:00:00Z"],
    ["2026-12-18T15:00:00Z", "2026-12-18T20:00:00Z"],
    ["2026-12-31T20:01:00Z", "2027-01-01T05:00:00Z"],
    ["2026-03-28T20:01:00Z", "2026-03-29T04:00:00Z"],
    ["2026-10-24T19:01:00Z", "2026-10-25T05:00:00Z"],
  ] as const) expect(nextQuotaReview(Date.parse(from))).toBe(Date.parse(to));
});

it("compares weekly headroom with time left and never splices two different Claude slots", () => {
  expect(quotaDecision(quota(), now).reason).toBe("week");
  expect(quotaDecision(quota(90, 31, 1), now).reason).toBe("normal");
  expect(quotaDecision(quota(10, 90), now).reason).toBe("fiveHour");
  expect(quotaDecision(quota(80, 10), now).reason).toBe("protect");
  const mixed = quota();
  mixed.accounts[1]!.week!.remaining = 0;
  expect(quotaDecision(mixed, now).reason).toBe("week");
  mixed.accounts[2]!.fiveHour!.remaining = 0;
  expect(quotaDecision(mixed, now).reason).toBe("reserve");
  mixed.accounts[0]!.week!.resetAt = iso(now);
  expect(quotaDecision(mixed, now).reason).toBe("unknown");
  expect(quotaDecision(quota(), now + hour).reason).toBe("unknown");
  expect(quotaDecision(undefined, now).reason).toBe("unknown");
});

it("coalesces reads, preserves weekly savings past short reset, resumes normal on reset and retries missing data", async () => {
  const read = vi.fn(async (_dir: string, _time?: number): Promise<ModelQuota | undefined> => quota());
  const planner = new QuotaPlanner(read);
  await Promise.all(Array.from({ length: 200 }, () => planner.refresh(".", now)));
  expect(planner.current(now + hour)?.reason).toBe("week");
  await planner.refresh(".", now + hour);
  expect(read).toHaveBeenCalledTimes(1);
  const next = nextQuotaReview(now);
  await planner.refresh(".", next);
  expect(planner.current(next)?.reason).toBe("unknown");
  const retry = next + 600_000;
  const q = quota(8, 99);
  q.measuredAt = iso(retry);
  q.accounts[0]!.fiveHour!.resetAt = iso(retry + hour);
  q.accounts[1]!.fiveHour!.resetAt = iso(retry + hour);
  read.mockResolvedValue(q);
  await planner.refresh(".", retry);
  expect(planner.current(retry)?.reason).toBe("fiveHour");
  expect(planner.current(retry + hour)?.reason).toBe("normal");
  const fresh = new QuotaPlanner(async () => quota(70, 5, 0.02));
  await fresh.refresh(".", now);
  expect(fresh.current(now + hour)?.reason).toBe("normal");
});

it("protects chat, urgent work, heavy reviews and model locks", () => {
  const plan = { reason: "week", checkedAt: iso(now), nextCheckAt: iso(now + hour) } as const;
  const run = { trigger: "routine", requestedModelId: null, requestedTier: null, important: false, manual: false } as const;
  const bot = { lockedModelId: null, lockedTier: null };
  const choice = { modelId: "test", tier: "standard", note: "", reason: "default" } as const;
  for (const trigger of ["routine", "webhook", "scan", "handoff", "brief"] as const)
    expect(preferReserve(plan, { ...run, trigger }, bot, choice)).toBe(true);
  for (const override of [{ trigger: "message" }, { important: true }, { manual: true }, { requestedModelId: "m" }] as const)
    expect(preferReserve(plan, { ...run, ...override }, bot, choice)).toBe(false);
  expect(preferReserve(plan, run, { ...bot, lockedModelId: "m" }, choice)).toBe(false);
  expect(preferReserve(plan, run, bot, { ...choice, tier: "heavy" })).toBe(false);
  expect(preferReserve({ ...plan, reason: "protect" }, { ...run, trigger: "exchange" }, bot, choice)).toBe(true);
});
