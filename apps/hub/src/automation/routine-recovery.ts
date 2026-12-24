import type { RoutineSchedule } from "@redaktionen/shared";
import { formatStockholm } from "../lib/time.js";
import { ProviderError } from "../providers/types.js";
import { nextOccurrence } from "./schedule.js";

const minute = 60_000;
const longDelay = "Längre försening. ";
export const ROUTINE_DELAY = "Tillfälligt modellfel · rutinen fortsätter";

export interface ModelDelay {
  reason: string;
  waitMs: number;
}

/** Classify the actual final provider failure after ordinary retries and fallback.
 * Do not turn arbitrary provider text, authorization or tool errors into a delay. */
export function temporaryModelError(error: unknown): ModelDelay | undefined {
  if (!(error instanceof ProviderError)) return;
  if (error.kind === "network") return { reason: "Modellen gick inte att nå.", waitMs: 0 };
  if (error.kind === "stream_cut") return { reason: "Anslutningen till modellen bröts.", waitMs: 0 };
  if ((error.kind !== "http" && error.kind !== "stream_error") || !error.status ||
      ![408, 429, 500, 502, 503, 504].includes(error.status)) return;
  const wait = error.retryAfterMs ?? 0;
  return {
    reason: error.status === 429 ? "Modellens anropsgräns nåddes (HTTP 429)." :
      `Modellleverantören svarade med HTTP ${error.status}.`,
    // Same upper bound on a malformed Retry-After as ModelCooldowns.
    waitMs: Number.isFinite(wait) && wait > 0 ? Math.min(wait, 7 * 86400_000) : 0,
  };
}

/** Wait for an existing slot, never queue a replay or move an owner's schedule
 * forward. A five-minute routine progresses through 5/10/20/40/60 minute gaps.
 * A success or any other outcome ends the streak. */
export function modelDelayPlan(
  schedule: RoutineSchedule, anchor: Date, scheduledFor: Date, now: Date, next: Date, delay: ModelDelay,
  history: readonly { statusLine: string | null; error: string | null }[],
) {
  let streak = 0;
  for (const previous of history) {
    if (previous.statusLine !== ROUTINE_DELAY) break;
    streak++;
  }
  const gap = streak ? Math.min(60, 5 * 2 ** streak) * minute : 0;
  const earliest = Math.max(now.valueOf() + 1, now.valueOf() + delay.waitMs, scheduledFor.valueOf() + gap);
  const nextRunAt = next.valueOf() >= earliest ? next : nextOccurrence(schedule, new Date(earliest - 1), anchor);
  const already = streak > 0 && !!history[0]?.error?.startsWith(longDelay);
  const alert = !already && (streak >= 2 || nextRunAt.valueOf() - now.valueOf() >= 30 * minute);
  const note = (already || alert ? longDelay : "") + delay.reason +
    " Rutinen fortsätter automatiskt " + formatStockholm(nextRunAt) + ".";
  return { nextRunAt, note, alert };
}
