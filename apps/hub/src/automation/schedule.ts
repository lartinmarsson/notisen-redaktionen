import type { RoutineSchedule } from "@redaktionen/shared";
import { STOCKHOLM } from "../lib/time.js";

/**
 * Routine schedules in Swedish time (Europe/Stockholm), with summer/winter time: a run at 15.00
 * is 13.00 UTC in summer and 14.00 UTC in winter. A time that does not exist on the night the
 * clocks go forward (02.30) runs an hour later; one that occurs twice (autumn) runs once.
 */

const partsFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: STOCKHOLM,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  weekday: "short",
});

const WEEKDAY: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

export interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** ISO weekday, 1 = Monday. */
  weekday: number;
}

export function stockholmParts(date: Date): LocalParts {
  const p = Object.fromEntries(partsFmt.formatToParts(date).map((x) => [x.type, x.value]));
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour),
    minute: Number(p.minute),
    second: Number(p.second),
    weekday: WEEKDAY[p.weekday!]!,
  };
}

/** Stockholm's offset from UTC at an instant, in minutes (60 or 120). */
function offsetMinutes(utcMs: number): number {
  const p = stockholmParts(new Date(utcMs));
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(utcMs / 1000) * 1000) / 60_000);
}

/** The instant a Stockholm wall-clock time happens (see the note above for the DST nights). */
export function stockholmTime(year: number, month: number, day: number, hour: number, minute: number): Date {
  const asUtc = Date.UTC(year, month - 1, day, hour, minute);
  const first = offsetMinutes(asUtc);
  let t = asUtc - first * 60_000;
  const second = offsetMinutes(t);
  if (second !== first) t = asUtc - second * 60_000;
  return new Date(t);
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function addDays(year: number, month: number, day: number, n: number): { year: number; month: number; day: number } {
  const d = new Date(Date.UTC(year, month - 1, day + n));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

const hm = (t: string): [number, number] => [Number(t.slice(0, 2)), Number(t.slice(3, 5))];

/** The first run strictly after `after`. `anchor`: where an interval counts from. */
export function nextOccurrence(schedule: RoutineSchedule, after: Date, anchor: Date): Date {
  if (schedule.kind === "interval") {
    const step = schedule.minutes * 60_000;
    const a = anchor.getTime();
    if (after.getTime() < a) return new Date(a + step);
    const k = Math.floor((after.getTime() - a) / step) + 1;
    return new Date(a + k * step);
  }
  const times = [...schedule.times].sort();
  const start = stockholmParts(after);
  if (schedule.kind === "weekly") {
    for (let i = 0; i <= 8; i++) {
      const d = addDays(start.year, start.month, start.day, i);
      const weekday = ((start.weekday - 1 + i) % 7) + 1;
      if (!schedule.days.includes(weekday)) continue;
      for (const t of times) {
        const at = stockholmTime(d.year, d.month, d.day, ...hm(t));
        if (at.getTime() > after.getTime()) return at;
      }
    }
  } else {
    for (let i = 0; i <= 13; i++) {
      const month0 = start.month - 1 + i;
      const year = start.year + Math.floor(month0 / 12);
      const month = (month0 % 12) + 1;
      const day = Math.min(schedule.day, daysInMonth(year, month));
      for (const t of times) {
        const at = stockholmTime(year, month, day, ...hm(t));
        if (at.getTime() > after.getTime()) return at;
      }
    }
  }
  throw new Error("no next occurrence");
}

export function nextRuns(schedule: RoutineSchedule, after: Date, anchor: Date, n = 3): Date[] {
  const out: Date[] = [];
  let t = after;
  for (let i = 0; i < n; i++) {
    t = nextOccurrence(schedule, t, anchor);
    out.push(t);
  }
  return out;
}

const DAY_NAMES = ["måndag", "tisdag", "onsdag", "torsdag", "fredag", "lördag", "söndag"];

function listSv(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} och ${items.at(-1)}`;
}

const clock = (t: string) => `kl. ${t.replace(":", ".")}`;

/** "Varje fredag kl. 15.00", "Vardagar kl. 08.00 och 16.00", "Var 30:e minut", "Den 1:a varje månad kl. 09.00". */
export function describeSchedule(s: RoutineSchedule): string {
  if (s.kind === "interval") {
    if (s.minutes % 60 === 0) {
      const h = s.minutes / 60;
      return h === 1 ? "Varje timme" : `Var ${h}:e timme`;
    }
    return s.minutes === 15 ? "Varje kvart" : `Var ${s.minutes}:e minut`;
  }
  const times = `${listSv([...s.times].sort().map(clock))}`;
  if (s.kind === "monthly") {
    const suffix = s.day === 1 || s.day === 2 || s.day === 21 || s.day === 22 || s.day === 31 ? "a" : "e";
    return `Den ${s.day}:${suffix} varje månad ${times}${s.day > 28 ? " (sista dagen i kortare månader)" : ""}`;
  }
  const days = [...new Set(s.days)].sort();
  let when: string;
  if (days.length === 7) when = "Varje dag";
  else if (days.join() === "1,2,3,4,5") when = "Vardagar";
  else if (days.join() === "6,7") when = "Helger";
  else if (days.length === 1) when = `Varje ${DAY_NAMES[days[0]! - 1]}`;
  else when = `${listSv(days.map((d) => DAY_NAMES[d - 1]! + "ar"))}`.replace(/^./, (c) => c.toUpperCase());
  return `${when} ${times}`;
}

/** Sorted, de-duplicated copy (stored form). */
export function normalizeSchedule(s: RoutineSchedule): RoutineSchedule {
  if (s.kind === "interval") return s;
  const times = [...new Set(s.times)].sort();
  if (s.kind === "monthly") return { ...s, times };
  return { kind: "weekly", days: [...new Set(s.days)].sort(), times };
}
