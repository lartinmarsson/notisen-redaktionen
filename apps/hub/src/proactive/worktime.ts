import type { RoutineSchedule, WorkHours } from "@redaktionen/shared";
import { DEFAULT_SCAN_SCHEDULE } from "@redaktionen/shared";
import { nextOccurrence, stockholmParts, stockholmTime } from "../automation/schedule.js";

/** P-10: Monday–Friday 07:00–19:00, Europe/Stockholm. */
export const DEFAULT_WORK_HOURS: WorkHours = { days: [1, 2, 3, 4, 5], from: "07:00", to: "19:00" };

export const workHoursOf = (u: { workHours: WorkHours | null }): WorkHours => u.workHours ?? DEFAULT_WORK_HOURS;

export const scanScheduleOf = (b: { scanSchedule: RoutineSchedule | null }): RoutineSchedule =>
  b.scanSchedule ?? { kind: "weekly", days: [...DEFAULT_SCAN_SCHEDULE.days], times: [...DEFAULT_SCAN_SCHEDULE.times] };

const pad = (n: number) => String(n).padStart(2, "0");

/** Inside the person's working hours at `now` (Swedish time)? */
export function inWorkHours(now: Date, wh: WorkHours): boolean {
  const p = stockholmParts(now);
  if (!wh.days.includes(p.weekday)) return false;
  const t = `${pad(p.hour)}:${pad(p.minute)}`;
  return t >= wh.from && t < wh.to;
}

/** The next time working hours start, strictly after `now` (the next working morning). */
export function nextWorkStart(now: Date, wh: WorkHours): Date {
  return nextOccurrence({ kind: "weekly", days: wh.days, times: [wh.from] }, now, now);
}

/** Midnight that starts the Stockholm day `now` is in. */
export function stockholmDayStart(now: Date): Date {
  const p = stockholmParts(now);
  return stockholmTime(p.year, p.month, p.day, 0, 0);
}

/** Midnight that starts the next Stockholm day. */
export function nextStockholmDay(now: Date): Date {
  const p = stockholmParts(now);
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
  return stockholmTime(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), 0, 0);
}
