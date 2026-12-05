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
  type MessagesResponse,
  type Run,
  type UpdateBotRequest,
} from "@redaktionen/shared";
import { api, ApiError } from "./api";

/**
 * The single data layer: TanStack Query for every piece of server state. Realtime events
 * (src/lib/realtime-cache.ts) write into the same cache entries the hooks below read.
 */
export const qk = {
  me: ["me"] as const,
  devUsers: ["devUsers"] as const,
  settings: ["settings"] as const,
  models: ["models"] as const,
  users: ["users"] as const,
  bots: ["bots"] as const,
  colleagues: ["colleagues"] as const,
  publicBot: (id: string) => ["publicBot", id] as const,
  messages: (botId: string) => ["messages", botId] as const,
  runs: (botId: string) => ["runs", botId] as const,
  run: (runId: string) => ["run", runId] as const,
  approvals: (botId: string) => ["approvals", "bot", botId] as const,
  pendingApprovals: ["approvals", "pending"] as const,
  tools: (botId: string) => ["tools", botId] as const,
  memory: (botId: string | null) => ["memory", botId ?? "user"] as const,
  events: (botId: string) => ["events", botId] as const,
  outbox: ["outbox"] as const,
  admin: {
    settings: ["admin", "settings"] as const,
    providers: ["admin", "providers"] as const,
    models: ["admin", "models"] as const,
  },
};

export type MessagesData = InfiniteData<MessagesResponse, string | null>;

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

export function useModels() {
  return useQuery({ queryKey: qk.models, queryFn: api.models, select: (d) => d.models });
}

export function useBots() {
  return useQuery({ queryKey: qk.bots, queryFn: api.bots, select: (d) => d.bots });
}

export function useBot(botId: string | null): Bot | undefined {
  const { data } = useBots();
  return botId ? data?.find((b) => b.id === botId) : undefined;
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
  return useInfiniteQuery({
    queryKey: qk.messages(botId),
    queryFn: ({ pageParam }) => api.messages(botId, pageParam ?? undefined),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextBefore,
  });
}

export function useRuns(botId: string) {
  return useQuery({ queryKey: qk.runs(botId), queryFn: () => api.runs(botId), select: (d) => d.runs });
}

/** The run that is queued, running or waiting for approval right now, if any. */
export function useActiveRun(botId: string): Run | undefined {
  const { data } = useRuns(botId);
  return data?.find(isActiveRun);
}

export function useRunDetail(runId: string | null) {
  return useQuery({
    queryKey: qk.run(runId ?? "none"),
    queryFn: () => api.run(runId!),
    enabled: runId !== null,
  });
}

export function useBotApprovals(botId: string) {
  return useQuery({
    queryKey: qk.approvals(botId),
    queryFn: () => api.approvals({ botId }),
    select: (d) => d.approvals,
  });
}

export function usePendingApprovals() {
  return useQuery({
    queryKey: qk.pendingApprovals,
    queryFn: () => api.approvals({ status: "pending" }),
    select: (d) => d.approvals,
  });
}

export function useTools(botId: string) {
  return useQuery({ queryKey: qk.tools(botId), queryFn: () => api.tools(botId), select: (d) => d.tools });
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
    getNextPageParam: (last) => (last.events.length < 50 ? null : (last.events.at(-1)?.createdAt ?? null)),
  });
}

/** Dev mode is on when the hub answers /auth/dev-users. */
export function useDevMode(): boolean {
  const { data } = useDevUsers();
  return data !== undefined;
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

export function upsertApproval(qc: QueryClient, approval: Approval): void {
  qc.setQueryData<{ approvals: Approval[] }>(qk.approvals(approval.botId), (old) => {
    if (!old) return old;
    const rest = old.approvals.filter((a) => a.id !== approval.id);
    return { approvals: [approval, ...rest] };
  });
  qc.setQueryData<{ approvals: Approval[] }>(qk.pendingApprovals, (old) => {
    if (!old) return old;
    const rest = old.approvals.filter((a) => a.id !== approval.id);
    return { approvals: approval.status === "pending" ? [approval, ...rest] : rest };
  });
}

export function upsertRun(qc: QueryClient, run: Run): void {
  qc.setQueryData<{ runs: Run[] }>(qk.runs(run.botId), (old) => {
    if (!old) return old;
    const i = old.runs.findIndex((r) => r.id === run.id);
    if (i === -1) return { runs: [run, ...old.runs] };
    const runs = old.runs.slice();
    runs[i] = run;
    return { runs };
  });
  qc.setQueryData<{ run: Run; toolCalls: unknown[] }>(qk.run(run.id), (old) => (old ? { ...old, run } : old));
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

export function isNotFound(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 404 || err.status === 403);
}
