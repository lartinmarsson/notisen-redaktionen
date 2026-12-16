"use client";

import { useQueries, useQueryClient } from "@tanstack/react-query";
import type {
  AutomationItem,
  BoardTrigger,
  Bot,
  ConnectorTrigger,
  Routine,
  RoutineSchedule,
  ScanSettings,
  Webhook,
} from "@redaktionen/shared";
import { addDaysToKey, dayKeyOf, weekdayOfKey } from "./format";
import { BOARD_KIND_LABELS, connectorPauseText } from "./labels";
import { boardTriggersQuery, connectorTriggersQuery, routinesQuery, scanQuery, useNotificationSettings, webhooksQuery } from "./proactive-queries";
import { useAutomationOverview } from "./skills-queries";

/**
 * Everything that runs by itself (Automationer): routines, webhooks, board watches, scans and the
 * morning brief, as one list across bots. The list, its state, what needs attention, the last
 * run's outcome, the next run and the run times of the week come from GET /automations. The
 * overview has no task, schedule or skill, so each bot's own lists are read too: for search on
 * the task, the Rytm grouping and the editors.
 */

/** mail and file: connector triggers ("Nytt mejl", "Ny fil", M7 step C). */
export type AutomationKind = "routine" | "webhook" | "board" | "mail" | "file" | "scan" | "brief";
export type Rhythm = "daily" | "weekly" | "monthly" | "event" | "other";

export type AutomationSource =
  | { kind: "routine"; routine: Routine }
  | { kind: "webhook"; webhook: Webhook }
  | { kind: "board"; trigger: BoardTrigger }
  | { kind: "connector"; trigger: ConnectorTrigger }
  | { kind: "scan"; scan: ScanSettings }
  | { kind: "brief" };

export type Automation = {
  /** Unique across kinds: `${kind}-${id}`. */
  key: string;
  kind: AutomationKind;
  id: string;
  botId: string;
  name: string;
  /** The task in the owner's words (empty for the brief). */
  task: string;
  /** When, in words ("Varje fredag kl. 15:00", "När en händelse kommer till webhooken"). */
  when: string;
  status: "active" | "paused";
  /** A scan or brief that is turned off (status is then "paused"). */
  off: boolean;
  /** Starts on an event (webhook, board watch), not on a clock. */
  event: boolean;
  nextRunAt: string | null;
  /** Scheduled runs in the overview's window, earliest first. */
  runTimes: string[];
  /** There were more runs in the window than listed. */
  runTimesCapped: boolean;
  lastAt: string | null;
  /** How the last run ended, when known. */
  last: "ok" | "failed" | "running" | null;
  /** The last run, to open it. */
  lastRunId: string | null;
  /** Needs the owner: why, in one sentence. */
  attention: string | null;
  attentionKind: "paused_after_failures" | "paused_not_pollable" | "last_run_failed" | "budget" | null;
  schedule: RoutineSchedule | null;
  rhythm: Rhythm;
  /** The owner's own group (Egen grupp); null = none. Scans and the brief have none. */
  group: string | null;
  /** The skill each run uses (routines, webhooks, board watches). */
  skillId: string | null;
  /** The full object, once the bot's own list has come (null for the brief). */
  source: AutomationSource;
};

const KIND: Record<AutomationItem["kind"], AutomationKind> = {
  routine: "routine",
  webhook: "webhook",
  board_trigger: "board",
  // Mail or file: decided by the trigger itself (fromItem).
  connector_trigger: "mail",
  scan: "scan",
  brief: "brief",
};

function rhythmOf(s: RoutineSchedule): Rhythm {
  if (s.kind === "interval") return "daily";
  if (s.kind === "monthly") return "monthly";
  return s.days.length >= 5 ? "daily" : "weekly";
}

/** Kinds that can have an own group. */
export function canGroup(a: Automation): boolean {
  return a.kind === "routine" || a.kind === "webhook" || a.kind === "board" || a.kind === "mail" || a.kind === "file";
}

/** How often a connector trigger polls, in words ("var 15:e minut", "en gång i timmen"). */
export function intervalText(minutes: number): string {
  const named: Record<number, string> = { 60: "en gång i timmen", 120: "varannan timme", 1440: "en gång om dygnet" };
  return named[minutes] ?? (minutes % 60 === 0 ? `var ${minutes / 60}:e timme` : `var ${minutes}:e minut`);
}

/** "Nytt mejl från ”leverantor.se” med ”faktura” i ämnet": a connector trigger's filter in words. */
export function connectorFilterText(t: ConnectorTrigger): string {
  const f = t.filter;
  const parts: string[] = [];
  if (f.from) parts.push(`från ”${f.from}”`);
  if (f.subject) parts.push(`med ”${f.subject}” i ämnet`);
  if (f.words.length) parts.push(`med något av orden ${f.words.map((w) => `”${w}”`).join(", ")}`);
  if (f.folder) parts.push(`i ”${f.folder}”`);
  if (f.namePattern) parts.push(`som heter ”${f.namePattern}”`);
  const what = t.kind === "mail" ? "Nytt mejl" : "Ny fil";
  return `${what} i ${t.connectorName}${parts.length ? ` ${parts.join(", ")}` : ""} (kollar ${intervalText(t.intervalMinutes)})`;
}

export function boardFilterText(t: BoardTrigger): string {
  const parts: string[] = [];
  if (t.filter.area) parts.push(`område ”${t.filter.area}”`);
  if (t.filter.kind) parts.push(BOARD_KIND_LABELS[t.filter.kind].toLowerCase());
  if (t.filter.words.length) parts.push(`orden ${t.filter.words.map((w) => `”${w}”`).join(", ")}`);
  return parts.length ? `Nytt inlägg med ${parts.join(", ")}` : "Varje nytt inlägg på tavlan";
}

const SCAN_TASK = "Söker igenom sitt område och lämnar förslag i Väntar på dig.";
const BRIEF_TASK = "En sammanfattning av vad dina bots har gjort och vad som väntar.";

/** The source's copy is the newest after a change made here; the overview catches up later. */
const clean = (g: string | null | undefined): string | null => (g?.trim() ? g.trim() : null);

function fromItem(it: AutomationItem, source: AutomationSource, fallbackBotId: string): Automation {
  const kind = source.kind === "connector" ? source.trigger.kind : KIND[it.kind];
  let attentionKind: Automation["attentionKind"] = it.attention ?? (it.pausedReason === "budget" ? "budget" : null);
  // A routine's own copy is fresher (realtime) and counts the failures in a row; resuming resets
  // them, while the overview keeps saying the latest run failed until the next one ends.
  const failures = source.kind === "routine" ? source.routine.consecutiveFailures : 0;
  if (source.kind === "routine") {
    attentionKind =
      source.routine.status === "paused" && source.routine.pausedReason === "failures"
        ? "paused_after_failures"
        : failures > 0
          ? "last_run_failed"
          : null;
  }
  const outcome = it.lastRun?.outcome;
  let task = "";
  let schedule: RoutineSchedule | null = null;
  let skillId: string | null = null;
  let when = it.description;
  if (source.kind === "routine") ({ task, schedule, skillId, description: when } = source.routine);
  if (source.kind === "webhook") ({ task, skillId } = { task: source.webhook.task, skillId: source.webhook.skillId });
  if (source.kind === "board") {
    ({ task, skillId } = { task: source.trigger.task, skillId: source.trigger.skillId });
    when = boardFilterText(source.trigger);
  }
  if (source.kind === "connector") {
    ({ task, skillId } = { task: source.trigger.task, skillId: source.trigger.skillId });
    when = connectorFilterText(source.trigger);
    // The trigger's own copy is fresher (realtime) and says why it paused.
    const t = source.trigger;
    attentionKind = !t.paused ? null : t.pausedReason === "failures" ? "paused_after_failures" : t.pausedReason === "not_pollable" ? "paused_not_pollable" : null;
  }
  if (source.kind === "scan") ({ task, schedule } = { task: SCAN_TASK, schedule: source.scan.schedule });
  if (kind === "brief") task = BRIEF_TASK;
  return {
    key: kind === "brief" ? "brief" : `${kind}-${it.id}`,
    kind,
    id: kind === "brief" ? "brief" : it.id,
    botId: it.botId ?? fallbackBotId,
    name: source.kind === "routine" ? source.routine.name : it.name,
    task,
    when: when.charAt(0).toUpperCase() + when.slice(1),
    status: source.kind === "routine" ? source.routine.status
      : source.kind === "connector" ? (source.trigger.paused ? "paused" : "active") : it.state === "active" ? "active" : "paused",
    off: it.state === "off",
    event: !it.scheduled,
    nextRunAt: source.kind === "routine" ? source.routine.nextRunAt : it.nextRunAt,
    runTimes: it.runTimes,
    runTimesCapped: it.runTimesCapped,
    lastAt: it.lastRun?.at ?? null,
    last: outcome === "completed" ? "ok" : outcome === "failed" ? "failed" : outcome === "running" || outcome === "queued" || outcome === "waiting" ? "running" : null,
    lastRunId: it.lastRun?.runId ?? null,
    attention:
      source.kind === "connector" && attentionKind
        ? connectorPauseText(source.trigger)
        : attentionKind === "paused_after_failures"
        ? "Pausad efter tre misslyckade körningar i rad."
        : attentionKind === "last_run_failed"
          ? failures > 1
            ? `De senaste ${failures} körningarna misslyckades.`
            : "Senaste körningen misslyckades."
          : attentionKind === "budget"
            ? "Budgeten för eget initiativ är slut i dag. Genomsökningen fortsätter i morgon."
            : null,
    attentionKind,
    schedule,
    rhythm: !it.scheduled ? "event" : schedule ? rhythmOf(schedule) : kind === "brief" ? "daily" : "other",
    group: clean(
      source.kind === "routine"
        ? source.routine.group
        : source.kind === "webhook"
          ? source.webhook.group
          : source.kind === "board" || source.kind === "connector"
            ? source.trigger.group
            : it.group,
    ),
    skillId,
    source,
  };
}

/**
 * Every automation of the given bots (own bots), plus the morning brief when the main bot is
 * among them. `allScans`: include a scan that was never turned on (in a bot's Automatik, where its
 * settings live); the page shows only scans that run or have run.
 */
export function useAutomations(bots: Bot[], { allScans = false }: { allScans?: boolean } = {}): { items: Automation[]; loading: boolean; error: string | null } {
  const qc = useQueryClient();
  const overview = useAutomationOverview();
  const routines = useQueries({ queries: bots.map((b) => routinesQuery(qc, b.id)) });
  const webhooks = useQueries({ queries: bots.map((b) => webhooksQuery(qc, b.id)) });
  const boards = useQueries({ queries: bots.map((b) => boardTriggersQuery(qc, b.id)) });
  const connectors = useQueries({ queries: bots.map((b) => connectorTriggersQuery(qc, b.id)) });
  const scans = useQueries({ queries: bots.map((b) => scanQuery(b.id)) });
  // The brief's own settings (time, on/off) are edited from its detail.
  const settings = useNotificationSettings();
  const ids = new Set(bots.map((b) => b.id));
  const primary = bots.find((b) => b.isPrimary && !b.archived);
  const byId = new Map<string, AutomationSource>();
  for (const q of routines) for (const r of q.data?.routines ?? []) byId.set(`routine-${r.id}`, { kind: "routine", routine: r });
  for (const q of webhooks) for (const w of q.data?.webhooks ?? []) byId.set(`webhook-${w.id}`, { kind: "webhook", webhook: w });
  for (const q of boards) for (const t of q.data?.triggers ?? []) byId.set(`board_trigger-${t.id}`, { kind: "board", trigger: t });
  for (const q of connectors) for (const t of q.data?.triggers ?? []) byId.set(`connector_trigger-${t.id}`, { kind: "connector", trigger: t });
  for (const q of scans) if (q.data?.scan) byId.set(`scan-${q.data.scan.botId}`, { kind: "scan", scan: q.data.scan });

  const items: Automation[] = [];
  for (const it of overview.data?.items ?? []) {
    if (it.kind === "brief") {
      if (primary && (it.botId === null || it.botId === primary.id)) items.push(fromItem(it, { kind: "brief" }, primary.id));
      continue;
    }
    if (!it.botId || !ids.has(it.botId)) continue;
    const source = byId.get(`${it.kind}-${it.id}`);
    // Not in the bot's own list (yet): it comes with the next answer.
    if (!source) continue;
    if (it.kind === "scan" && !allScans && it.state === "off" && !it.lastRun) continue;
    items.push(fromItem(it, source, it.botId));
  }
  const all = [overview, ...routines, ...webhooks, ...boards, ...connectors, ...scans];
  return {
    items,
    loading: all.some((q) => q.isPending) || settings.isPending,
    error: all.some((q) => q.error) ? "Allt kunde inte laddas. Försök igen om en stund." : null,
  };
}

/** The groups in use among these automations, by name. */
export function groupNames(items: Automation[]): string[] {
  return [...new Set(items.map((a) => a.group).filter((g): g is string => g !== null))].sort((x, y) => x.localeCompare(y, "sv"));
}

// ---- next runs ------------------------------------------------------------------------------------

/** The runs of a scheduled automation between `from` and `to`, from the hub's run times. */
export function occurrences(a: Automation, from: Date, to: Date): Date[] {
  if (a.status !== "active") return [];
  const f = from.getTime();
  const t = to.getTime();
  return a.runTimes.map((x) => new Date(x)).filter((d) => d.getTime() >= f && d.getTime() < t);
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
    push("daily", "Varje dag", items.filter((a) => a.rhythm === "daily"));
    push("weekly", "Varje vecka", items.filter((a) => a.rhythm === "weekly"));
    push("monthly", "Varje månad", items.filter((a) => a.rhythm === "monthly"));
    push("event", "Vid händelse", items.filter((a) => a.rhythm === "event"));
    push("other", "Övrigt", items.filter((a) => a.rhythm === "other"));
  } else if (grouping === "bot") {
    for (const b of bots) push(`bot-${b.id}`, b.name, items.filter((a) => a.botId === b.id), b.area ?? undefined);
  } else {
    for (const n of groupNames(items)) push(`group-${n}`, n, items.filter((a) => a.group === n));
    push("ungrouped", "Utan grupp", items.filter((a) => a.group === null));
  }
  return sections;
}
