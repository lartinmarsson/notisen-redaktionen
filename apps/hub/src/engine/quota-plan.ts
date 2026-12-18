import { QUOTA_REVIEW_HOURS, type ModelQuotaPlan } from "@redaktionen/shared";
import { stockholmParts, stockholmTime } from "../automation/schedule.js";
import { readModelQuota, type ModelQuota } from "../services/model-quota.js";
import type { BotRow, RunRow } from "../services/serialize.js";
import type { TierChoice } from "./tiers.js";

const minute = 60_000;
const week = 7 * 24 * 60 * minute;

export function nextQuotaReview(now: number): number {
  const { year, month, day, hour } = stockholmParts(new Date(now));
  const next = QUOTA_REVIEW_HOURS.find(h => h > hour);
  return stockholmTime(year, month, day + (next === undefined ? 1 : 0), next ?? QUOTA_REVIEW_HOURS[0], 0).getTime();
}

// Each account must have headroom in BOTH windows. Separate accounts can have
// very different reset dates. Never add percentages or guess the proxy's slot.
function available(account: ModelQuota["accounts"][number], now: number) {
  const short = account.fiveHour, long = account.week;
  if (!short?.resetAt || !long?.resetAt) return;
  const shortEnd = Date.parse(short.resetAt), end = Date.parse(long.resetAt);
  if (!(shortEnd > now && end > now && end - now <= week + minute)) return;
  return { short: short.remaining, long: long.remaining, shortEnd, end,
    margin: long.remaining - (end - now) / week * 100 };
}

type Decision = { reason: ModelQuotaPlan["reason"]; until?: number };

export function quotaDecision(snapshot: ModelQuota | undefined, now: number): Decision {
  const age = now - Date.parse(snapshot?.measuredAt ?? "");
  if (!snapshot || !(age >= 0 && age < 40 * minute)) return { reason: "unknown" };
  const gpt = snapshot.accounts.filter(a => a.provider === "codex").map(a => available(a, now));
  const claude = snapshot.accounts.filter(a => a.provider === "claude").map(a => available(a, now)).filter(a => !!a);
  if (!gpt.length || gpt.some(a => !a) || !claude.length) return { reason: "unknown" };
  const slots = gpt.filter(a => !!a);
  // Allow a ten percentage point swing around an even weekly burn rate.
  const protect = slots.every(a => a.long <= 10);
  const save = slots.every(a => a.margin < -10 || a.long <= 10);
  const short = slots.every(a => a.short <= 10);
  if (!save && !short) return { reason: "normal" };
  if (!claude.some(a => a.short > 15 && a.long > 10 && a.margin >= -10)) return { reason: "reserve" };
  // A five-hour reset must not clear an independent weekly shortage.
  return save
    ? { reason: protect ? "protect" : "week", until: Math.min(...slots.map(a => a.end)) }
    : { reason: "fiveHour", until: Math.min(...slots.map(a => a.shortEnd)) };
}

/** One hub, one plan. The minute timer only checks the deadline. No provider
 * requests, no work per bot. Boot also covers missed reviews during downtime. */
export class QuotaPlanner {
  private plan?: ModelQuotaPlan;
  private until = 0;
  private pending?: Promise<void>;

  constructor(private readonly read = readModelQuota) {}

  refresh(dir: string, now: number): Promise<void> | undefined {
    if (this.plan && now < Date.parse(this.plan.nextCheckAt)) return;
    return this.pending ??= this.read(dir, now).then(snapshot => {
      const { reason, until } = quotaDecision(snapshot, now);
      const next = nextQuotaReview(now);
      // Missing/stale data means normal routing. Retry after the next local export.
      const retry = reason === "unknown" ? Math.min(next, now + 10 * minute) : next;
      this.plan = { reason, checkedAt: new Date(now).toISOString(), nextCheckAt: new Date(retry).toISOString() };
      this.until = until ?? next;
    }).finally(() => { this.pending = undefined; });
  }

  current(now: number): ModelQuotaPlan | undefined {
    if (!this.plan || now >= Date.parse(this.plan.nextCheckAt)) return;
    return now >= this.until ? { ...this.plan, reason: "normal" } : this.plan;
  }
}

const automated = new Set<RunRow["trigger"]>([
  "routine", "scan", "brief", "webhook", "handoff", "connector_trigger", "board_trigger", "reflection",
]);

export function preferReserve(plan: ModelQuotaPlan | undefined,
  run: Pick<RunRow, "trigger" | "important" | "manual" | "requestedModelId" | "requestedTier">,
  bot: Pick<BotRow, "lockedModelId" | "lockedTier">, choice: TierChoice): boolean {
  if (!plan || !["week", "protect", "fiveHour"].includes(plan.reason) || run.important || run.manual ||
      run.requestedModelId || bot.lockedModelId || bot.lockedTier || choice.tier === "heavy" ||
      (run.requestedTier && run.trigger !== "routine")) return false;
  // A routine's tier still uses only that tier's own approved pair.
  return automated.has(run.trigger) || (plan.reason === "protect" && run.trigger === "exchange");
}
