"use client";

import { useQueries, useQueryClient } from "@tanstack/react-query";
import type {
  BoardTrigger,
  Bot,
  NotificationSettings,
  Routine,
  RoutineSchedule,
  ScanSettings,
  Webhook,
} from "@redaktionen/shared";
import { describeDraft } from "@/components/proactive/schedule-editor";
import { addDaysToKey, dayKeyOf, fromLocalInput, weekdayOfKey } from "./format";
import { BOARD_KIND_LABELS } from "./labels";
import { boardTriggersQuery, routinesQuery, scanQuery, useNotificationSettings, webhooksQuery } from "./proactive-queries";

/**
 * Everything that runs by itself (Automationer): routines, webhooks, board watches, scans and the
 * morning brief, as one list across bots. Built from the per-bot lists the hub has today (one
 * call per bot and kind); the next runs for a week are computed here from each schedule.
 */

export type AutomationKind = "routine" | "webhook" | "board" | "scan" | "brief";
export type Rhythm = "daily" | "weekly" | "monthly" | "event";

export type Automation = {
  /** Unique across kinds: `${kind}-${id}`. */
  key: string;
  kind: AutomationKind;
  id: string;
  botId: string;
  name: string;
  /** The task in the owner's words (empty for the brief). */
  task: string;
  /** When, in words ("Varje fredag kl. 15.00", "Vid nytt inlägg …"). */
  when: string;
  status: "active" | "paused";
  /** Starts on an event (webhook, board watch), not on a clock. */
  event: boolean;
  nextRunAt: string | null;
  lastAt: string | null;
  /** How the last run ended, when known. */
  last: "ok" | "failed" | null;
  /** Needs the owner: why, in one sentence. */
  attention: string | null;
  schedule: RoutineSchedule | null;
  rhythm: Rhythm;
  /** An own group (Egen grupp). The hub has no such field yet: always null until it does. */
  group: string | null;
  source:
    | { kind: "routine"; routine: Routine }
    | { kind: "webhook"; webhook: Webhook }
    | { kind: "board"; trigger: BoardTrigger }
    | { kind: "scan"; scan: ScanSettings }
    | { kind: "brief"; settings: NotificationSettings };
};

function rhythmOf(s: RoutineSchedule): Rhythm {
  if (s.kind === "interval") return "daily";
  if (s.kind === "monthly") return "monthly";
  return s.days.length >= 5 ? "daily" : "weekly";
}

/** An own group name, once the hub sends one on a routine (D: not in the contract yet). */
function groupOf(r: Routine): string | null {
  const g = (r as Routine & { group?: unknown }).group;
  return typeof g === "string" && g.trim() ? g.trim() : null;
}

/** True when the hub sends own groups on routines (the "Egen grupp" mode is shown only then). */
export function hubHasGroups(items: Automation[]): boolean {
  return items.some((a) => a.source.kind === "routine" && "group" in a.source.routine);
}

export function fromRoutine(r: Routine): Automation {
  const failedPaused = r.status === "paused" && r.pausedReason === "failures";
  return {
    key: `routine-${r.id}`,
    kind: "routine",
    id: r.id,
    botId: r.botId,
    name: r.name,
    task: r.task,
    when: r.description,
    status: r.status,
    event: false,
    nextRunAt: r.nextRunAt,
    lastAt: r.lastRunAt,
    last: r.consecutiveFailures > 0 ? "failed" : r.lastRunAt ? "ok" : null,
    attention: failedPaused
      ? "Pausad efter tre misslyckade körningar i rad."
      : r.consecutiveFailures > 0
        ? r.consecutiveFailures === 1
          ? "Senaste körningen misslyckades."
          : `De senaste ${r.consecutiveFailures} körningarna misslyckades.`
        : null,
    schedule: r.schedule,
    rhythm: rhythmOf(r.schedule),
    group: groupOf(r),
    source: { kind: "routine", routine: r },
  };
}

export function fromWebhook(w: Webhook): Automation {
  return {
    key: `webhook-${w.id}`,
    kind: "webhook",
    id: w.id,
    botId: w.botId,
    name: w.name,
    task: w.task,
    when: "När ett annat system skickar ett event",
    status: w.paused ? "paused" : "active",
    event: true,
    nextRunAt: null,
    lastAt: w.lastEventAt,
    last: null,
    attention: null,
    schedule: null,
    rhythm: "event",
    group: null,
    source: { kind: "webhook", webhook: w },
  };
}

export function boardFilterText(t: BoardTrigger): string {
  const parts: string[] = [];
  if (t.filter.area) parts.push(`område ”${t.filter.area}”`);
  if (t.filter.kind) parts.push(BOARD_KIND_LABELS[t.filter.kind].toLowerCase());
  if (t.filter.words.length) parts.push(`orden ${t.filter.words.map((w) => `”${w}”`).join(", ")}`);
  return parts.length ? `Nytt inlägg med ${parts.join(", ")}` : "Varje nytt inlägg på tavlan";
}

export function fromBoardTrigger(t: BoardTrigger): Automation {
  return {
    key: `board-${t.id}`,
    kind: "board",
    id: t.id,
    botId: t.botId,
    name: t.name,
    task: t.task,
    when: boardFilterText(t),
    status: t.paused ? "paused" : "active",
    event: true,
    nextRunAt: null,
    lastAt: t.lastEventAt,
    last: null,
    attention: null,
    schedule: null,
    rhythm: "event",
    group: null,
    source: { kind: "board", trigger: t },
  };
}

export function fromScan(s: ScanSettings): Automation {
  return {
    key: `scan-${s.botId}`,
    kind: "scan",
    id: s.botId,
    botId: s.botId,
    name: "Genomsökning",
    task: "Söker igenom sitt område och lämnar förslag i Väntar på dig.",
    when: s.description.charAt(0).toUpperCase() + s.description.slice(1),
    status: s.enabled ? "active" : "paused",
    event: false,
    nextRunAt: s.enabled ? s.nextScanAt : null,
    lastAt: s.lastScanAt,
    last: s.lastScanAt ? "ok" : null,
    attention: s.enabled && s.pausedUntil ? "Budgeten för eget initiativ är slut i dag. Genomsökningen fortsätter i morgon." : null,
    schedule: s.schedule,
    rhythm: rhythmOf(s.schedule),
    group: null,
    source: { kind: "scan", scan: s },
  };
}

export function fromBrief(settings: NotificationSettings, botId: string): Automation {
  const schedule: RoutineSchedule = { kind: "weekly", days: settings.workHours.days, times: [settings.brief.time] };
  return {
    key: "brief",
    kind: "brief",
    id: "brief",
    botId,
    name: "Morgonbrief",
    task: "En sammanfattning av vad dina bots har gjort och vad som väntar.",
    when: describeDraft(schedule),
    status: settings.brief.enabled ? "active" : "paused",
    event: false,
    nextRunAt: settings.brief.enabled ? settings.brief.nextBriefAt : null,
    lastAt: null,
    last: null,
    attention: null,
    schedule,
    rhythm: rhythmOf(schedule),
    group: null,
    source: { kind: "brief", settings },
  };
}

/**
 * Every automation of these bots (own bots), plus the morning brief on the main bot. `loading`
 * until each list has come once; `errors` names what could not be loaded.
 */
/**
 * Every automation of the given bots. `allScans`: include a scan that was never turned on (in a
 * bot's Automatik, where its settings live); the page shows only scans that run or have run.
 */
export function useAutomations(bots: Bot[], { allScans = false }: { allScans?: boolean } = {}): { items: Automation[]; loading: boolean; error: string | null } {
  const qc = useQueryClient();
  const routines = useQueries({ queries: bots.map((b) => routinesQuery(qc, b.id)) });
  const webhooks = useQueries({ queries: bots.map((b) => webhooksQuery(qc, b.id)) });
  const boards = useQueries({ queries: bots.map((b) => boardTriggersQuery(qc, b.id)) });
  const scans = useQueries({ queries: bots.map((b) => scanQuery(b.id)) });
  const settings = useNotificationSettings();
  const all = [...routines, ...webhooks, ...boards, ...scans];
  const items: Automation[] = [];
  for (const q of routines) for (const r of q.data?.routines ?? []) items.push(fromRoutine(r));
  for (const q of webhooks) for (const w of q.data?.webhooks ?? []) items.push(fromWebhook(w));
  for (const q of boards) for (const t of q.data?.triggers ?? []) items.push(fromBoardTrigger(t));
  for (const q of scans) {
    const s = q.data?.scan;
    // A scan that was never turned on is not something that runs: it is offered under the bot.
    if (s && (allScans || s.enabled || s.lastScanAt)) items.push(fromScan(s));
  }
  const primary = bots.find((b) => b.isPrimary && !b.archived);
  if (settings.data && primary) items.push(fromBrief(settings.data, primary.id));
  const failed = all.find((q) => q.error);
  return {
    items,
    loading: all.some((q) => q.isPending) || settings.isPending,
    error: failed?.error ? "Allt kunde inte laddas. Försök igen om en stund." : null,
  };
}

// ---- next runs ------------------------------------------------------------------------------------

/**
 * The coming runs of a scheduled automation between `from` and `to` (Swedish time), from its
 * schedule. Intervals step from the hub's next run. Event starts have none.
 */
export function occurrences(a: Automation, from: Date, to: Date): Date[] {
  if (a.status !== "active" || !a.schedule) return [];
  const s = a.schedule;
  const out: Date[] = [];
  const fromMs = from.getTime();
  const toMs = to.getTime();
  if (s.kind === "interval") {
    if (!a.nextRunAt) return [];
    for (let t = new Date(a.nextRunAt).getTime(); t < toMs && out.length < 2000; t += s.minutes * 60_000) {
      if (t >= fromMs) out.push(new Date(t));
    }
    return out;
  }
  const first = dayKeyOf(from);
  const last = dayKeyOf(to);
  for (let key = first, i = 0; key <= last && i < 62; key = addDaysToKey(key, 1), i++) {
    let runs = false;
    if (s.kind === "weekly") runs = s.days.includes(weekdayOfKey(key));
    else {
      const [y, m] = key.split("-").map(Number) as [number, number];
      const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
      runs = Number(key.slice(8, 10)) === Math.min(s.day, daysInMonth);
    }
    if (!runs) continue;
    for (const time of s.times) {
      const iso = fromLocalInput(`${key}T${time}`);
      if (!iso) continue;
      const t = new Date(iso).getTime();
      if (t >= fromMs && t < toMs) out.push(new Date(t));
    }
  }
  return out.sort((x, y) => x.getTime() - y.getTime());
}

// ---- grouping and filtering -----------------------------------------------------------------------

export type Grouping = "time" | "rhythm" | "bot" | "own";
export type StatusFilter = "all" | "active" | "paused";

export type AutomationSection = { id: string; title: string; hint?: string; items: Automation[] };

function byNext(a: Automation, b: Automation): number {
  if (a.nextRunAt && b.nextRunAt) return a.nextRunAt < b.nextRunAt ? -1 : a.nextRunAt > b.nextRunAt ? 1 : 0;
  if (a.nextRunAt) return -1;
  if (b.nextRunAt) return 1;
  return a.name.localeCompare(b.name, "sv");
}

export function matches(a: Automation, filter: StatusFilter, search: string, botName: string): boolean {
  if (filter !== "all" && a.status !== filter) return false;
  const q = search.trim().toLocaleLowerCase("sv");
  if (!q) return true;
  return [a.name, a.task, a.when, botName].some((t) => t.toLocaleLowerCase("sv").includes(q));
}

/** The sections of a list in one grouping (the items needing attention are taken out first). */
export function groupAutomations(items: Automation[], grouping: Grouping, bots: Bot[], now: Date = new Date()): AutomationSection[] {
  const sections: AutomationSection[] = [];
  const push = (id: string, title: string, list: Automation[], hint?: string) => {
    if (list.length) sections.push({ id, title, items: list.sort(byNext), ...(hint ? { hint } : {}) });
  };
  if (grouping === "time") {
    const today = dayKeyOf(now);
    const tomorrow = addDaysToKey(today, 1);
    // The rest of this week: until Sunday (ISO week).
    const weekEnd = addDaysToKey(today, 7 - weekdayOfKey(today));
    const at = (a: Automation) => (a.nextRunAt ? dayKeyOf(new Date(a.nextRunAt)) : null);
    push("today", "Idag", items.filter((a) => !a.event && at(a) === today));
    push("tomorrow", "I morgon", items.filter((a) => !a.event && at(a) === tomorrow));
    push("week", "Den här veckan", items.filter((a) => !a.event && at(a) !== null && at(a)! > tomorrow && at(a)! <= weekEnd));
    push("later", "Senare", items.filter((a) => !a.event && at(a) !== null && at(a)! > weekEnd && at(a)! > tomorrow));
    push("event", "Vid händelse", items.filter((a) => a.event));
    push("none", "Ingen körning planerad", items.filter((a) => !a.event && at(a) === null));
  } else if (grouping === "rhythm") {
    push("daily", "Varje dag", items.filter((a) => a.rhythm === "daily"), "Varje dag, vardagar eller flera gånger om dagen");
    push("weekly", "Varje vecka", items.filter((a) => a.rhythm === "weekly"));
    push("monthly", "Varje månad", items.filter((a) => a.rhythm === "monthly"));
    push("event", "Vid händelse", items.filter((a) => a.rhythm === "event"));
  } else if (grouping === "bot") {
    for (const b of bots) push(`bot-${b.id}`, b.name, items.filter((a) => a.botId === b.id), b.area ?? undefined);
  } else {
    const names = [...new Set(items.map((a) => a.group).filter((g): g is string => g !== null))].sort((x, y) => x.localeCompare(y, "sv"));
    for (const n of names) push(`group-${n}`, n, items.filter((a) => a.group === n));
    push("ungrouped", "Utan grupp", items.filter((a) => a.group === null));
  }
  return sections;
}
