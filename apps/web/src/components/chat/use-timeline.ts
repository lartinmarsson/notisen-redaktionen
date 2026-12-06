"use client";

import type { Approval, Message, ToolCall } from "@redaktionen/shared";
import { useMemo } from "react";
import { type ThreadQuery, useMessages } from "@/lib/queries";

export type TimelineItem =
  | { kind: "message"; id: string; at: string; message: Message; steered: boolean }
  | { kind: "tool"; id: string; at: string; toolCall: ToolCall }
  /** ask_bot: the question to another bot, shown as an exchange row. */
  | { kind: "exchange"; id: string; at: string; toolCall: ToolCall }
  /** hand_off: the task handed to another bot, shown as a hand-over row. */
  | { kind: "handoff"; id: string; at: string; toolCall: ToolCall }
  | { kind: "approval"; id: string; at: string; approval: Approval; toolCall: ToolCall | undefined };

/**
 * Builds one transcript from the loaded pages of GET /bots/:id/messages: each page carries
 * its messages and the tool calls and approval cards of the runs they belong to. Everything
 * is ordered by time, so approval cards and tool rows land exactly where they happened.
 */
export function useTimeline(botId: string) {
  return useThreadTimeline(useMessages(botId));
}

/** The same for any thread loaded as pages of MessagesResponse (a DM or a group). */
export function useThreadTimeline(messagesQuery: ThreadQuery) {
  const { data, hasPreviousPage, hasNextPage } = messagesQuery;

  const messages = useMemo(() => (data?.pages ?? []).flatMap((p) => p.messages), [data]);

  const items = useMemo<TimelineItem[]>(() => {
    const pages = data?.pages ?? [];
    // A run can span a page boundary: only show what falls inside the loaded stretch.
    const from = hasPreviousPage ? messages[0]?.createdAt : undefined;
    const to = hasNextPage ? messages.at(-1)?.createdAt : undefined;
    const inRange = (at: string) => (!from || at >= from) && (!to || at <= to);

    // The same run (and so its tool calls and cards) can come with more than one page.
    const toolCalls = new Map<string, ToolCall>();
    const approvals = new Map<string, Approval>();
    for (const p of pages) {
      for (const t of p.toolCalls) toolCalls.set(t.id, t);
      for (const a of p.approvals) approvals.set(a.id, a);
    }

    const byApproval = new Map<string, ToolCall>();
    const out: TimelineItem[] = [];
    for (const t of toolCalls.values()) {
      if (t.approvalId) byApproval.set(t.approvalId, t);
      // An ask_bot call that needed approval first gets its row once the exchange exists.
      if (t.tool === "ask_bot" && (t.exchangeId || !t.approvalId)) {
        if (inRange(t.createdAt)) out.push({ kind: "exchange", id: `x-${t.id}`, at: t.createdAt, toolCall: t });
      } else if (t.tool === "hand_off" && (t.exchangeId || !t.approvalId)) {
        if (inRange(t.createdAt)) out.push({ kind: "handoff", id: `h-${t.id}`, at: t.createdAt, toolCall: t });
      } else if (t.approvalId) continue;
      else if (inRange(t.createdAt)) out.push({ kind: "tool", id: `t-${t.id}`, at: t.createdAt, toolCall: t });
    }
    for (const m of messages) {
      out.push({ kind: "message", id: `m-${m.id}`, at: m.createdAt, message: m, steered: m.senderType === "user" && m.steered });
    }
    for (const a of approvals.values()) {
      if (inRange(a.createdAt)) {
        out.push({ kind: "approval", id: `a-${a.id}`, at: a.createdAt, approval: a, toolCall: byApproval.get(a.id) });
      }
    }
    return out.sort((x, y) => (x.at === y.at ? rank(x) - rank(y) : x.at < y.at ? -1 : 1));
  }, [data, messages, hasPreviousPage, hasNextPage]);

  return { items, messages, messagesQuery };
}

function rank(item: TimelineItem): number {
  return item.kind === "message" ? (item.message.senderType === "user" ? 0 : 2) : 1;
}
