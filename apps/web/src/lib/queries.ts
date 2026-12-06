"use client";

import {
  type InfiniteData,
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  ACTIVE_RUN_STATUSES,
  type Approval,
  type Bot,
  type BotPublic,
  type BotPublicResponse,
  type BotTool,
  type BotToolsResponse,
  type Connector,
  type ConnectorsResponse,
  type ColleagueBotsResponse,
  type MessagesResponse,
  type Run,
  type RunDetailResponse,
  type RunsResponse,
  type ToolCall,
  type UpdateBotRequest,
} from "@redaktionen/shared";
import { api, type MessagesPageParam } from "./api";

/**
 * The single data layer: TanStack Query for every piece of server state. Realtime events
 * (src/lib/realtime-cache.ts) write into the same cache entries the hooks below read.
 */
export const qk = {
  me: ["me"] as const,
  devUsers: ["devUsers"] as const,
  settings: ["settings"] as const,
  models: ["models"] as const,
  bots: ["bots"] as const,
  colleagues: ["colleagues"] as const,
  publicBot: (id: string) => ["publicBot", id] as const,
  messages: (botId: string) => ["messages", botId] as const,
  runs: (botId: string) => ["runs", botId] as const,
  run: (runId: string) => ["run", runId] as const,
  pendingApprovals: ["approvals", "pending"] as const,
  tools: (botId: string) => ["tools", botId] as const,
  memory: (botId: string | null) => ["memory", botId ?? "user"] as const,
  events: (botId: string) => ["events", botId] as const,
  outbox: ["outbox"] as const,
  connectors: ["connectors"] as const,
  admin: {
    connectors: ["admin", "connectors"] as const,
    connectorTools: (id: string) => ["admin", "connectorTools", id] as const,
    /** Under admin.connectors, so refreshing the list refreshes the counts too. */
    connectorUsage: (id: string) => ["admin", "connectors", id, "usage"] as const,
    settings: ["admin", "settings"] as const,
    providers: ["admin", "providers"] as const,
    models: ["admin", "models"] as const,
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
  const qc = useQueryClient();
  return useInfiniteQuery({
    queryKey: qk.messages(botId),
    // A page fetched while run.updated events arrived must not put older run copies back.
    queryFn: async ({ pageParam }) =>
      keepNewerRunsInPage(qc.getQueryData<MessagesData>(qk.messages(botId)), await api.messages(botId, pageParam)),
    initialPageParam: {} as MessagesPageParam,
    getPreviousPageParam: (first): MessagesPageParam | undefined =>
      first.nextBefore ? { before: first.nextBefore } : undefined,
    getNextPageParam: (last): MessagesPageParam | undefined =>
      last.nextAfter ? { after: last.nextAfter } : undefined,
  });
}

/**
 * Shows the page around a message (a search hit). When the message is already loaded this
 * does nothing; otherwise the loaded pages are replaced by one page centred on it, and
 * paging continues from there in both directions.
 */
export async function loadAroundMessage(qc: QueryClient, botId: string, messageId: string): Promise<void> {
  const key = qk.messages(botId);
  const data = qc.getQueryData<MessagesData>(key);
  if (data?.pages.some((p) => p.messages.some((m) => m.id === messageId))) return;
  await qc.cancelQueries({ queryKey: key });
  const page = keepNewerRunsInPage(data, await api.messages(botId, { around: messageId }));
  qc.setQueryData<MessagesData>(key, { pages: [page], pageParams: [{ around: messageId }] });
}

/** Back to the newest messages after a jump: drops the loaded pages and loads the newest page. */
export function resetToLatest(qc: QueryClient, botId: string): Promise<void> {
  return qc.resetQueries({ queryKey: qk.messages(botId), exact: true });
}

export function useRuns(botId: string) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: qk.runs(botId),
    // A refetch that started before a run.updated must not put the older copy back.
    queryFn: async () => keepNewerRunsInList(qc.getQueryData<RunsResponse>(qk.runs(botId)), await api.runs(botId)),
    select: (d) => d.runs,
  });
}

/** The run that is queued, running or waiting for approval right now, if any. */
export function useActiveRun(botId: string): Run | undefined {
  const { data } = useRuns(botId);
  return data?.find(isActiveRun);
}

/** One run with its tool calls, for the log tab (the transcript gets them with the messages). */
export function useRunDetail(runId: string | null) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: qk.run(runId ?? "none"),
    queryFn: async () => {
      const next = await api.run(runId!);
      const held = qc.getQueryData<RunDetailResponse>(qk.run(runId!));
      return held && isNewer(held.run, next.run) ? { ...next, run: held.run } : next;
    },
    enabled: runId !== null,
  });
}

export function usePendingApprovals() {
  return useQuery({
    queryKey: qk.pendingApprovals,
    queryFn: () => api.approvals({ status: "pending" }),
    select: (d) => d.approvals,
  });
}

/** Built-in tools (`tools`) and one group per enabled connector (`connectors`). */
export function useTools(botId: string) {
  return useQuery({ queryKey: qk.tools(botId), queryFn: () => api.tools(botId) });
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

export function useMemory(botId: string | null) {
  return useQuery({
    queryKey: qk.memory(botId),
    queryFn: () => (botId ? api.memory({ botId }) : api.memory({ scope: "user" })),
    select: (d) => d.notes,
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
    const bots = old.bots.slice();
    // Older payloads may not carry unreadCount yet: keep what we had.
    bots[i] = { ...old.bots[i], ...bot, unreadCount: bot.unreadCount ?? old.bots[i]!.unreadCount };
    return { bots };
  });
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

function keepNewerRunsInPage(old: MessagesData | undefined, page: MessagesResponse): MessagesResponse {
  if (!old) return page;
  const held = newestRuns(old.pages.flatMap((p) => p.runs));
  return { ...page, runs: page.runs.map((r) => { const h = held.get(r.id); return h && isNewer(h, r) ? h : r; }) };
}

/**
 * Applies a change to the pages of a thread that hold a run: the page whose `runs` include
 * it, else the newest page if it reaches the end of the thread (a run that has just started).
 */
function updateRunPages(
  qc: QueryClient,
  botId: string,
  runId: string,
  update: (page: MessagesResponse) => MessagesResponse,
): void {
  qc.setQueryData<MessagesData>(qk.messages(botId), (old) => {
    if (!old || old.pages.length === 0) return old;
    const holding = old.pages.map((p) => p.runs.some((r) => r.id === runId));
    if (!holding.some(Boolean)) {
      const last = old.pages.length - 1;
      if (old.pages[last]!.nextAfter !== null) return old;
      holding[last] = true;
    }
    return { ...old, pages: old.pages.map((p, i) => (holding[i] ? update(p) : p)) };
  });
}

function replaceById<T extends { id: string }>(list: T[], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  if (i === -1) return [...list, item];
  const out = list.slice();
  out[i] = item;
  return out;
}

export function upsertToolCall(qc: QueryClient, botId: string, toolCall: ToolCall): void {
  updateRunPages(qc, botId, toolCall.runId, (p) => ({ ...p, toolCalls: replaceById(p.toolCalls, toolCall) }));
  qc.setQueryData<RunDetailResponse>(qk.run(toolCall.runId), (old) =>
    old ? { ...old, toolCalls: replaceById(old.toolCalls, toolCall) } : old,
  );
}

export function upsertApproval(qc: QueryClient, approval: Approval): void {
  updateRunPages(qc, approval.botId, approval.runId, (p) => ({ ...p, approvals: replaceById(p.approvals, approval) }));
  qc.setQueryData<{ approvals: Approval[] }>(qk.pendingApprovals, (old) => {
    if (!old) return old;
    const rest = old.approvals.filter((a) => a.id !== approval.id);
    return { approvals: approval.status === "pending" ? [approval, ...rest] : rest };
  });
}

/** Writes a run everywhere it is held, unless a newer copy (by updatedAt) is already there. */
export function upsertRun(qc: QueryClient, run: Run): void {
  qc.setQueryData<RunsResponse>(qk.runs(run.botId), (old) => {
    if (!old) return old;
    const i = old.runs.findIndex((r) => r.id === run.id);
    if (i === -1) return { runs: [run, ...old.runs] };
    if (isNewer(old.runs[i]!, run)) return old;
    const runs = old.runs.slice();
    runs[i] = run;
    return { runs };
  });
  qc.setQueryData<RunDetailResponse>(qk.run(run.id), (old) => (old && !isNewer(old.run, run) ? { ...old, run } : old));
  updateRunPages(qc, run.botId, run.id, (p) => {
    const held = p.runs.find((r) => r.id === run.id);
    return held && isNewer(held, run) ? p : { ...p, runs: replaceById(p.runs, run) };
  });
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
    onSettled: () => qc.invalidateQueries({ queryKey: qk.bots }),
  });
}

