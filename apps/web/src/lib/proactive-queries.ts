"use client";

import {
  type InfiniteData,
  type QueryClient,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type {
  AutomationRunStatus,
  BoardTrigger,
  BoardTriggerEvent,
  BoardTriggerEventsResponse,
  BoardTriggersResponse,
  ConnectorTrigger,
  ConnectorTriggerEvent,
  ConnectorTriggerEventsResponse,
  ConnectorTriggerPoll,
  ConnectorTriggerPollsResponse,
  ConnectorTriggersResponse,
  Brief,
  BriefsResponse,
  Notification,
  NotificationSettings,
  NotificationSettingsResponse,
  NotificationsResponse,
  Routine,
  RoutineRun,
  RoutineRunsResponse,
  RoutinesResponse,
  ScanRunsResponse,
  ScanSettings,
  ScanSettingsResponse,
  Suggestion,
  SuggestionResponse,
  SuggestionRule,
  SuggestionRulesResponse,
  SuggestionsResponse,
  UnreadCountResponse,
  Webhook,
  WebhookEvent,
  WebhookEventsResponse,
  WebhooksResponse,
} from "@redaktionen/shared";
import { api } from "./api";
import { qk, refetchIfFirstLoad, refresh, updateInbox } from "./queries";

/**
 * Routines, triggers, scans, suggestions, notifications and briefs (milestone 4). The same rules
 * as for runs and messages: an answer is compared with the cache as it is when it lands (never
 * when the fetch started), an older copy never overwrites a newer one, and an event for a query
 * whose first load is still running fetches once more after it (refetchIfFirstLoad).
 */

// ---- merging ---------------------------------------------------------------------------------

/** Ids deleted while this tab was open: a list fetched before the deletion must not bring them back. */
const deleted = new Set<string>();

export function markDeleted(id: string): void {
  deleted.add(id);
}

type Versioned = { id: string; updatedAt: string; createdAt: string };

/**
 * A fetched list (newest first) merged with what the cache holds when it lands: a held copy
 * that is newer wins, and a held item the answer lacks stays when it is newer than everything
 * the answer has (created after the list was read). Deleted ones never come back.
 */
function mergeVersioned<T extends Versioned>(held: T[] | undefined, fetched: T[]): T[] {
  const kept = fetched.filter((x) => !deleted.has(x.id));
  if (!held) return kept;
  const byId = new Map(held.map((x) => [x.id, x]));
  const merged = kept.map((x) => {
    const h = byId.get(x.id);
    return h && h.updatedAt > x.updatedAt ? h : x;
  });
  const ids = new Set(kept.map((x) => x.id));
  const newest = fetched[0]?.createdAt ?? "";
  const added = held.filter((x) => !ids.has(x.id) && !deleted.has(x.id) && x.createdAt > newest);
  return [...added, ...merged];
}

/** Writes an item into a list newest first, unless the list holds a newer copy. */
function upsertVersioned<T extends Versioned>(list: T[], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  if (i === -1) return [item, ...list];
  if (list[i]!.updatedAt > item.updatedAt) return list;
  const out = list.slice();
  out[i] = item;
  return out;
}

/** How far along a history row is: queued, then working, then ended (it never goes back). */
function progress(status: AutomationRunStatus): number {
  switch (status) {
    case "queued":
      return 0;
    case "running":
    case "waiting":
      return 1;
    default:
      return 2;
  }
}

type HistoryRow = { id: string; status: AutomationRunStatus; startedAt: string | null; endedAt: string | null };

/** True when `a` is further along than `b` (a running → waiting → running switch counts as the same step). */
function rowAhead(a: HistoryRow, b: HistoryRow): boolean {
  const pa = progress(a.status);
  const pb = progress(b.status);
  if (pa !== pb) return pa > pb;
  return (a.endedAt !== null && b.endedAt === null) || (a.startedAt !== null && b.startedAt === null);
}

function mergeHistory<T extends HistoryRow>(held: T[] | undefined, fetched: T[], at: (x: T) => string): T[] {
  if (!held) return fetched;
  const byId = new Map(held.map((x) => [x.id, x]));
  const merged = fetched.map((x) => {
    const h = byId.get(x.id);
    return h && rowAhead(h, x) ? h : x;
  });
  const ids = new Set(fetched.map((x) => x.id));
  const newest = fetched[0] ? at(fetched[0]) : "";
  return [...held.filter((x) => !ids.has(x.id) && at(x) > newest), ...merged];
}

function upsertHistory<T extends HistoryRow>(list: T[], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  if (i === -1) return [item, ...list];
  if (rowAhead(list[i]!, item)) return list;
  const out = list.slice();
  out[i] = item;
  return out;
}

// ---- routines ----------------------------------------------------------------------------------

/** Shared by useRoutines and the Automationer page (useQueries over every bot): one cache entry. */
export function routinesQuery(qc: QueryClient, botId: string) {
  return {
    queryKey: qk.routines(botId),
    queryFn: async (): Promise<RoutinesResponse> => {
      const next = await api.routines(botId);
      return { routines: mergeVersioned(qc.getQueryData<RoutinesResponse>(qk.routines(botId))?.routines, next.routines) };
    },
  };
}

export function useRoutines(botId: string) {
  const qc = useQueryClient();
  return useQuery({ ...routinesQuery(qc, botId), select: (d) => d.routines });
}

export function upsertRoutine(qc: QueryClient, routine: Routine): void {
  if (deleted.has(routine.id)) return;
  refetchIfFirstLoad(qc, qk.routines(routine.botId));
  qc.setQueryData<RoutinesResponse>(qk.routines(routine.botId), (old) =>
    old ? { routines: upsertVersioned(old.routines, routine) } : old,
  );
  // A resumed routine no longer waits for you.
  if (routine.status === "active") {
    updateInbox(qc, (items) => {
      const rest = items.filter((i) => !(i.kind === "routine_paused" && i.routine.id === routine.id));
      return rest.length === items.length ? items : rest;
    });
  }
}

export function removeRoutine(qc: QueryClient, botId: string, routineId: string): void {
  markDeleted(routineId);
  qc.setQueryData<RoutinesResponse>(qk.routines(botId), (old) =>
    old ? { routines: old.routines.filter((r) => r.id !== routineId) } : old,
  );
  qc.removeQueries({ queryKey: qk.routineRuns(routineId) });
  updateInbox(qc, (items) => {
    const rest = items.filter((i) => !(i.kind === "routine_paused" && i.routine.id === routineId));
    return rest.length === items.length ? items : rest;
  });
}

export function useRoutineRuns(routineId: string, enabled = true) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: qk.routineRuns(routineId),
    queryFn: async () => {
      const next = await api.routineRuns(routineId);
      const held = qc.getQueryData<RoutineRunsResponse>(qk.routineRuns(routineId))?.runs;
      return { runs: mergeHistory(held, next.runs, (r) => r.createdAt) };
    },
    select: (d) => d.runs,
    enabled,
  });
}

export function upsertRoutineRun(qc: QueryClient, run: RoutineRun): void {
  refetchIfFirstLoad(qc, qk.routineRuns(run.routineId));
  qc.setQueryData<RoutineRunsResponse>(qk.routineRuns(run.routineId), (old) => {
    if (!old) return old;
    // Keep the same history window as GET /routines/:id/runs on long-lived desktop sessions.
    const runs = upsertHistory(old.runs, run);
    return { runs: runs.length > 30 ? runs.filter((r, i) => i < 30 || progress(r.status) < 2) : runs };
  });
}

// ---- webhooks ----------------------------------------------------------------------------------

export function webhooksQuery(qc: QueryClient, botId: string) {
  return {
    queryKey: qk.webhooks(botId),
    queryFn: async (): Promise<WebhooksResponse> => {
      const next = await api.webhooks(botId);
      return { webhooks: mergeVersioned(qc.getQueryData<WebhooksResponse>(qk.webhooks(botId))?.webhooks, next.webhooks) };
    },
  };
}

export function useWebhooks(botId: string) {
  const qc = useQueryClient();
  return useQuery({ ...webhooksQuery(qc, botId), select: (d) => d.webhooks });
}

export function upsertWebhook(qc: QueryClient, webhook: Webhook): void {
  if (deleted.has(webhook.id)) return;
  refetchIfFirstLoad(qc, qk.webhooks(webhook.botId));
  qc.setQueryData<WebhooksResponse>(qk.webhooks(webhook.botId), (old) =>
    old ? { webhooks: upsertVersioned(old.webhooks, webhook) } : old,
  );
}

export function removeWebhook(qc: QueryClient, botId: string, webhookId: string): void {
  markDeleted(webhookId);
  qc.setQueryData<WebhooksResponse>(qk.webhooks(botId), (old) =>
    old ? { webhooks: old.webhooks.filter((w) => w.id !== webhookId) } : old,
  );
  qc.removeQueries({ queryKey: qk.webhookEvents(webhookId) });
}

export function useWebhookEvents(webhookId: string, enabled = true) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: qk.webhookEvents(webhookId),
    queryFn: async () => {
      const next = await api.webhookEvents(webhookId);
      const held = qc.getQueryData<WebhookEventsResponse>(qk.webhookEvents(webhookId))?.events;
      return { events: mergeHistory(held, next.events, (e) => e.receivedAt) };
    },
    select: (d) => d.events,
    enabled,
  });
}

export function upsertWebhookEvent(qc: QueryClient, event: WebhookEvent): void {
  refetchIfFirstLoad(qc, qk.webhookEvents(event.webhookId));
  qc.setQueryData<WebhookEventsResponse>(qk.webhookEvents(event.webhookId), (old) =>
    old ? { events: upsertHistory(old.events, event) } : old,
  );
}

// ---- board triggers ------------------------------------------------------------------------------

export function boardTriggersQuery(qc: QueryClient, botId: string) {
  return {
    queryKey: qk.boardTriggers(botId),
    queryFn: async (): Promise<BoardTriggersResponse> => {
      const next = await api.boardTriggers(botId);
      return { triggers: mergeVersioned(qc.getQueryData<BoardTriggersResponse>(qk.boardTriggers(botId))?.triggers, next.triggers) };
    },
  };
}

export function useBoardTriggers(botId: string) {
  const qc = useQueryClient();
  return useQuery({ ...boardTriggersQuery(qc, botId), select: (d) => d.triggers });
}

export function upsertBoardTrigger(qc: QueryClient, trigger: BoardTrigger): void {
  if (deleted.has(trigger.id)) return;
  refetchIfFirstLoad(qc, qk.boardTriggers(trigger.botId));
  qc.setQueryData<BoardTriggersResponse>(qk.boardTriggers(trigger.botId), (old) =>
    old ? { triggers: upsertVersioned(old.triggers, trigger) } : old,
  );
}

export function removeBoardTrigger(qc: QueryClient, botId: string, triggerId: string): void {
  markDeleted(triggerId);
  qc.setQueryData<BoardTriggersResponse>(qk.boardTriggers(botId), (old) =>
    old ? { triggers: old.triggers.filter((t) => t.id !== triggerId) } : old,
  );
  qc.removeQueries({ queryKey: qk.boardTriggerEvents(triggerId) });
}

export function useBoardTriggerEvents(triggerId: string, enabled = true) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: qk.boardTriggerEvents(triggerId),
    queryFn: async () => {
      const next = await api.boardTriggerEvents(triggerId);
      const held = qc.getQueryData<BoardTriggerEventsResponse>(qk.boardTriggerEvents(triggerId))?.events;
      return { events: mergeHistory(held, next.events, (e) => e.createdAt) };
    },
    select: (d) => d.events,
    enabled,
  });
}

export function upsertBoardTriggerEvent(qc: QueryClient, event: BoardTriggerEvent): void {
  refetchIfFirstLoad(qc, qk.boardTriggerEvents(event.triggerId));
  qc.setQueryData<BoardTriggerEventsResponse>(qk.boardTriggerEvents(event.triggerId), (old) =>
    old ? { events: upsertHistory(old.events, event) } : old,
  );
}

// ---- connector triggers (M7 step C): new mail, new file -------------------------------------------

export function connectorTriggersQuery(qc: QueryClient, botId: string) {
  return {
    queryKey: qk.connectorTriggers(botId),
    queryFn: async (): Promise<ConnectorTriggersResponse> => {
      const next = await api.connectorTriggers(botId);
      return { triggers: mergeVersioned(qc.getQueryData<ConnectorTriggersResponse>(qk.connectorTriggers(botId))?.triggers, next.triggers) };
    },
  };
}

export function useConnectorTriggers(botId: string) {
  const qc = useQueryClient();
  return useQuery({ ...connectorTriggersQuery(qc, botId), select: (d) => d.triggers });
}

/** Connectors with a mail or file source this bot may use (GET /bots/:id/connector-trigger-sources). */
export function useConnectorTriggerSources(botId: string, enabled = true) {
  return useQuery({ queryKey: qk.connectorTriggerSources(botId), queryFn: () => api.connectorTriggerSources(botId), select: (d) => d.sources, enabled });
}

export function upsertConnectorTrigger(qc: QueryClient, trigger: ConnectorTrigger): void {
  if (deleted.has(trigger.id)) return;
  refetchIfFirstLoad(qc, qk.connectorTriggers(trigger.botId));
  qc.setQueryData<ConnectorTriggersResponse>(qk.connectorTriggers(trigger.botId), (old) =>
    old ? { triggers: upsertVersioned(old.triggers, trigger) } : old,
  );
}

export function removeConnectorTrigger(qc: QueryClient, botId: string, triggerId: string): void {
  markDeleted(triggerId);
  qc.setQueryData<ConnectorTriggersResponse>(qk.connectorTriggers(botId), (old) =>
    old ? { triggers: old.triggers.filter((t) => t.id !== triggerId) } : old,
  );
  qc.removeQueries({ queryKey: qk.connectorTriggerEvents(triggerId) });
  qc.removeQueries({ queryKey: qk.connectorTriggerPolls(triggerId) });
}

export function useConnectorTriggerEvents(triggerId: string | null | undefined, enabled = true) {
  const qc = useQueryClient();
  const id = triggerId ?? "";
  return useQuery({
    queryKey: qk.connectorTriggerEvents(id),
    queryFn: async () => {
      const next = await api.connectorTriggerEvents(id);
      const held = qc.getQueryData<ConnectorTriggerEventsResponse>(qk.connectorTriggerEvents(id))?.events;
      return { events: mergeHistory(held, next.events, (e) => e.createdAt) };
    },
    select: (d) => d.events,
    enabled: enabled && !!triggerId,
  });
}

export function upsertConnectorTriggerEvent(qc: QueryClient, event: ConnectorTriggerEvent): void {
  refetchIfFirstLoad(qc, qk.connectorTriggerEvents(event.triggerId));
  qc.setQueryData<ConnectorTriggerEventsResponse>(qk.connectorTriggerEvents(event.triggerId), (old) =>
    old ? { events: upsertHistory(old.events, event) } : old,
  );
}

/** The poll log (counts and codes only), newest first; only fetched when "Visa kontroller" is open. */
export function useConnectorTriggerPolls(triggerId: string, enabled: boolean) {
  return useQuery({ queryKey: qk.connectorTriggerPolls(triggerId), queryFn: () => api.connectorTriggerPolls(triggerId), select: (d) => d.polls, enabled });
}

export function addConnectorTriggerPoll(qc: QueryClient, poll: ConnectorTriggerPoll): void {
  qc.setQueryData<ConnectorTriggerPollsResponse>(qk.connectorTriggerPolls(poll.triggerId), (old) =>
    old ? { polls: [poll, ...old.polls.filter((p) => p.id !== poll.id)] } : old,
  );
}

// ---- scan ----------------------------------------------------------------------------------------

/** The scan's settings carry no version: the last word (an event or an answer) wins, and a fetch refreshes. */
export function scanQuery(botId: string) {
  return { queryKey: qk.scan(botId), queryFn: (): Promise<ScanSettingsResponse> => api.scan(botId) };
}

export function useScan(botId: string) {
  return useQuery({ ...scanQuery(botId), select: (d) => d.scan });
}

export function setScan(qc: QueryClient, scan: ScanSettings): void {
  refetchIfFirstLoad(qc, qk.scan(scan.botId));
  qc.setQueryData<ScanSettingsResponse>(qk.scan(scan.botId), (old) => (old ? { scan } : old));
}

export function useScans(botId: string) {
  return useQuery({ queryKey: qk.scans(botId), queryFn: () => api.scans(botId), select: (d) => d.scans });
}

export type ScanRuns = ScanRunsResponse["scans"];

// ---- suggestions -----------------------------------------------------------------------------------

export type SuggestionsData = InfiniteData<SuggestionsResponse, string | null>;

/** A bot's suggestions, newest first, page by page. */
export function useBotSuggestions(botId: string) {
  const qc = useQueryClient();
  const key = qk.suggestions(botId);
  return useInfiniteQuery({
    queryKey: key,
    queryFn: async ({ pageParam }) => {
      const next = await api.botSuggestions(botId, { before: pageParam ?? undefined, limit: 30 });
      const held = qc.getQueryData<SuggestionsData>(key)?.pages.flatMap((p) => p.suggestions);
      const byId = new Map((held ?? []).map((s) => [s.id, s]));
      return {
        ...next,
        suggestions: next.suggestions.map((s) => {
          const h = byId.get(s.id);
          return h && h.updatedAt > s.updatedAt ? h : s;
        }),
      };
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextBefore,
  });
}

/** One suggestion (the row an accepted suggestion's run starts from links to it). */
export function useSuggestion(id: string | null) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: qk.suggestion(id ?? "none"),
    queryFn: async () => {
      const next = await api.suggestion(id!);
      const held = qc.getQueryData<SuggestionResponse>(qk.suggestion(id!));
      return held && held.suggestion.updatedAt > next.suggestion.updatedAt ? held : next;
    },
    enabled: id !== null,
    retry: false,
  });
}

/** A suggestion changed: in the bot's list, in Väntar på dig while it waits there. */
export function upsertSuggestion(qc: QueryClient, suggestion: Suggestion): void {
  qc.setQueryData<SuggestionResponse>(qk.suggestion(suggestion.id), (old) =>
    old && old.suggestion.updatedAt <= suggestion.updatedAt ? { suggestion } : old,
  );
  const key = qk.suggestions(suggestion.botId);
  refetchIfFirstLoad(qc, key);
  let placed = false;
  qc.setQueryData<SuggestionsData>(key, (old) => {
    if (!old) return old;
    const pages = old.pages.map((p) => {
      const i = p.suggestions.findIndex((s) => s.id === suggestion.id);
      if (i === -1) return p;
      placed = true;
      if (p.suggestions[i]!.updatedAt > suggestion.updatedAt) return p;
      const suggestions = p.suggestions.slice();
      suggestions[i] = suggestion;
      return { ...p, suggestions };
    });
    if (!placed && pages[0]) {
      // New: newest first, so it goes on top when it is newer than everything held.
      const first = pages[0];
      const newest = first.suggestions[0]?.createdAt ?? "";
      if (suggestion.createdAt >= newest) {
        placed = true;
        pages[0] = { ...first, suggestions: [suggestion, ...first.suggestions] };
      }
    }
    return { ...old, pages };
  });
  if (!placed) void refresh(qc, { queryKey: key });
  updateInbox(qc, (items) => {
    const i = items.findIndex((x) => x.kind === "suggestion" && x.suggestion.id === suggestion.id);
    if (i === -1) return items;
    const held = items[i]!;
    if (held.kind === "suggestion" && held.suggestion.updatedAt > suggestion.updatedAt) return items;
    if (suggestion.status !== "open") return items.filter((_, j) => j !== i);
    return items.map((x, j) => (j === i ? { kind: "suggestion", suggestion } : x));
  });
}

export function useSuggestionRules(botId: string) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: qk.suggestionRules(botId),
    queryFn: async () => {
      const next = await api.suggestionRules(botId);
      return { rules: mergeVersioned(qc.getQueryData<SuggestionRulesResponse>(qk.suggestionRules(botId))?.rules, next.rules) };
    },
    select: (d) => d.rules,
  });
}

export function upsertSuggestionRule(qc: QueryClient, rule: SuggestionRule): void {
  if (deleted.has(rule.id)) return;
  refetchIfFirstLoad(qc, qk.suggestionRules(rule.botId));
  qc.setQueryData<SuggestionRulesResponse>(qk.suggestionRules(rule.botId), (old) =>
    old ? { rules: upsertVersioned(old.rules, rule) } : old,
  );
}

export function removeSuggestionRule(qc: QueryClient, botId: string, ruleId: string): void {
  markDeleted(ruleId);
  qc.setQueryData<SuggestionRulesResponse>(qk.suggestionRules(botId), (old) =>
    old ? { rules: old.rules.filter((r) => r.id !== ruleId) } : old,
  );
}

// ---- notifications ------------------------------------------------------------------------------------

export type NotificationsData = InfiniteData<NotificationsResponse, string | null>;

/** Notifications that were marked read here after a list was fetched (the answer may predate it). */
const readHere = new Set<string>();
let allReadAt: string | null = null;

function applyRead(n: Notification): Notification {
  if (n.read) return n;
  return readHere.has(n.id) || (allReadAt !== null && n.deliveredAt <= allReadAt) ? { ...n, read: true } : n;
}

export function useNotifications(enabled = true) {
  const qc = useQueryClient();
  return useInfiniteQuery({
    queryKey: qk.notifications,
    queryFn: async ({ pageParam }) => {
      const next = await api.notifications(pageParam ?? undefined);
      const held = new Map(
        (qc.getQueryData<NotificationsData>(qk.notifications)?.pages ?? []).flatMap((p) => p.notifications).map((n) => [n.id, n]),
      );
      return {
        ...next,
        notifications: next.notifications.map((n) => applyRead(held.get(n.id)?.read ? { ...n, read: true } : n)),
      };
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextBefore,
    enabled,
  });
}

/** The bell's count; notification.* events carry the new count. */
export function useUnreadCount() {
  return useQuery({ queryKey: qk.unreadCount, queryFn: api.unreadCount, select: (d) => d.unreadCount });
}

export function setUnreadCount(qc: QueryClient, unreadCount: number): void {
  qc.setQueryData<UnreadCountResponse>(qk.unreadCount, { unreadCount });
}

export function addNotification(qc: QueryClient, notification: Notification, unreadCount: number): void {
  setUnreadCount(qc, unreadCount);
  refetchIfFirstLoad(qc, qk.notifications);
  qc.setQueryData<NotificationsData>(qk.notifications, (old) => {
    if (!old || !old.pages[0]) return old;
    if (old.pages.some((p) => p.notifications.some((n) => n.id === notification.id))) return old;
    const [first, ...rest] = old.pages;
    return { ...old, pages: [{ ...first, notifications: [notification, ...first.notifications] }, ...rest] };
  });
}

/** Marks notifications read in the cache (`ids` null = all delivered so far). */
export function markReadInCache(qc: QueryClient, ids: string[] | null, unreadCount: number | null): void {
  if (ids) for (const id of ids) readHere.add(id);
  else {
    // Everything delivered up to the newest one held (the hub's clock, not this browser's).
    const held = (qc.getQueryData<NotificationsData>(qk.notifications)?.pages ?? []).flatMap((p) => p.notifications);
    for (const n of held) readHere.add(n.id);
    const newest = held.reduce<string | null>((m, n) => (m === null || n.deliveredAt > m ? n.deliveredAt : m), null);
    if (newest && (allReadAt === null || newest > allReadAt)) allReadAt = newest;
  }
  if (unreadCount !== null) setUnreadCount(qc, unreadCount);
  qc.setQueryData<NotificationsData>(qk.notifications, (old) =>
    old
      ? {
          ...old,
          pages: old.pages.map((p) => ({
            ...p,
            notifications: p.notifications.map((n) => (ids === null || ids.includes(n.id) ? { ...n, read: true } : n)),
          })),
        }
      : old,
  );
}

/** The person's notification settings; only changed from here, so the latest answer wins. */
export function useNotificationSettings() {
  return useQuery({ queryKey: qk.notificationSettings, queryFn: api.notificationSettings, select: (d) => d.settings });
}

export function setNotificationSettings(qc: QueryClient, settings: NotificationSettings): void {
  qc.setQueryData<NotificationSettingsResponse>(qk.notificationSettings, { settings });
}

// ---- briefs -------------------------------------------------------------------------------------------

export function useBriefs() {
  const qc = useQueryClient();
  return useQuery({
    queryKey: qk.briefs,
    queryFn: async () => {
      const next = await api.briefs();
      const held = new Map((qc.getQueryData<BriefsResponse>(qk.briefs)?.briefs ?? []).map((b) => [b.id, b]));
      const fetched = new Set(next.briefs.map((b) => b.id));
      const newest = next.briefs[0]?.createdAt ?? "";
      return {
        briefs: [
          ...[...held.values()].filter((b) => !fetched.has(b.id) && b.createdAt > newest),
          ...next.briefs.map((b) => {
            const h = held.get(b.id);
            // A brief only goes from writing to done.
            return h && h.status === "done" && b.status === "writing" ? h : b;
          }),
        ],
      };
    },
    select: (d) => d.briefs,
  });
}

export function upsertBrief(qc: QueryClient, brief: Brief): void {
  refetchIfFirstLoad(qc, qk.briefs);
  qc.setQueryData<BriefsResponse>(qk.briefs, (old) => {
    if (!old) return old;
    const i = old.briefs.findIndex((b) => b.id === brief.id);
    if (i === -1) return { briefs: [brief, ...old.briefs] };
    if (old.briefs[i]!.status === "done" && brief.status === "writing") return old;
    const briefs = old.briefs.slice();
    briefs[i] = brief;
    return { briefs };
  });
}
