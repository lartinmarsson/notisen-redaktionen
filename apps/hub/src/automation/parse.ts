import { ROUTINE_MIN_INTERVAL_MINUTES, type RoutineSchedule } from "@redaktionen/shared";
import { normalizeSchedule } from "./schedule.js";

/**
 * The hub's own parser for routines in plain Swedish (R-01), e.g.
 * "varje fredag 15.00: sammanställ veckans annonsintäkter", "vardagar kl 8 och 16: …",
 * "var 30:e minut: …", "den 1:a varje månad kl 9: …". The Lätt model is asked only when this fails.
 */

export type ParseResult =
  | { ok: true; schedule: RoutineSchedule; task: string; name: string }
  | {
      ok: false;
      /** Swedish reason. */
      reason: string;
      /** True when a model cannot help either (too short an interval, no task). */
      final: boolean;
      /** True when the text says nothing about when (no time, day or interval), or has a day but no time. */
      noTime?: boolean;
    };

// Swedish letters are not word characters for \b: our own boundaries.
const L = "a-zåäöé";
const B = `(?<![${L}0-9])`;
const E = `(?![${L}])`;

const NUMBER_WORDS: Record<string, number> = {
  ett: 1,
  en: 1,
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
  tretton: 13,
  fjorton: 14,
};
const ORDINAL_WORDS: Record<string, number> = {
  andra: 2,
  tredje: 3,
  fjärde: 4,
  femte: 5,
  sjätte: 6,
  sjunde: 7,
  åttonde: 8,
  nionde: 9,
  tionde: 10,
  elfte: 11,
  tolfte: 12,
  trettonde: 13,
  fjortonde: 14,
  femtonde: 15,
  tjugonde: 20,
  trettionde: 30,
  fyrtiofemte: 45,
};

const DAY_PATTERNS: [number, string][] = [
  [1, "mån(?:dag(?:ar|en|s)?)?"],
  [2, "tis(?:dag(?:ar|en|s)?)?"],
  [3, "ons(?:dag(?:ar|en|s)?)?"],
  [4, "tors?(?:dag(?:ar|en|s)?)?"],
  [5, "fre(?:dag(?:ar|en|s)?)?"],
  [6, "lör(?:dag(?:ar|en|s)?)?"],
  [7, "sön(?:dag(?:ar|en|s)?)?"],
];

/** Splits "schema: uppgift" at the first colon that is not part of a time ("15:00") or an ordinal ("30:e"). */
function splitAtColon(text: string): { when: string; task: string } | null {
  const re = /:(?!\d)(?![ae](?![a-zåäö]))/gi;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const when = text.slice(0, m.index).trim();
    const task = text.slice(m.index + 1).trim();
    if (when) return { when, task };
  }
  return null;
}

interface Found {
  days: Set<number>;
  times: string[];
  interval: number | null;
  monthDay: number | null;
  /** Spans of the text that described the schedule (removed to get the task when there is no colon). */
  spans: [number, number][];
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function scan(src: string): Found | { error: string } {
  const s = src.toLocaleLowerCase("sv");
  const f: Found = { days: new Set(), times: [], interval: null, monthDay: null, spans: [] };
  const take = (re: RegExp, fn: (m: RegExpExecArray) => void | string) => {
    re.lastIndex = 0;
    for (let m = re.exec(s); m; m = re.exec(s)) {
      const err = fn(m);
      if (typeof err === "string") return err;
      f.spans.push([m.index, m.index + m[0].length]);
    }
    return undefined;
  };
  const num = (x: string) => (/^\d+$/.test(x) ? Number(x) : (NUMBER_WORDS[x] ?? ORDINAL_WORDS[x] ?? NaN));

  // Don't let a fractional minute be read as a clock time ("0.30") or rounded by the fallback model.
  if (new RegExp(`${B}(?:var|varje)\\s+(?:-\\d+|\\d+[.,]\\d+)\\s*(?:minut(?:er|en)?|min)${E}`).test(s)) {
    return { error: "Ange ett helt antal minuter. Kortaste intervallet är en minut." };
  }
  // Intervals: "varje minut", "var tionde minut", "varje kvart", "varannan timme", "var tredje timme".
  let err = take(new RegExp(`${B}(?:var|varje)\\s+(\\d+|[${L}]+)(?::?[ae])?\\s*(minut(?:er|en)?|min|timm(?:en?|ar?)|tim|h)${E}`, "g"), (m) => {
    const n = num(m[1]!);
    if (!Number.isFinite(n)) return undefined;
    f.interval = /^(m)/.test(m[2]!) ? n : n * 60;
  });
  if (err) return { error: err };
  take(new RegExp(`${B}(?:varje|var|en gång i|en gång per)\\s+minut(?:en)?${E}`, "g"), () => void (f.interval = 1));
  take(new RegExp(`${B}(?:var|varje)\\s+kvart${E}`, "g"), () => void (f.interval = 15));
  take(new RegExp(`${B}(?:var|varje)\\s+halvtimm[ea]${E}`, "g"), () => void (f.interval = 30));
  take(new RegExp(`${B}(?:varje|en gång i|en gång per)\\s+timm(?:en?|a)${E}`, "g"), () => void (f.interval = 60));
  take(new RegExp(`${B}varannan\\s+(timm[ea]|minut)${E}`, "g"), (m) => void (f.interval = m[1] === "minut" ? 2 : 120));

  // Day of month: "den 1:a varje månad", "den 15 i varje månad", "varje månad den 25:e", "första dagen i månaden".
  take(
    new RegExp(`${B}den\\s+(\\d{1,2})(?::?[ae])?\\s+(?:i\\s+)?(?:varje|var|per|i)\\s+månad(?:en)?${E}`, "g"),
    (m) => void (f.monthDay = Number(m[1])),
  );
  take(new RegExp(`${B}(?:varje|var)\\s+månad\\s+den\\s+(\\d{1,2})(?::?[ae])?${E}`, "g"), (m) => void (f.monthDay = Number(m[1])));
  take(new RegExp(`${B}första\\s+dagen\\s+i\\s+(?:varje\\s+)?månad(?:en)?${E}`, "g"), () => void (f.monthDay = 1));
  take(new RegExp(`${B}sista\\s+dagen\\s+i\\s+(?:varje\\s+)?månad(?:en)?${E}`, "g"), () => void (f.monthDay = 31));
  take(new RegExp(`${B}(?:varje|var)\\s+månad${E}`, "g"), () => undefined);

  // Day groups.
  take(new RegExp(`${B}(?:varje dag|dagligen|alla dagar|varje morgon|varje kväll|varje eftermiddag|varje förmiddag)${E}`, "g"), () => {
    for (let d = 1; d <= 7; d++) f.days.add(d);
  });
  take(new RegExp(`${B}(?:varje\\s+|alla\\s+|på\\s+)?vardag(?:ar|en)?(?:ar)?${E}`, "g"), () => {
    for (let d = 1; d <= 5; d++) f.days.add(d);
  });
  take(new RegExp(`${B}(?:varje\\s+|alla\\s+|på\\s+)?helg(?:er|en|dagar)?${E}`, "g"), () => {
    f.days.add(6);
    f.days.add(7);
  });
  // Ranges: "måndag till torsdag", "mån–fre".
  const dayAlt = DAY_PATTERNS.map(([, p]) => `(?:${p})`).join("|");
  const dayOf = (word: string) => DAY_PATTERNS.find(([, p]) => new RegExp(`^(?:${p})$`).test(word))?.[0] ?? null;
  take(new RegExp(`${B}(${dayAlt})\\s*(?:-|–|—|till)\\s*(${dayAlt})${E}`, "g"), (m) => {
    const a = dayOf(m[1]!);
    const b = dayOf(m[2]!);
    if (!a || !b) return undefined;
    for (let d = a; ; d = (d % 7) + 1) {
      f.days.add(d);
      if (d === b) break;
    }
  });
  for (const [d, p] of DAY_PATTERNS) {
    // "mån" never matches "månad": the end boundary excludes letters.
    take(new RegExp(`${B}(?:varje\\s+|alla\\s+|på\\s+)?(?:${p})${E}`, "g"), () => void f.days.add(d));
  }

  // Times: "kl 15", "kl. 8.30", "klockan 15:00", "15.00", "08:30", "kl 7 och 16", "halv nio".
  const addTime = (h: number, min: number, pm: boolean) => {
    if (pm && h < 12) h += 12;
    if (h > 23 || min > 59) return `Tiden ${h}:${pad(min)} finns inte.`;
    f.times.push(`${pad(h)}:${pad(min)}`);
    return undefined;
  };
  const pmAfter = (end: number) => /^\s*(?:på\s+(?:eftermiddagen|kvällen)|em|e\.m\.)/.test(s.slice(end));
  const numWords = Object.keys(NUMBER_WORDS).join("|");
  err = take(new RegExp(`${B}halv\\s+(\\d{1,2}|${numWords})${E}`, "g"), (m) => {
    const h = num(m[1]!);
    return addTime((h + 23) % 24, 30, pmAfter(m.index + m[0].length));
  });
  if (err) return { error: err };
  err = take(
    new RegExp(`${B}(?:kl\\.?|klockan)\\s*(\\d{1,2}|${numWords})(?:[.:](\\d{2}))?((?:\\s*(?:,|och)\\s*(?:\\d{1,2})(?:[.:]\\d{2})?)*)`, "g"),
    (m) => {
      const pm = pmAfter(m.index + m[0].length);
      const e1 = addTime(num(m[1]!), Number(m[2] ?? 0), pm);
      if (e1) return e1;
      for (const extra of (m[3] ?? "").matchAll(/(\d{1,2})(?:[.:](\d{2}))?/g)) {
        const e2 = addTime(Number(extra[1]), Number(extra[2] ?? 0), pm);
        if (e2) return e2;
      }
      return undefined;
    },
  );
  if (err) return { error: err };
  // Bare "15.00" / "08:30" not already taken by a "kl" match.
  err = take(/(?<![\d.:])(\d{1,2})[.:](\d{2})(?![\d.:]|[ae](?![a-zåäö]))/g, (m) => {
    if (f.spans.some(([a, b]) => m.index >= a && m.index < b)) return undefined;
    return addTime(Number(m[1]), Number(m[2]), pmAfter(m.index + m[0].length));
  });
  if (err) return { error: err };
  // "… och 16.00" after a bare time is covered by the bare-time pass.
  return f;
}

function cleanTask(text: string): string {
  return text
    .replace(/^[\s,.;:–—-]+|[\s,.;:–—-]+$/g, "")
    .replace(/\s{2,}/g, " ")
    .replace(/^(?:och|att|ska|så)\s+/i, "")
    .trim();
}

export function routineName(task: string): string {
  const first = task.split(/(?<=[.!?])\s|\n/)[0]!.trim();
  let name = first.length <= 60 ? first : `${first.slice(0, 57).replace(/\s+\S*$/, "")} …`;
  name = name.replace(/[.!?]$/, "");
  return name.charAt(0).toLocaleUpperCase("sv") + name.slice(1);
}

export function parseRoutineText(text: string): ParseResult {
  const raw = text.trim();
  const split = splitAtColon(raw);
  const whenText = split ? split.when : raw;
  const found = scan(whenText);
  if ("error" in found) return { ok: false, reason: found.error, final: true };

  let task: string;
  if (split) {
    task = cleanTask(split.task);
  } else {
    // No colon: the task is what is left once the schedule's words are taken out.
    let rest = raw;
    for (const [a, b] of [...found.spans].sort((x, y) => y[0] - x[0])) rest = rest.slice(0, a) + " " + rest.slice(b);
    task = cleanTask(rest.replace(/(?<![a-zåäö])(?:och|kl\.?|klockan|på|varje|den)(?![a-zåäö])\s*(?=$|[,.;:])/gi, ""));
  }

  const hasDays = found.days.size > 0;
  const hasTimes = found.times.length > 0;
  let schedule: RoutineSchedule;
  if (found.interval !== null) {
    if (hasDays || hasTimes || found.monthDay !== null) {
      return { ok: false, reason: "Ett intervall går inte att kombinera med veckodagar, tider eller dag i månaden.", final: false };
    }
    if (found.interval < ROUTINE_MIN_INTERVAL_MINUTES) {
      return { ok: false, reason: "Kortaste intervallet är en minut.", final: true };
    }
    if (found.interval > 7 * 24 * 60) return { ok: false, reason: "Längsta intervallet är en vecka.", final: true };
    schedule = { kind: "interval", minutes: found.interval };
  } else if (found.monthDay !== null) {
    if (found.monthDay < 1 || found.monthDay > 31) return { ok: false, reason: `Dag ${found.monthDay} finns inte i någon månad.`, final: true };
    if (!hasTimes) return { ok: false, reason: "Ange vilken tid rutinen ska köras, till exempel kl 9.", final: false, noTime: true };
    if (hasDays) return { ok: false, reason: "Dag i månaden går inte att kombinera med veckodagar.", final: false };
    schedule = { kind: "monthly", day: found.monthDay, times: found.times };
  } else if (hasDays || hasTimes) {
    if (!hasTimes) return { ok: false, reason: "Ange vilken tid rutinen ska köras, till exempel kl 8.", final: false, noTime: true };
    const days = hasDays ? [...found.days] : [1, 2, 3, 4, 5, 6, 7];
    schedule = { kind: "weekly", days, times: found.times };
  } else {
    return { ok: false, reason: "Jag hittade ingen tid eller dag i texten.", final: false, noTime: true };
  }
  if (!task) return { ok: false, reason: "Skriv också vad boten ska göra, till exempel efter ett kolon.", final: true };
  return { ok: true, schedule: normalizeSchedule(schedule), task, name: routineName(task) };
}

export const ROUTINE_EXAMPLES =
  'Skriv till exempel "varje fredag 15:00: sammanställ veckans annonsintäkter", "vardagar kl 8: …", ' +
  '"måndagar och torsdagar kl 9:30: …", "varje minut: …", "var tionde minut: …" eller "den 1:a varje månad kl 9: …".';
