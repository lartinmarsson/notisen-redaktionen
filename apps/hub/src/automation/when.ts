import { stockholmParts, stockholmTime } from "./schedule.js";

/**
 * One point in time written in Swedish, in Swedish time (Europe/Stockholm), for schedule_followup:
 * "om 14 dagar", "om 2 timmar", "i morgon 09:00", "2026-12-28 10:00", "måndag 8:00", "28 december kl 10",
 * "kl 15". A day without a time means 09:00. A time of day alone that has passed today means tomorrow.
 */

export type WhenResult = { ok: true; at: Date } | { ok: false; reason: string };

export const WHEN_EXAMPLES = '"om 14 dagar", "om 2 timmar", "i morgon 09:00", "måndag 8:00", "28 december kl 10" eller "2026-12-28 10:00"';

const DEFAULT_TIME: [number, number] = [9, 0];

const NUMBER_WORDS: Record<string, number> = {
  en: 1,
  ett: 1,
  två: 2,
  tre: 3,
  fyra: 4,
  fem: 5,
  sex: 6,
  sju: 7,
  åtta: 8,
  nio: 9,
  tio: 10,
  elva: 11,
  tolv: 12,
  fjorton: 14,
  femton: 15,
  tjugo: 20,
  trettio: 30,
};

const MONTHS: [number, string][] = [
  [1, "jan(?:uari)?"],
  [2, "feb(?:ruari)?"],
  [3, "mar(?:s)?"],
  [4, "apr(?:il)?"],
  [5, "maj"],
  [6, "jun(?:i)?"],
  [7, "jul(?:i)?"],
  [8, "aug(?:usti)?"],
  [9, "sep(?:t(?:ember)?)?"],
  [10, "okt(?:ober)?"],
  [11, "nov(?:ember)?"],
  [12, "dec(?:ember)?"],
];

const DAYS: [number, string][] = [
  [1, "mån(?:dag(?:en)?)?"],
  [2, "tis(?:dag(?:en)?)?"],
  [3, "ons(?:dag(?:en)?)?"],
  [4, "tors?(?:dag(?:en)?)?"],
  [5, "fre(?:dag(?:en)?)?"],
  [6, "lör(?:dag(?:en)?)?"],
  [7, "sön(?:dag(?:en)?)?"],
];

/** An optional "kl"/"klockan" and a time: "9", "09:00", "9.30". Two groups: hour, minute. */
const TIME = String.raw`(?:(?:kl\.?|klockan)\s*)?(\d{1,2})(?:[.:](\d{2}))?`;
/** The same, but the "kl" or the minutes are required (a bare number is not a time). */
const STRICT_TIME = String.raw`(?:(?:kl\.?|klockan)\s*(\d{1,2})(?:[.:](\d{2}))?|(\d{1,2})[.:](\d{2}))`;

function time(h: string | undefined, m: string | undefined): [number, number] | string | null {
  if (h === undefined) return null;
  const hour = Number(h);
  const minute = Number(m ?? 0);
  if (hour > 23 || minute > 59) return `Klockslaget ${h}:${m ?? "00"} finns inte.`;
  return [hour, minute];
}

function addDays(year: number, month: number, day: number, n: number): { year: number; month: number; day: number } {
  const d = new Date(Date.UTC(year, month - 1, day + n));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

function addMonths(year: number, month: number, day: number, n: number): { year: number; month: number; day: number } {
  const m0 = month - 1 + n;
  const y = year + Math.floor(m0 / 12);
  const m = (m0 % 12) + 1;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { year: y, month: m, day: Math.min(day, last) };
}

function count(word: string): number {
  return /^\d+$/.test(word) ? Number(word) : (NUMBER_WORDS[word] ?? NaN);
}

const ok = (at: Date): WhenResult => ({ ok: true, at });
const fail = (reason: string): WhenResult => ({ ok: false, reason });

/** `now` is the hub's clock. The result is not checked against any limits here. */
export function parseWhen(input: string, now: Date): WhenResult {
  const s = input
    .trim()
    .toLocaleLowerCase("sv")
    .replace(/[.!]+$/, "")
    .replace(/\s+/g, " ");
  if (!s) return fail("Ange när.");
  const today = stockholmParts(now);
  const at = (d: { year: number; month: number; day: number }, t: [number, number]) => stockholmTime(d.year, d.month, d.day, t[0], t[1]);
  let m: RegExpExecArray | null;

  // An instant with a zone: "2026-12-28T09:00:00Z", "2026-12-28T10:00+01:00".
  if (/^\d{4}-\d{2}-\d{2}t\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:z|[+-]\d{2}:?\d{2})$/.test(s)) {
    const d = new Date(input.trim());
    return Number.isNaN(d.getTime()) ? fail(`Datumet "${input.trim()}" finns inte.`) : ok(d);
  }

  // A date in Swedish time: "2026-12-28", "2026-12-28 10:00", "2026-12-28T10:00", "2026-12-28 kl 10".
  if ((m = new RegExp(`^(\\d{4})-(\\d{1,2})-(\\d{1,2})(?:(?:t|\\s+)${TIME})?$`).exec(s))) {
    const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const d = new Date(Date.UTC(year, month - 1, day));
    if (d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return fail(`Datumet ${m[1]}-${m[2]}-${m[3]} finns inte.`);
    const t = time(m[4], m[5]);
    if (typeof t === "string") return fail(t);
    return ok(at({ year, month, day }, t ?? DEFAULT_TIME));
  }

  // "om 14 dagar", "om två veckor kl 10", "om 2 timmar", "om 30 minuter", "om en månad", "om en kvart".
  if ((m = /^om (?:en )?(kvart|halvtimme)$/.exec(s))) {
    return ok(new Date(now.getTime() + (m[1] === "kvart" ? 15 : 30) * 60_000));
  }
  if ((m = new RegExp(`^om (\\d+|[a-zåäö]+) (minut(?:er)?|min|timme|timmar|tim|h|dag(?:ar)?|dygn|vecka|veckor|månad(?:er)?)(?: ${TIME})?$`).exec(s))) {
    const n = count(m[1]!);
    if (!Number.isFinite(n) || n <= 0) return fail(`Jag förstår inte "${m[1]}" som ett antal.`);
    const unit = m[2]!;
    const t = time(m[3], m[4]);
    if (typeof t === "string") return fail(t);
    if (/^(?:min|tim|h)/.test(unit)) {
      if (t) return fail("Ett klockslag går inte att kombinera med minuter eller timmar.");
      return ok(new Date(now.getTime() + n * (unit.startsWith("m") ? 1 : 60) * 60_000));
    }
    const day = unit.startsWith("månad")
      ? addMonths(today.year, today.month, today.day, n)
      : addDays(today.year, today.month, today.day, unit.startsWith("v") ? n * 7 : n);
    return ok(at(day, t ?? DEFAULT_TIME));
  }

  // "i dag kl 15", "i morgon", "i morgon 9", "imorgon kl 09:00", "i övermorgon".
  if ((m = new RegExp(`^(i ?dag|i ?morgon|i ?övermorgon)(?: ${TIME})?$`).exec(s))) {
    const word = m[1]!.replace(" ", "");
    const t = time(m[2], m[3]);
    if (typeof t === "string") return fail(t);
    if (word === "idag" && !t) return fail('Ange ett klockslag, till exempel "i dag kl 15".');
    const day = addDays(today.year, today.month, today.day, word === "idag" ? 0 : word === "imorgon" ? 1 : 2);
    return ok(at(day, t ?? DEFAULT_TIME));
  }

  // "måndag 8:00", "på fredag", "nästa tisdag kl 10".
  const dayAlt = DAYS.map(([, p]) => `(?:${p})`).join("|");
  if ((m = new RegExp(`^(?:på |nästa )?(${dayAlt})(?: ${TIME})?$`).exec(s))) {
    const weekday = DAYS.find(([, p]) => new RegExp(`^(?:${p})$`).test(m![1]!))![0];
    const t = time(m[2], m[3]);
    if (typeof t === "string") return fail(t);
    const next = s.startsWith("nästa ");
    for (let i = next ? 1 : 0; i <= 7; i++) {
      if (((today.weekday - 1 + i) % 7) + 1 !== weekday) continue;
      const candidate = at(addDays(today.year, today.month, today.day, i), t ?? DEFAULT_TIME);
      if (candidate.getTime() > now.getTime()) return ok(candidate);
    }
    return ok(at(addDays(today.year, today.month, today.day, 7), t ?? DEFAULT_TIME));
  }

  // "28 december", "28 dec 2026 kl 10", "den 3 januari 14:00".
  const monthAlt = MONTHS.map(([, p]) => `(?:${p})`).join("|");
  if ((m = new RegExp(`^(?:den )?(\\d{1,2})(?::?[ae])? (${monthAlt})(?: (\\d{4}))?(?: ${TIME})?$`).exec(s))) {
    const day = Number(m[1]);
    const month = MONTHS.find(([, p]) => new RegExp(`^(?:${p})$`).test(m![2]!))![0];
    const t = time(m[4], m[5]);
    if (typeof t === "string") return fail(t);
    const check = (year: number) => {
      const d = new Date(Date.UTC(year, month - 1, day));
      return d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
    };
    if (m[3]) {
      const year = Number(m[3]);
      if (!check(year)) return fail(`Datumet ${day} ${m[2]} ${year} finns inte.`);
      return ok(at({ year, month, day }, t ?? DEFAULT_TIME));
    }
    for (const year of [today.year, today.year + 1]) {
      if (!check(year)) continue;
      const candidate = at({ year, month, day }, t ?? DEFAULT_TIME);
      if (candidate.getTime() > now.getTime()) return ok(candidate);
    }
    return fail(`Datumet ${day} ${m[2]} finns inte.`);
  }

  // A time of day alone: "kl 15", "15:30" — today, or tomorrow when it has passed.
  if ((m = new RegExp(`^${STRICT_TIME}$`).exec(s))) {
    const t = time(m[1] ?? m[3], m[2] ?? m[4]);
    if (typeof t === "string") return fail(t);
    const todayAt = at(today, t!);
    return ok(todayAt.getTime() > now.getTime() ? todayAt : at(addDays(today.year, today.month, today.day, 1), t!));
  }

  return fail(`Jag förstår inte tiden "${input.trim()}". Skriv till exempel ${WHEN_EXAMPLES}.`);
}
