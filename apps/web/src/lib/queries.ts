"use client";

import {
  type InfiniteData,
  type InvalidateQueryFilters,
  type QueryClient,
  infiniteQueryOptions,
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  ACTIVE_RUN_STATUSES,
  parseRelayNotice,
  type AdminUser,
  type MeResponse,
  type Approval,
  type Bot,
  type BotPublic,
  type BotPublicResponse,
  type BotTool,
  type BotToolsResponse,
  type Connector,
  type ConnectorsResponse,
  type ColleagueBotsResponse,
  type AskAccessResponse,
  type BoardComment,
  type BoardPost,
  type BoardPostResponse,
  type BoardPostsResponse,
  type Group,
  type GroupsResponse,
  type Exchange,
  type ExchangeKind,
  type ExchangeResponse,
  type InboxItem,
  type InboxResponse,
  type Message,
  type MemoryState,
  type MessagesResponse,
  type ReportDecision,
  type Run,
  type RunDetailResponse,
  type RunsResponse,
  type SlackThread,
  type ToolCall,
  type UpdateBotRequest,
} from "@redaktionen/shared";
import { api, ApiError, type BoardFilters, type MessagesPageParam } from "./api";

/**
 * Marks queries stale and refetches them, like invalidateQueries, but also when a first load
 * (no data yet) is already running: invalidation does not cancel such a load, it joins it, and
 * that answer may have been read before the change (it then counts as fresh). Such queries are
 * invalidated once more after that load has landed.
 */
const refetchesAfterFirstLoad = new Set<string>();

export function refetchIfFirstLoad(qc: QueryClient, queryKey: readonly unknown[]): void {
  // An event for a query whose first load is still running has nowhere to go (no data yet),
  // and that load may have been read before the event: fetch once more after it lands (once,
  // however many events arrive meanwhile — deltas come many times a second).
  if (qc.getQueryData(queryKey) !== undefined || qc.getQueryState(queryKey)?.fetchStatus !== "fetching") return;
  const hash = JSON.stringify(queryKey);
  if (refetchesAfterFirstLoad.has(hash)) return;
  refetchesAfterFirstLoad.add(hash);
  void refresh(qc, { queryKey, exact: true }).finally(() => refetchesAfterFirstLoad.delete(hash));
}

// A refetch of a warm thread can have read its snapshot before a socket insert.
// Version comparisons only work for ids present in both copies. Recover missing
// inserts with one authoritative read, never by restoring potentially deleted data.
export function refetchIfInsertLost(qc: QueryClient, queryKey: readonly unknown[], present: () => boolean): void {
  const filters = { queryKey, exact: true };
  const cache = qc.getQueryCache();
  const query = cache.find(filters);
  if (!query || query.state.fetchStatus !== "fetching" || query.state.data === undefined) return;
  void query.promise?.then(() => {
    if (cache.find(filters) !== query || present()) return;
    // Share an existing read when several insertions were missed together.
    return qc.invalidateQueries(filters, { cancelRefetch: false });
  }, () => { /* An aborted or failed read did not replace the cache. */ });
}

export async function refresh(qc: QueryClient, filters: InvalidateQueryFilters = {}): Promise<void> {
  const firstLoads = qc
    .getQueryCache()
    .findAll(filters)
    .filter((q) => q.state.data === undefined && q.state.fetchStatus === "fetching");
  await qc.invalidateQueries(filters);
  // Prefetched queries have no observer yet. Invalidation alone doesn't wait for them.
  await Promise.allSettled(firstLoads.map((q) => q.promise));
  await Promise.all(firstLoads.map((q) => refresh(qc, { queryKey: q.queryKey, exact: true })));
}

/**
 * The single data layer: TanStack Query for every piece of server state. Realtime events
 * (src/lib/realtime-cache.ts) write into the same cache entries the hooks below read.
 */
export const qk = {
  me: ["me"] as const,
  authConfig: ["authConfig"] as const,
  devUsers: ["devUsers"] as const,
  users: ["users"] as const,
  settings: ["settings"] as const,
  models: ["models"] as const,
  bots: ["bots"] as const,
  colleagues: ["colleagues"] as const,
  publicBot: (id: string) => ["publicBot", id] as const,
  messages: (botId: string) => ["messages", botId] as const,
  queuedMessages: (botId: string) => ["queuedMessages", botId] as const,
  /** A group's thread: never under ["messages"], so no group message can land in a DM. */
  groupMessages: (groupId: string) => ["groupMessages", groupId] as const,
  groups: ["groups"] as const,
  sections: ["sections"] as const,
  /** Under ["board"]: every list (one per filter) and every post. */
  boardList: (filters: BoardFilters) => ["board", "list", filters] as const,
  boardPost: (id: string) => ["board", "post", id] as const,
  runs: (botId: string) => ["runs", botId] as const,
  run: (runId: string) => ["run", runId] as const,
  /** GET /inbox: everything waiting for you (Väntar på dig). */
  inbox: ["inbox"] as const,
  exchange: (id: string) => ["exchange", id] as const,
  /** Under ["exchanges", botId], so one invalidation refreshes both directions. */
  botExchanges: (botId: string, direction: "incoming" | "outgoing", kind: ExchangeKind) =>
    ["exchanges", botId, direction, kind] as const,
  askAccess: (botId: string) => ["askAccess", botId] as const,
  tools: (botId: string) => ["tools", botId] as const,
  memory: (botId: string | null, state: MemoryState = "active", sectionId?: string | null) =>
    ["memory", botId ?? "user", state, sectionId ?? null] as const,
  events: (botId: string) => ["events", botId] as const,
  outbox: ["outbox"] as const,
  connectors: ["connectors"] as const,
  // Proactivity (milestone 4): see src/lib/proactive-queries.ts.
  routines: (botId: string) => ["routines", botId] as const,
  routineRuns: (routineId: string) => ["routineRuns", routineId] as const,
  followups: (botId: string) => ["followups", botId] as const,
  webhooks: (botId: string) => ["webhooks", botId] as const,
  webhookEvents: (webhookId: string) => ["webhookEvents", webhookId] as const,
  boardTriggers: (botId: string) => ["boardTriggers", botId] as const,
  boardTriggerEvents: (triggerId: string) => ["boardTriggerEvents", triggerId] as const,
  // Connector triggers (M7 step C): new mail, new file.
  connectorTriggers: (botId: string) => ["connectorTriggers", botId] as const,
  connectorTriggerEvents: (triggerId: string) => ["connectorTriggerEvents", triggerId] as const,
  connectorTriggerPolls: (triggerId: string) => ["connectorTriggerPolls", triggerId] as const,
  connectorTriggerSources: (botId: string) => ["connectorTriggerSources", botId] as const,
  scan: (botId: string) => ["scan", botId] as const,
  scans: (botId: string) => ["scans", botId] as const,
  /** A bot's suggestions, newest first (paged): the day's shown ones and the rest. */
  suggestions: (botId: string) => ["suggestions", botId] as const,
  suggestion: (id: string) => ["suggestion", id] as const,
  suggestionRules: (botId: string) => ["suggestionRules", botId] as const,
  notifications: ["notifications", "list"] as const,
  unreadCount: ["notifications", "unread"] as const,
  notificationSettings: ["notificationSettings"] as const,
  briefs: ["briefs"] as const,
  // Everything automatic (M5 step C): one list for all own bots, with run times for the week.
  automations: ["automations"] as const,
  // Skills and files (milestone 5): see src/lib/skills-queries.ts.
  skills: (botId: string) => ["skills", botId] as const,
  skillVersions: (skillId: string) => ["skillVersions", skillId] as const,
  workspace: (path: string) => ["workspace", path] as const,
  // Browser and vault (milestone 5): see src/lib/browser-queries.ts.
  browser: ["browser"] as const,
  /** Every "Logga in åt mig" request of yours, newest first. */
  browserLogins: ["browserLogins"] as const,
  siteRules: (botId: string) => ["siteRules", botId] as const,
  vault: ["vault"] as const,
  /** Under ["vaultUsage"]: one list per login. */
  vaultUsage: (loginId: string) => ["vaultUsage", loginId] as const,
  // Self-improvement (milestone 6): see src/lib/improvement-queries.ts.
  reviewSettings: ["reviewSettings"] as const,
  reflection: (botId: string) => ["reflection", botId] as const,
  reflections: (botId: string) => ["reflections", botId] as const,
  improvements: (botId: string) => ["improvements", botId] as const,
  instructionVersions: (botId: string) => ["instructionVersions", botId] as const,
  /** Under ["metrics", botId]: one per period. */
  metrics: (botId: string, days: number) => ["metrics", botId, days] as const,
  // Slack (milestone 6 step B): see src/lib/slack-queries.ts.
  slack: (botId: string) => ["slack", botId] as const,
  /** "Anslut" (GET /bots/:id/slack/install). */
  slackInstall: (botId: string) => ["slack", botId, "install"] as const,
  /** External Slack bots the owner allowed (and seen ones), and the workspace bots to pick from. */
  slackExternal: (botId: string) => ["slack", botId, "external"] as const,
  slackWorkspaceBots: (botId: string) => ["slack", botId, "workspaceBots"] as const,
  slackThreads: (botId: string) => ["slackThreads", botId] as const,
  /** One Slack conversation, as a one-page thread (the same shape as a DM's pages). */
  slackThread: (id: string) => ["slackThread", id] as const,
  /** The conversation itself (title, place, participants, unread), kept live by slack_thread.updated. */
  slackThreadInfo: (id: string) => ["slackThreadInfo", id] as const,
  /** Unread Slack messages per bot of yours (GET /me/slack/unread), kept live by slack_unread.updated. */
  slackUnread: ["slackUnread"] as const,
  mySlack: ["mySlack"] as const,
  admin: {
    users: ["admin", "users"] as const,
    events: ["admin", "events"] as const,
    toolWishes: ["admin", "toolWishes"] as const,
    connectors: ["admin", "connectors"] as const,
    connectorTools: (id: string) => ["admin", "connectorTools", id] as const,
    triggerSources: (id: string) => ["admin", "triggerSources", id] as const,
    /** Under admin.connectors, so refreshing the list refreshes the counts too. */
    connectorUsage: (id: string) => ["admin", "connectors", id, "usage"] as const,
    settings: ["admin", "settings"] as const,
    providers: ["admin", "providers"] as const,
    models: ["admin", "models"] as const,
    blockedDomains: ["admin", "blockedDomains"] as const,
    slackWorkspace: ["admin", "slackWorkspace"] as const,
  },
};

/**
 * A thread as loaded so far: pages in time order (oldest page first). The previous page is
 * older (`nextBefore`), the next page newer (`nextAfter`). Normally the first load is the
 * newest page; a search jump replaces it with a page around the hit (see jumpToMessage).
 */
export type MessagesData = InfiniteData<MessagesResponse, MessagesPageParam>;

export function isActiveRun(run: Run): boolean {
  return (ACTIVE_RUN_STATUSES as readonly string[]).includes(run.status);
}

// ---- reads ---------------------------------------------------------------

export function useMe() {
  return useQuery({ queryKey: qk.me, queryFn: api.me, retry: false, staleTime: Infinity });
}

export function useDevUsers() {
  return useQuery({ queryKey: qk.devUsers, queryFn: api.devUsers, retry: false, staleTime: Infinity });
}

/**
 * A person as an admin sees them (the answer to POST/PATCH /admin/users, or user.changed): into Personer,
 * into the signed-in person when it is them, and the colleague lists and the account log refetch.
 */
export function storeAdminUser(qc: QueryClient, user: AdminUser): void {
  qc.setQueryData<{ users: AdminUser[] }>(qk.admin.users, (old) => {
    if (!old) return old;
    const exists = old.users.some((u) => u.id === user.id);
    return { users: exists ? old.users.map((u) => (u.id === user.id ? user : u)) : [...old.users, user] };
  });
  qc.setQueryData<MeResponse>(qk.me, (old) =>
    old && old.user.id === user.id ? { user: { id: user.id, name: user.name, email: user.email, role: user.role } } : old,
  );
  void qc.invalidateQueries({ queryKey: qk.users });
  void qc.invalidateQueries({ queryKey: qk.admin.events });
}

/** colleagues.changed: someone was added, renamed, switched off or on — every picker of people and bots refetches. */
export function refreshColleagues(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: qk.users });
  void qc.invalidateQueries({ queryKey: qk.colleagues });
}

/** Everyone in the company (GET /users). */
export function useUsers() {
  return useQuery({ queryKey: qk.users, queryFn: api.users, select: (d) => d.users, staleTime: 5 * 60_000 });
}

/** Your own user id, once signed in. */
export function useMeId(): string | undefined {
  return useMe().data?.user.id;
}

export function useSettings() {
  return useQuery({ queryKey: qk.settings, queryFn: api.settings, select: (d) => d.settings });
}

/** The hub's login mode, from GET /settings. */
export function useAuthMode() {
  return useQuery({ queryKey: qk.settings, queryFn: api.settings, select: (d) => d.authMode });
}

/** Admins only (absent for others): command connectors allowed, and the hub's OAuth redirect URL. */
export function useConnectorHubInfo() {
  return useQuery({
    queryKey: qk.settings,
    queryFn: api.settings,
    select: (d) => ({ commandsEnabled: d.connectorCommandsEnabled ?? false, oauthRedirectUri: d.oauthRedirectUri ?? null }),
  });
}

export function useModels() {
  return useQuery({ queryKey: qk.models, queryFn: api.models, select: (d) => d.models });
}

export function useBots() {
  return useQuery({ queryKey: qk.bots, queryFn: api.bots, select: (d) => d.bots });
}


export function useColleagueBots() {
  return useQuery({ queryKey: qk.colleagues, queryFn: api.colleagueBots, select: (d) => d.bots });
}

export function usePublicBot(botId: string, enabled: boolean) {
  return useQuery({
    queryKey: qk.publicBot(botId),
    queryFn: () => api.bot(botId),
    enabled,
    retry: false,
  });
}

export function useMessages(botId: string) {
  return useThreadPages(qk.messages(botId), (page) => api.messages(botId, page));
}

/** A group's thread, in its own cache entry (group.* events write here, never into a DM). */
export function useGroupMessages(groupId: string) {
  return useThreadPages(qk.groupMessages(groupId), (page) => api.groupMessages(groupId, page));
}

function useThreadPages(key: ThreadKey, fetchPage: (page: MessagesPageParam) => Promise<MessagesResponse>) {
  return useInfiniteQuery(threadOptions(useQueryClient(), key, fetchPage));
}

// Keep quick switches warm. Only unused queries are collected, so reading a
// long transcript never loses pages. Prefetch and mounted views must use the
// same lifetime because TanStack Query retains the longest gcTime seen.
const THREAD_GC_MS = 90_000;

function threadOptions(qc: QueryClient, key: ThreadKey, fetchPage: (page: MessagesPageParam) => Promise<MessagesResponse>) {
  return infiniteQueryOptions({
    queryKey: key,
    gcTime: THREAD_GC_MS,
    // A page fetched while run.updated events arrived must not put older run copies back.
    // Compare with the cache as it is when the answer lands (not when the fetch started): a
    // run.updated that arrived meanwhile is newer than the page.
    queryFn: async ({ pageParam }) => {
      const page = await fetchPage(pageParam);
      return keepNewerRunsInPage(qc.getQueryData<MessagesData>(key), page);
    },
    initialPageParam: {} as MessagesPageParam,
    getPreviousPageParam: (first): MessagesPageParam | undefined =>
      first.nextBefore ? { before: first.nextBefore } : undefined,
    getNextPageParam: (last): MessagesPageParam | undefined =>
      last.nextAfter ? { after: last.nextAfter } : undefined,
  });
}

/**
 * A Slack conversation (GET /slack/threads/:id) as a one-page thread, so the DM's timeline and
 * transcript show it. Its runs and the hub thread are remembered for the events that follow.
 */
export function useSlackThreadMessages(slackThreadId: string) {
  const qc = useQueryClient();
  return useThreadPages(qk.slackThread(slackThreadId), async () => {
    const d = await api.slackThread(slackThreadId);
    noteSlackThread(d.thread);
    qc.setQueryData(qk.slackThreadInfo(d.thread.id), d.thread);
    for (const r of d.runs) noteSlackRun(r);
    return { messages: d.messages, nextBefore: null, nextAfter: null, runs: d.runs, toolCalls: d.toolCalls, approvals: d.approvals };
  });
}

/** A thread loaded page by page: a bot's DM (useMessages) or a group (useGroupMessages). */
export type ThreadQuery = ReturnType<typeof useMessages>;

/**
 * Shows the page around a message (a search hit). When the message is already loaded this
 * does nothing; otherwise the loaded pages are replaced by one page centred on it, and
 * paging continues from there in both directions.
 */
export async function loadAroundMessage(qc: QueryClient, botId: string, messageId: string): Promise<void> {
  return loadAroundIn(qc, qk.messages(botId), messageId, (around) => api.messages(botId, { around }));
}

export async function loadAroundIn(
  qc: QueryClient,
  key: ThreadKey,
  messageId: string,
  fetchAround: (messageId: string) => Promise<MessagesResponse>,
): Promise<void> {
  const data = qc.getQueryData<MessagesData>(key);
  if (data?.pages.some((p) => p.messages.some((m) => m.id === messageId))) return;
  await qc.cancelQueries({ queryKey: key });
  const fetched = await fetchAround(messageId);
  const page = keepNewerRunsInPage(qc.getQueryData<MessagesData>(key), fetched);
  qc.setQueryData<MessagesData>(key, { pages: [page], pageParams: [{ around: messageId }] });
}

/** Back to the newest messages after a jump: drops the loaded pages and loads the newest page. */
export function resetToLatest(qc: QueryClient, botId: string): Promise<void> {
  return qc.resetQueries({ queryKey: qk.messages(botId), exact: true });
}

export function useRuns(botId: string) {
  return useQuery(runsOptions(useQueryClient(), botId));
}

/** Prime only missing conversation data. Never mark it read, warm connectors or refetch a history on hover. */
export function prefetchThread(qc: QueryClient, id: string, kind: "bot" | "group") {
  if (kind === "group") {
    const key = qk.groupMessages(id);
    if (!qc.getQueryData(key)) void qc.prefetchInfiniteQuery(threadOptions(qc, key, (page) => api.groupMessages(id, page)));
    return;
  }
  const key = qk.messages(id);
  if (!qc.getQueryData(key)) void qc.prefetchInfiniteQuery(threadOptions(qc, key, (page) => api.messages(id, page)));
  if (!qc.getQueryData(qk.runs(id))) void qc.prefetchQuery(runsOptions(qc, id));
}

function runsOptions(qc: QueryClient, botId: string) {
  return queryOptions({
    queryKey: qk.runs(botId),
    gcTime: THREAD_GC_MS,
    // A refetch that started before a run.updated must not put the older copy back: compare
    // with the cache as it is when the answer lands, not when the fetch started.
    queryFn: async () => {
      const next = await api.runs(botId);
      for (const r of next.runs) noteSlackRun(r);
      return keepNewerRunsInList(qc.getQueryData<RunsResponse>(qk.runs(botId)), next);
    },
    select: (d) => d.runs,
  });
}

/**
 * The DM's run that is queued, running or waiting for approval right now, if any. A run that
 * answers another bot's question (trigger "exchange") lives in the exchange view, and a turn in
 * a group (groupId) in the group: neither is the DM's.
 */
export function useActiveRun(botId: string): Run | undefined {
  const { data } = useRuns(botId);
  // A scan runs in a hidden thread of its own (no run.updated for it): never the DM's. Nor is a
  // Slack conversation's run: it is answered in Slack, not steered or stopped from the DM's composer.
  const active = data?.filter((r) => isActiveRun(r) && r.trigger !== "exchange" && r.trigger !== "scan" && r.trigger !== "slack" && r.groupId === null);
  // A quiet routine may start on a separate thread while the owner is chatting.
  // Its newer run must not displace the DM's typing indicator and stop target.
  return active?.find((r) => r.trigger !== "routine" || r.triggerMessageId !== null) ?? active?.[0];
}

/** A socket update can arrive while a detail GET is in flight. Timings only append. */
function latestRun(a: Run, b: Run): Run {
  const [fresh, other] = isNewer(a, b) ? [a, b] : [b, a];
  return (other.timings?.length ?? 0) > (fresh.timings?.length ?? 0)
    ? { ...fresh, timings: other.timings } : fresh;
}

/** One run with its tool calls, for the log tab (the transcript gets them with the messages). */
export function useRunDetail(runId: string | null) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: qk.run(runId ?? "none"),
    gcTime: THREAD_GC_MS,
    queryFn: async () => {
      const next = await api.run(runId!);
      const held = qc.getQueryData<RunDetailResponse>(qk.run(runId!));
      if (!held) return next;
      const merged = { ...next, run: latestRun(held.run, next.run) };
      if (held.approvalTimes?.length && next.approvalTimes) {
        const cards = new Map(next.approvalTimes.map((card) => [card.id, card]));
        for (const card of held.approvalTimes) {
          if (!cards.get(card.id)?.decidedAt) cards.set(card.id, card);
        }
        merged.approvalTimes = [...cards.values()];
      }
      return merged;
    },
    enabled: runId !== null,
  });
}

/** Everything waiting for you: approvals, colleagues' questions, connectors needing sign-in. */
export function useInbox() {
  return useQuery({ queryKey: qk.inbox, queryFn: api.inbox });
}

/**
 * One exchange (bot asks bot). The recipient's owner also gets `detail` (the steps); the
 * asker's owner only the summary. Kept live by exchange.updated, exchange.activity (the
 * recipient's steps) and approval.* events.
 */
export function useExchange(id: string | null) {
  return useQuery({
    queryKey: qk.exchange(id ?? "none"),
    queryFn: () => api.exchange(id!),
    enabled: id !== null,
    retry: false,
  });
}

export function useBotExchanges(botId: string, direction: "incoming" | "outgoing", kind: ExchangeKind) {
  return useInfiniteQuery({
    queryKey: qk.botExchanges(botId, direction, kind),
    queryFn: ({ pageParam }) => api.botExchanges(botId, { direction, kind, before: pageParam ?? undefined }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextBefore,
  });
}

/** Who may ask this bot (Frågor från kollegors bots). */
export function useAskAccess(botId: string) {
  return useQuery({ queryKey: qk.askAccess(botId), queryFn: () => api.askAccess(botId), select: (d) => d.access });
}

export function setAskAccess(qc: QueryClient, botId: string, res: AskAccessResponse): void {
  qc.setQueryData<AskAccessResponse>(qk.askAccess(botId), res);
}

/** Built-in tools (`tools`) and one group per enabled connector (`connectors`). */
export function useTools(botId: string, enabled = true) {
  return useQuery({ queryKey: qk.tools(botId), queryFn: () => api.tools(botId), enabled });
}

/** A bot's tool by its model-facing name, built-in or from a connector. */
export function findBotTool(data: BotToolsResponse | undefined, name: string): BotTool | undefined {
  if (!data) return undefined;
  return data.tools.find((t) => t.name === name) ?? data.connectors.flatMap((c) => c.tools).find((t) => t.name === name);
}

/** Every connector with your own connection status ("Koppla appar"). */
export function useConnectors() {
  return useQuery({ queryKey: qk.connectors, queryFn: api.connectors, select: (d) => d.connectors });
}

export function useAdminConnectors(enabled = true) {
  return useQuery({
    queryKey: qk.admin.connectors,
    queryFn: api.admin.connectors,
    select: (d) => d.connectors,
    enabled,
  });
}

export function useConnectorTools(connectorId: string) {
  return useQuery({
    queryKey: qk.admin.connectorTools(connectorId),
    queryFn: () => api.admin.connectorTools(connectorId),
    select: (d) => d.tools,
  });
}

/** Replaces one connector (with your status) in the cached list. */
export function upsertConnector(qc: QueryClient, connector: Connector): void {
  qc.setQueryData<ConnectorsResponse>(qk.connectors, (old) =>
    old ? { connectors: old.connectors.map((c) => (c.id === connector.id ? connector : c)) } : old,
  );
}

export function useMemory(botId: string | null, state: MemoryState = "active", sectionId?: string | null) {
  return useQuery({
    queryKey: qk.memory(botId, state, sectionId),
    queryFn: () => (botId ? api.memory({ botId, state }) : api.memory({ scope: "user", state })),
    select: (d) => d.notes,
  });
}

/** Unassigned notes have no current bot audience. Fetch only in the owner's recovery view. */
export function useOrphanedMemory(state: Exclude<MemoryState, "active">) {
  return useQuery({
    queryKey: ["memory", "unassigned", state],
    queryFn: () => api.memory({ state }),
    select: (data) => data.notes.filter((note) => note.orphaned),
  });
}

export function useBotEvents(botId: string) {
  return useInfiniteQuery({
    queryKey: qk.events(botId),
    queryFn: ({ pageParam }) => api.botEvents(botId, pageParam ?? undefined),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
}

/** Dev mode (AUTH_MODE=dev in the hub): dev-only views such as the mail outbox are shown. */
export function useDevMode(): boolean {
  return useAuthMode().data === "dev";
}

// ---- cache helpers shared by mutations and realtime ------------------------

export function upsertBot(qc: QueryClient, bot: Bot): void {
  qc.setQueryData<{ bots: Bot[] }>(qk.bots, (old) => {
    if (!old) return old;
    const i = old.bots.findIndex((b) => b.id === bot.id);
    if (i === -1) return { bots: [...old.bots, bot] };
    // A bot.updated read before a PATCH can arrive after its answer: it would flip the owner's change
    // back for a moment (the browser switch, the site rules under it). Every owner change bumps
    // updatedAt; status changes keep it, so an equal stamp is still news.
    if (Date.parse(bot.updatedAt) < Date.parse(old.bots[i]!.updatedAt)) return old;
    const bots = old.bots.slice();
    // Older payloads may not carry unreadCount yet: keep what we had.
    bots[i] = { ...old.bots[i], ...bot, unreadCount: bot.unreadCount ?? old.bots[i]!.unreadCount };
    return { bots };
  });
}

/** The owner read the thread: only the count changes (the rest of a held copy may be stale). */
export function markBotRead(qc: QueryClient, botId: string): void {
  qc.setQueryData<{ bots: Bot[] }>(qk.bots, (old) =>
    old ? { bots: old.bots.map((b) => (b.id === botId ? { ...b, unreadCount: 0 } : b)) } : old,
  );
}

/** Colleagues' bots, from bot.public_updated: archived ones leave the list. */
export function upsertColleagueBot(qc: QueryClient, bot: BotPublic): void {
  qc.setQueryData<ColleagueBotsResponse>(qk.colleagues, (old) => {
    if (!old) return old;
    const rest = old.bots.filter((b) => b.id !== bot.id);
    if (bot.archived) return rest.length === old.bots.length ? old : { bots: rest };
    const i = old.bots.findIndex((b) => b.id === bot.id);
    if (i === -1) return { bots: [...old.bots, bot] };
    const bots = old.bots.slice();
    bots[i] = bot;
    return { bots };
  });
  qc.setQueryData<BotPublicResponse>(qk.publicBot(bot.id), (old) =>
    old && "publicBot" in old ? { publicBot: bot } : old,
  );
}

/** True when `a` is a newer copy of the run than `b` (Run.updatedAt only moves forward). */
function isNewer(a: Run, b: Run): boolean {
  return a.updatedAt > b.updatedAt;
}

function newestRuns(runs: Iterable<Run>): Map<string, Run> {
  const map = new Map<string, Run>();
  for (const r of runs) {
    const held = map.get(r.id);
    if (!held || isNewer(r, held)) map.set(r.id, r);
  }
  return map;
}

function keepNewerRunsInList(old: RunsResponse | undefined, next: RunsResponse): RunsResponse {
  if (!old) return next;
  const held = newestRuns(old.runs);
  return { ...next, runs: next.runs.map((r) => { const h = held.get(r.id); return h && isNewer(h, r) ? h : r; }) };
}

/** True when the held copy of a message is further along than the fetched one. */
export function messageAhead(held: Message, fetched: Message): boolean {
  // A queued DM can be edited, cancelled or claimed while an older read is in flight.
  if (held.senderType === "user" && fetched.senderType === "user") {
    return Date.parse(held.updatedAt) > Date.parse(fetched.updatedAt) ||
      (!!held.runId && !fetched.runId) || (held.status === "stopped" && fetched.status !== "stopped");
  }
  if (fetched.status !== "streaming") return false;
  // Finished (message.completed) beats still streaming; while both stream, the copy with more
  // of the text (deltas already appended) wins.
  return held.status !== "streaming" || (held.text.length > fetched.text.length && held.text.startsWith(fetched.text));
}

/** A late page or message.completed must not re-open a decision made in this or another tab. */
export function keepReportDecision(held: Message, next: Message): Message {
  // Concurrent deliveries can complete out of order, including a late first page.
  if (held.webhookId && held.webhookId === next.webhookId && held.senderType === "bot" && held.text !== next.text) {
    const a = parseRelayNotice(held.text), b = parseRelayNotice(next.text);
    if (a && b && a.url === b.url && a.count > b.count) return held;
  }
  const previous = held.reportDecision;
  const incoming = next.reportDecision;
  if (previous?.options.some(o => o.id === "hide_comment") && incoming?.options.some(o => o.id === "check_comment")) {
    return { ...next, text: held.text, reportDecision: previous };
  }
  if (!previous?.selected && !previous?.draft) return next;
  if (!incoming) return { ...next, reportDecision: previous };
  const stale = previous.selected && (previous.selected !== incoming.selected || (previous.result && !incoming.result));
  const current = stale ? previous : incoming;
  const draft = previous.draft ?? incoming.draft;
  if (current === incoming && current.draft === draft) return next;
  return { ...next, reportDecision: { ...current, draft } };
}

/** Patch just the decision on the original report, preserving any concurrent feedback. */
export function storeReportDecision(qc: QueryClient, botId: string, messageId: string, decision: ReportDecision): void {
  updateInbox(qc, items => items.flatMap((item): InboxItem[] => {
    if (item.kind !== "report_decision" || item.botId !== botId || item.messageId !== messageId) return [item];
    return decision.selected ? [] : [{ ...item, decision }];
  }));
  qc.setQueryData<MessagesData>(qk.messages(botId), (old) => old && ({
    ...old,
    pages: old.pages.map((p) => {
      const i = p.messages.findIndex((m) => m.id === messageId);
      if (i < 0) return p;
      const held = p.messages[i]!;
      const messages = p.messages.slice();
      messages[i] = keepReportDecision(held, { ...held, reportDecision: decision });
      return { ...p, messages };
    }),
  }));
}

/**
 * Merges a fetched page with what the cache holds when the answer lands: the answer may have
 * been read before events that arrived meanwhile. Newer runs and messages further along are
 * kept, and tool calls and cards of the page's runs that the answer lacks (they are never
 * deleted) or that the cache holds in a later state.
 */
function keepNewerRunsInPage(old: MessagesData | undefined, page: MessagesResponse): MessagesResponse {
  if (!old) return page;
  const held = newestRuns(old.pages.flatMap((p) => p.runs));
  const heldMessages = new Map(old.pages.flatMap((p) => p.messages).map((m) => [m.id, m]));
  // Runs the page's messages refer to but the answer lacks (read before the run was linked).
  const fetchedRuns = new Set(page.runs.map((r) => r.id));
  const missingRuns = [...new Set(page.messages.map((m) => m.runId ?? heldMessages.get(m.id)?.runId).filter((id): id is string => !!id && !fetchedRuns.has(id)))]
    .map((id) => held.get(id))
    .filter((r): r is Run => r !== undefined);
  const runIds = new Set([...fetchedRuns, ...missingRuns.map((r) => r.id)]);
  const heldCalls = old.pages.flatMap((p) => p.toolCalls).filter((t) => runIds.has(t.runId));
  const heldCards = old.pages.flatMap((p) => p.approvals).filter((a) => runIds.has(a.runId));
  const calls = new Map(page.toolCalls.map((t) => [t.id, t]));
  for (const t of heldCalls) {
    const f = calls.get(t.id);
    if (!f || (f.finishedAt === null && t.finishedAt !== null)) calls.set(t.id, t);
  }
  const cards = new Map(page.approvals.map((a) => [a.id, a]));
  for (const a of heldCards) {
    const f = cards.get(a.id);
    if (!f || (f.status === "pending" && a.status !== "pending")) cards.set(a.id, a);
  }
  return {
    ...page,
    runs: [...page.runs.map((r) => { const h = held.get(r.id); return h && isNewer(h, r) ? h : r; }), ...missingRuns],
    messages: page.messages.map((m) => {
      const held = heldMessages.get(m.id);
      if (!held) return m;
      return messageAhead(held, m) ? held : keepReportDecision(held, m);
    }),
    toolCalls: [...calls.values()],
    approvals: [...cards.values()],
  };
}

/**
 * Applies a change to the pages of a thread that hold a run: the page whose `runs` include
 * it, else the newest page if it reaches the end of the thread (a run that has just started).
 */
function updateRunPages(
  qc: QueryClient,
  key: ThreadKey,
  runId: string,
  update: (page: MessagesResponse) => MessagesResponse,
  pruneQuiet = false,
): void {
  refetchIfFirstLoad(qc, key);
  qc.setQueryData<MessagesData>(key, (old) => {
    if (!old || old.pages.length === 0) return old;
    // A watch can finish every minute without ever posting to chat. Its log lives
    // separately. Keep its chat context only if a message or approval needs it,
    // checking all loaded pages because a single run may span several of them.
    if (pruneQuiet && !old.pages.some((p) => p.messages.some((m) => m.runId === runId) || p.approvals.some((a) => a.runId === runId))) {
      const pages = old.pages.map((p) => {
        const runs = p.runs.filter((r) => r.id !== runId);
        const toolCalls = p.toolCalls.filter((t) => t.runId !== runId);
        return runs.length === p.runs.length && toolCalls.length === p.toolCalls.length ? p : { ...p, runs, toolCalls };
      });
      return { ...old, pages };
    }
    const holding = old.pages.map((p) => p.runs.some((r) => r.id === runId));
    if (!holding.some(Boolean)) {
      const last = old.pages.length - 1;
      if (old.pages[last]!.nextAfter !== null) return old;
      holding[last] = true;
    }
    return { ...old, pages: old.pages.map((p, i) => (holding[i] ? update(p) : p)) };
  });
}

function finishedQuietRun(run: Run): boolean {
  return run.trigger === "routine" && run.triggerMessageId === null && !isActiveRun(run);
}

function replaceById<T extends { id: string }>(list: T[], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  if (i === -1) return [...list, item];
  const out = list.slice();
  out[i] = item;
  return out;
}

/** The cache key of a thread: a bot's DM, a group, or a Slack conversation (read only). */
export type ThreadKey = ReturnType<typeof qk.messages> | ReturnType<typeof qk.groupMessages> | ReturnType<typeof qk.slackThread>;

/**
 * Slack conversations (milestone 6 step B): their runs, tool calls and cards come as the usual
 * events, with nothing but the run (run.slackThreadId) or the hub thread (approval.threadId) to say
 * they are not the DM's. What is known is remembered here (only ids), so they land in their Slack
 * conversation's cache and never in the DM.
 */
const slackThreadOfRun = new Map<string, string>();
const slackThreadOfHubThread = new Map<string, string>();
const slackThreadsById = new Map<string, SlackThread>();
export function noteSlackThread(thread: SlackThread): void {
  slackThreadOfHubThread.set(thread.threadId, thread.id);
  slackThreadsById.set(thread.id, thread);
}
/** The Slack conversation of a hub thread or run, when it has been seen. */
export function slackThreadIdOf(o: { threadId?: string | null; runId?: string | null }): string | undefined {
  return (o.runId ? slackThreadOfRun.get(o.runId) : undefined) ?? (o.threadId ? slackThreadOfHubThread.get(o.threadId) : undefined);
}
/** A Slack conversation seen in a list, an opened conversation or a realtime event. */
export function knownSlackThread(id: string): SlackThread | undefined {
  return slackThreadsById.get(id);
}
export function noteSlackRun(run: Pick<Run, "id" | "slackThreadId">): void {
  if (run.slackThreadId) slackThreadOfRun.set(run.id, run.slackThreadId);
}

/** Where a run's messages live: its Slack conversation, its group's thread, or the bot's DM. */
function runThreadKey(o: { botId: string; groupId: string | null; runId?: string; slackThreadId?: string | null; threadId?: string }): ThreadKey {
  const slack =
    o.slackThreadId ?? (o.runId ? slackThreadOfRun.get(o.runId) : undefined) ?? (o.threadId ? slackThreadOfHubThread.get(o.threadId) : undefined);
  if (slack) return qk.slackThread(slack);
  return o.groupId ? qk.groupMessages(o.groupId) : qk.messages(o.botId);
}

/** The DM's own thread id, as its loaded messages say (to keep cards of other threads out). */
export function dmThreadId(qc: QueryClient, botId: string): string | null {
  const data = qc.getQueryData<MessagesData>(qk.messages(botId));
  for (const p of data?.pages ?? []) for (const m of p.messages) return m.threadId;
  return null;
}

/** A tool call in a DM (botId) or in a group (groupId given: group.tool_call.*). */
export function upsertToolCall(qc: QueryClient, botId: string, toolCall: ToolCall, groupId: string | null = null): void {
  refetchIfFirstLoad(qc, qk.run(toolCall.runId));
  const known = qc.getQueryData<RunsResponse>(qk.runs(botId))?.runs.find((r) => r.id === toolCall.runId);
  if (known) noteSlackRun(known);
  updateRunPages(qc, runThreadKey({ botId, groupId, runId: toolCall.runId }), toolCall.runId,
    (p) => ({ ...p, toolCalls: replaceById(p.toolCalls, toolCall) }), known && finishedQuietRun(known));
  qc.setQueryData<RunDetailResponse>(qk.run(toolCall.runId), (old) =>
    old ? { ...old, toolCalls: replaceById(old.toolCalls, toolCall) } : old,
  );
}

export function upsertApproval(qc: QueryClient, approval: Approval): void {
  // Only update details a person has already opened. Never put card content into the metrics.
  refetchIfFirstLoad(qc, qk.run(approval.runId));
  qc.setQueryData<RunDetailResponse>(qk.run(approval.runId), (old) => {
    if (!old?.approvalTimes) return old;
    const { id, createdAt, decidedAt } = approval;
    if (!decidedAt && old.approvalTimes.some((w) => w.id === id && w.decidedAt)) return old;
    return { ...old, approvalTimes: replaceById(old.approvalTimes, { id, createdAt, decidedAt }) };
  });
  if (approval.exchangeId) {
    // A card in an exchange: it belongs to the exchange view, never to the bot's DM.
    qc.setQueryData<ExchangeResponse>(qk.exchange(approval.exchangeId), (old) =>
      old?.detail ? { ...old, detail: { ...old.detail, approvals: replaceById(old.detail.approvals, approval) } } : old,
    );
  } else {
    const key = runThreadKey({ ...approval, runId: approval.runId });
    // A card of a thread that is not the DM (a Slack conversation not seen yet) never goes in the DM.
    const dm = key[0] === "messages" ? dmThreadId(qc, approval.botId) : null;
    if (!dm || dm === approval.threadId) {
      updateRunPages(qc, key, approval.runId, (p) => ({ ...p, approvals: replaceById(p.approvals, approval) }));
    }
  }
  updateInbox(qc, (items) => {
    const rest = items.filter((i) => !(i.kind === "approval" && i.approval.id === approval.id));
    if (approval.status !== "pending") return rest;
    // A held item keeps its asker/group; a new one comes with the refetch after inbox.updated
    // (only the hub knows who asked or which group it is).
    return items.map((i) => (i.kind === "approval" && i.approval.id === approval.id ? { ...i, approval } : i));
  });
  if (approval.status === "pending") void refresh(qc, { queryKey: qk.inbox });
}

/** Changes the cached inbox's items; the count follows the items. */
export function updateInbox(qc: QueryClient, change: (items: InboxItem[]) => InboxItem[]): void {
  qc.setQueryData<InboxResponse>(qk.inbox, (old) => {
    if (!old) return old;
    const items = change(old.items);
    return items === old.items ? old : { items, count: items.length };
  });
}

/**
 * An exchange changed (exchange.updated, or a decision you made): the summary everywhere it is
 * held, and the inbox card for a colleague's question while it waits for you.
 */
export function upsertExchange(qc: QueryClient, exchange: Exchange): void {
  qc.setQueryData<ExchangeResponse>(qk.exchange(exchange.id), (old) =>
    // Only where it is loaded: a summary alone must not stand in for the recipient's full view.
    !old || old.exchange.updatedAt > exchange.updatedAt ? old : { ...old, exchange },
  );
  updateInbox(qc, (items) => {
    const i = items.findIndex((x) => x.kind === "ask_permission" && x.exchange.id === exchange.id);
    if (i === -1) return items;
    if (exchange.status !== "awaiting_permission") return items.filter((_, j) => j !== i);
    return items.map((x, j) => (j === i ? { kind: "ask_permission", exchange } : x));
  });
}

/** Writes a run everywhere it is held, unless a newer copy (by updatedAt) is already there. */
export function upsertRun(qc: QueryClient, run: Run): void {
  const previous = qc.getQueryData<RunsResponse>(qk.runs(run.botId))?.runs.find((r) => r.id === run.id);
  if (previous && isNewer(previous, run)) return;
  if (isActiveRun(run)) refetchIfFirstLoad(qc, qk.run(run.id));
  noteSlackRun(run);
  refetchIfFirstLoad(qc, qk.runs(run.botId));
  if (!previous) refetchIfInsertLost(qc, qk.runs(run.botId), () =>
    !!qc.getQueryData<RunsResponse>(qk.runs(run.botId))?.runs.some((r) => r.id === run.id));
  qc.setQueryData<RunsResponse>(qk.runs(run.botId), (old) => {
    if (!old) return old;
    const i = old.runs.findIndex((r) => r.id === run.id);
    const runs = i === -1 ? [run, ...old.runs] : old.runs.slice();
    if (i !== -1) runs[i] = run;
    // Match the history window of GET /runs without evicting any active runs.
    return { runs: runs.length > 30 ? runs.filter((r, index) => index < 30 || !finishedQuietRun(r)) : runs };
  });
  qc.setQueryData<RunDetailResponse>(qk.run(run.id), (old) => {
    if (!old || isNewer(old.run, run)) return old;
    return { ...old, run: latestRun(old.run, run) };
  });
  updateRunPages(qc, runThreadKey({ ...run, runId: run.id }), run.id, (p) => {
    const held = p.runs.find((r) => r.id === run.id);
    return held && isNewer(held, run) ? p : { ...p, runs: replaceById(p.runs, run) };
  }, finishedQuietRun(run));
}

// ---- mutations -----------------------------------------------------------

export function useUpdateBot(botId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: UpdateBotRequest) => api.updateBot(botId, body),
    onSuccess: (res) => upsertBot(qc, res.bot),
  });
}

/** Pause, resume, archive, unarchive: the hub answers with bot.updated too, but refetch to be safe. */
export function useBotAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ botId, action }: { botId: string; action: "pause" | "resume" | "archive" | "unarchive" }) => {
      switch (action) {
        case "pause":
          return api.pauseBot(botId);
        case "resume":
          return api.resumeBot(botId);
        case "archive":
          return api.archiveBot(botId);
        case "unarchive":
          return api.unarchiveBot(botId);
      }
    },
    onSettled: () => refresh(qc, { queryKey: qk.bots }),
  });
}


// ---- group chats -----------------------------------------------------------

/** Your groups (archived too), latest activity first. */
/** The person's own sections (headings for their bots in the sidebar), in order. */
export function useSections() {
  return useQuery({ queryKey: qk.sections, queryFn: api.sections, select: (d) => d.sections });
}

export function useGroups() {
  const qc = useQueryClient();
  return useQuery({
    queryKey: qk.groups,
    queryFn: async () => {
      const next = await api.groups();
      const current = qc.getQueryData<GroupsResponse>(qk.groups);
      if (!current) return next;
      const held = new Map(current.groups.map((g) => [g.id, g]));
      return { ...next, groups: next.groups.map((g) => newerGroup(held.get(g.id), g)).sort(byActivity) };
    },
    select: (d) => d.groups,
  });
}

function newerGroup(held: Group | undefined, incoming: Group): Group {
  if (!held) return incoming;
  if (held.updatedAt !== incoming.updatedAt) return held.updatedAt > incoming.updatedAt ? held : incoming;
  return (held.observedAt ?? 0) > (incoming.observedAt ?? 0) ? held : incoming;
}

function byActivity(a: Group, b: Group): number {
  const x = a.lastMessageAt ?? a.createdAt;
  const y = b.lastMessageAt ?? b.createdAt;
  return x < y ? 1 : x > y ? -1 : 0;
}

/** Writes a group into the list (group.updated, or an answer from the hub), newest copy wins. */
export function upsertGroup(qc: QueryClient, group: Group): void {
  qc.setQueryData<GroupsResponse>(qk.groups, (old) => {
    if (!old) return old;
    const held = old.groups.find((g) => g.id === group.id);
    if (newerGroup(held, group) === held) return old;
    return { groups: replaceById(old.groups, group).sort(byActivity) };
  });
}

export function removeGroup(qc: QueryClient, groupId: string): void {
  qc.setQueryData<GroupsResponse>(qk.groups, (old) => (old ? { groups: old.groups.filter((g) => g.id !== groupId) } : old));
  qc.removeQueries({ queryKey: qk.groupMessages(groupId) });
}

// ---- the board -------------------------------------------------------------

export type BoardData = InfiniteData<BoardPostsResponse, string | undefined>;

export function useBoard(filters: BoardFilters) {
  return useInfiniteQuery({
    queryKey: qk.boardList(filters),
    queryFn: ({ pageParam }) => api.board({ ...filters, ...(pageParam ? { before: pageParam } : {}) }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextBefore ?? undefined,
  });
}

export function useBoardPost(id: string | null) {
  return useQuery({
    queryKey: qk.boardPost(id ?? "none"),
    queryFn: () => api.boardPost(id!),
    enabled: id !== null,
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 2,
  });
}

/**
 * A post changed (board.updated or an answer from the hub): replaced wherever it is held.
 * The lists are refetched too, since the change can move it in or out of a filter.
 */
export function upsertBoardPost(qc: QueryClient, post: BoardPost): void {
  qc.setQueryData<BoardPostResponse>(qk.boardPost(post.id), (old) =>
    old && old.post.updatedAt <= post.updatedAt ? { ...old, post } : old,
  );
  qc.setQueriesData<BoardData>({ queryKey: ["board", "list"] }, (old) =>
    old ? { ...old, pages: old.pages.map((p) => ({ ...p, posts: p.posts.map((x) => (x.id === post.id && x.updatedAt <= post.updatedAt ? post : x)) })) } : old,
  );
  void refresh(qc, { queryKey: ["board", "list"] });
}

export function removeBoardPost(qc: QueryClient, postId: string): void {
  qc.setQueriesData<BoardData>({ queryKey: ["board", "list"] }, (old) =>
    old ? { ...old, pages: old.pages.map((p) => ({ ...p, posts: p.posts.filter((x) => x.id !== postId) })) } : old,
  );
  void refresh(qc, { queryKey: qk.boardPost(postId) });
}

export function addBoardComment(qc: QueryClient, postId: string, comment: BoardComment): void {
  qc.setQueryData<BoardPostResponse>(qk.boardPost(postId), (old) =>
    !old || old.comments.some((c) => c.id === comment.id)
      ? old
      : { post: { ...old.post, commentCount: old.post.commentCount + 1 }, comments: [...old.comments, comment] },
  );
  void refresh(qc, { queryKey: ["board", "list"] });
}
