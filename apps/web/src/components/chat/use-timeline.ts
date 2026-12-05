"use client";

import type { Approval, Message, Run, ToolCall } from "@redaktionen/shared";
import { useQueries } from "@tanstack/react-query";
import { useMemo } from "react";
import { api } from "@/lib/api";
import { qk, useBotApprovals, useMessages } from "@/lib/queries";

export type TimelineItem =
  | { kind: "message"; id: string; at: string; message: Message; steered: boolean }
  | { kind: "tool"; id: string; at: string; toolCall: ToolCall }
  | { kind: "approval"; id: string; at: string; approval: Approval; toolCall: ToolCall | undefined };

/**
 * Builds one transcript from three sources: the thread's messages (paged), the tool calls of
 * the runs those messages belong to (GET /runs/:id — the hub has no per-thread tool-call
 * list), and the bot's approvals. Everything is ordered by time, so approval cards and tool
 * rows land exactly where they happened.
 */
export function useTimeline(botId: string, steeredIds: ReadonlySet<string>) {
  const messagesQuery = useMessages(botId);
  const approvalsQuery = useBotApprovals(botId);

  const messages = useMemo(() => {
    const pages = messagesQuery.data?.pages ?? [];
    const all: Message[] = [];
    for (let i = pages.length - 1; i >= 0; i--) all.push(...pages[i]!.messages);
    return all;
  }, [messagesQuery.data]);

  const runIds = useMemo(() => {
    const ids = new Set<string>();
    for (const m of messages) if (m.runId) ids.add(m.runId);
    return [...ids];
  }, [messages]);

  const runDetails = useQueries({
    queries: runIds.map((id) => ({
      queryKey: qk.run(id),
      queryFn: () => api.run(id),
      staleTime: Infinity,
    })),
  });

  const runs = new Map<string, Run>();
  const toolCalls: ToolCall[] = [];
  for (const q of runDetails) {
    if (!q.data) continue;
    runs.set(q.data.run.id, q.data.run);
    toolCalls.push(...q.data.toolCalls);
  }
  const runsKey = runDetails.map((q) => q.dataUpdatedAt).join(",");

  const items = useMemo<TimelineItem[]>(() => {
    // Older history is paged: don't show cards from before the oldest loaded message.
    const boundary = messagesQuery.hasNextPage ? messages[0]?.createdAt : undefined;
    const inRange = (at: string) => !boundary || at >= boundary;

    const byApproval = new Map<string, ToolCall>();
    const out: TimelineItem[] = [];
    for (const t of toolCalls) {
      if (t.approvalId) byApproval.set(t.approvalId, t);
      else if (inRange(t.createdAt)) out.push({ kind: "tool", id: `t-${t.id}`, at: t.createdAt, toolCall: t });
    }
    for (const m of messages) {
      const run = m.runId ? runs.get(m.runId) : undefined;
      const steered =
        m.senderType === "user" && (steeredIds.has(m.id) || (run !== undefined && run.triggerMessageId !== m.id));
      out.push({ kind: "message", id: `m-${m.id}`, at: m.createdAt, message: m, steered });
    }
    for (const a of approvalsQuery.data ?? []) {
      if (inRange(a.createdAt)) {
        out.push({ kind: "approval", id: `a-${a.id}`, at: a.createdAt, approval: a, toolCall: byApproval.get(a.id) });
      }
    }
    return out.sort((x, y) => (x.at === y.at ? rank(x) - rank(y) : x.at < y.at ? -1 : 1));
    // runsKey stands in for the run detail results (a new array every render).
  }, [messages, runsKey, approvalsQuery.data, messagesQuery.hasNextPage, steeredIds]);

  return { items, messages, messagesQuery };
}

function rank(item: TimelineItem): number {
  return item.kind === "message" ? (item.message.senderType === "user" ? 0 : 2) : 1;
}
