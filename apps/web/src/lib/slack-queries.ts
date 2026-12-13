"use client";

import type { QueryClient } from "@tanstack/react-query";
import type { InfiniteData } from "@tanstack/react-query";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  SlackConnection,
  SlackConnectionResponse,
  SlackIdentityResponse,
  SlackRequest,
  SlackThread,
  SlackThreadsResponse,
  SlackUnread,
  SlackUnreadResponse,
} from "@redaktionen/shared";
import { api } from "./api";
import { knownSlackThread, noteSlackThread, qk, refresh, updateInbox } from "./queries";

/**
 * Slack (milestone 6 step B): a bot's Slack connection, its Slack conversations (the hub's copy,
 * read only), colleagues' requests to answer in Slack, and the person's own Slack member id.
 * Owner only, like the hub's routes. Tokens never come back from the hub and are never cached.
 */

// ---- the connection ---------------------------------------------------------------------------

export function useSlackConnection(botId: string, enabled = true) {
  return useQuery({ queryKey: qk.slack(botId), queryFn: () => api.slack(botId), select: (d) => d.connection, enabled });
}

/** "Anslut": whether the admin has set up the Slack workspace, and the bot's own Slack app made by the hub. */
export function useSlackInstall(botId: string, enabled = true) {
  return useQuery({ queryKey: qk.slackInstall(botId), queryFn: () => api.slackInstall(botId), select: (d) => d.install, enabled });
}

/**
 * The newer copy wins (by updatedAt): the answer to PATCH can arrive after slack_connection.updated
 * already said "connected", and must not take it back to "connecting".
 */
export function setSlackConnection(qc: QueryClient, botId: string, connection: SlackConnection | null): void {
  qc.setQueryData<SlackConnectionResponse>(qk.slack(botId), (old) => {
    const current = old?.connection;
    if (connection && current && current.updatedAt > connection.updatedAt) return old;
    return { connection };
  });
}

/** "Ansluten · Notisen", "Av", "Fel: …", "Ansluter …": the connection in a few words. */
export function slackStatusText(c: SlackConnection | null | undefined): string {
  if (!c || !c.hasTokens) return "Av";
  if (!c.enabled) return "Avstängd";
  switch (c.status) {
    case "connected":
      return c.teamName ? `Ansluten · ${c.teamName}` : "Ansluten";
    case "connecting":
      return "Ansluter …";
    case "error":
      return c.statusReason ? `Fel: ${c.statusReason}` : "Fel";
    case "off":
      return "Av";
  }
}

/** True when the bot can deliver to Slack (a connection with tokens; a dropped one reconnects). */
export function slackUsable(c: SlackConnection | null | undefined): boolean {
  return !!c && c.hasTokens && c.enabled;
}

// ---- conversations ------------------------------------------------------------------------------

type ThreadsData = InfiniteData<SlackThreadsResponse, string | undefined>;

export function useSlackThreads(botId: string, enabled = true) {
  const qc = useQueryClient();
  return useInfiniteQuery({
    queryKey: qk.slackThreads(botId),
    queryFn: async ({ pageParam }) => {
      const page = await api.slackThreads(botId, pageParam);
      for (const t of page.threads) {
        noteSlackThread(t);
        qc.setQueryData(qk.slackThreadInfo(t.id), t);
      }
      return page;
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextBefore ?? undefined,
    enabled,
  });
}

/** A conversation got a message or changed: newest activity first, as the hub lists them. */
export function upsertSlackThread(qc: QueryClient, thread: SlackThread): void {
  noteSlackThread(thread);
  qc.setQueryData(qk.slackThreadInfo(thread.id), thread);
  const key = qk.slackThreads(thread.botId);
  qc.setQueryData<ThreadsData>(key, (old) => {
    if (!old || old.pages.length === 0) return old;
    const pages = old.pages.map((p) => ({ ...p, threads: p.threads.filter((t) => t.id !== thread.id) }));
    const first = pages[0]!;
    pages[0] = { ...first, threads: [thread, ...first.threads].sort((a, b) => (b.lastMessageAt ?? b.createdAt).localeCompare(a.lastMessageAt ?? a.createdAt)) };
    return { ...old, pages };
  });
}

/** One conversation as last seen (never fetched on its own: the list, the opened conversation and events fill it). */
export function useSlackThreadInfo(id: string): SlackThread | undefined {
  return useQuery<SlackThread>({
    queryKey: qk.slackThreadInfo(id),
    queryFn: () => Promise.reject(new Error("not fetched")),
    enabled: false,
    initialData: () => knownSlackThread(id),
  }).data;
}

/**
 * Unread Slack messages for one bot of yours (GET /me/slack/unread, M7 step B): counted by the hub over
 * all its conversations, kept live by slack_unread.updated. Bots with nothing unread are left out (0).
 */
export function useSlackUnread(botId: string, enabled: boolean): number {
  const q = useQuery({ queryKey: qk.slackUnread, queryFn: api.slackUnread, enabled });
  return q.data?.bots.find((b) => b.botId === botId)?.unreadCount ?? 0;
}

export function setSlackUnread(qc: QueryClient, unread: SlackUnread): void {
  qc.setQueryData<SlackUnreadResponse>(qk.slackUnread, (old) => {
    if (!old) return old;
    const rest = old.bots.filter((b) => b.botId !== unread.botId);
    return { bots: unread.unreadCount > 0 ? [...rest, unread] : rest };
  });
}

/** Marks a conversation read (when it is open); the answer and slack_thread.updated set the count to 0. */
export async function markSlackThreadRead(qc: QueryClient, id: string): Promise<void> {
  const res = await api.readSlackThread(id);
  upsertSlackThread(qc, res.thread);
}

// ---- requests from colleagues -------------------------------------------------------------------

/** A request decided (here, in Slack, or expired) leaves Väntar på dig; a new one comes with the inbox. */
export function upsertSlackRequest(qc: QueryClient, request: SlackRequest): void {
  updateInbox(qc, (items) =>
    request.status === "pending"
      ? items.map((i) => (i.kind === "slack_request" && i.request.id === request.id ? { ...i, request } : i))
      : items.filter((i) => !(i.kind === "slack_request" && i.request.id === request.id)),
  );
  if (request.status === "pending") void refresh(qc, { queryKey: qk.inbox });
}

// ---- the person's member id ---------------------------------------------------------------------

export function useMySlack() {
  return useQuery({ queryKey: qk.mySlack, queryFn: api.mySlack, select: (d) => d.identity });
}

export function setMySlack(qc: QueryClient, identity: SlackIdentityResponse["identity"]): void {
  qc.setQueryData<SlackIdentityResponse>(qk.mySlack, { identity });
}
