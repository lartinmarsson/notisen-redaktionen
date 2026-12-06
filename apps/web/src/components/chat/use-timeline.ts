"use client";

import type { Approval, BrowserLoginRequest, Message, Run, ToolCall } from "@redaktionen/shared";
import { useMemo } from "react";
import { useBrowserLogins } from "@/lib/browser-queries";
import { type ThreadQuery, useMessages } from "@/lib/queries";

export type TimelineItem =
  /** `run`: set on the final answer of a run (its tier, model and self-check are shown under it). */
  /** `important`: a person's message sent as Viktigt (its run is important, or this tab sent it so). */
  | { kind: "message"; id: string; at: string; message: Message; steered: boolean; important: boolean; run?: Run }
  | { kind: "tool"; id: string; at: string; toolCall: ToolCall }
  /** ask_bot: the question to another bot, shown as an exchange row. */
  | { kind: "exchange"; id: string; at: string; toolCall: ToolCall }
  /** hand_off: the task handed to another bot, shown as a hand-over row. */
  | { kind: "handoff"; id: string; at: string; toolCall: ToolCall }
  | { kind: "approval"; id: string; at: string; approval: Approval; toolCall: ToolCall | undefined }
  /** "Logga in åt mig": a run of this thread waits (or waited) for its owner to log in. */
  | { kind: "login"; id: string; at: string; login: BrowserLoginRequest };

/**
 * Messages this tab sent as Viktigt. A steering message has no run of its own to carry the mark, so
 * it is remembered here (only ids, for this tab's life).
 */
const sentImportant = new Set<string>();
export function markSentImportant(messageId: string): void {
  sentImportant.add(messageId);
}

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
  const logins = useBrowserLogins();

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

    // Login requests of the runs loaded here (the list holds all of yours): the card stands in
    // for the browser_request_login row; a call that failed before asking keeps its row.
    const runIds = new Set<string>();
    for (const p of pages) for (const r of p.runs) runIds.add(r.id);
    const ownLogins = (logins.data ?? []).filter((l) => runIds.has(l.runId));
    const loginRuns = new Set(ownLogins.map((l) => l.runId));

    const byApproval = new Map<string, ToolCall>();
    const out: TimelineItem[] = [];
    for (const l of ownLogins) {
      if (inRange(l.createdAt)) out.push({ kind: "login", id: `l-${l.id}`, at: l.createdAt, login: l });
    }
    for (const t of toolCalls.values()) {
      if (t.tool === "browser_request_login" && loginRuns.has(t.runId) && (t.outcome === "running" || t.outcome === "ok")) continue;
      if (t.approvalId) byApproval.set(t.approvalId, t);
      // An ask_bot call that needed approval first gets its row once the exchange exists.
      if (t.tool === "ask_bot" && (t.exchangeId || !t.approvalId)) {
        if (inRange(t.createdAt)) out.push({ kind: "exchange", id: `x-${t.id}`, at: t.createdAt, toolCall: t });
      } else if (t.tool === "hand_off" && (t.exchangeId || !t.approvalId)) {
        if (inRange(t.createdAt)) out.push({ kind: "handoff", id: `h-${t.id}`, at: t.createdAt, toolCall: t });
      } else if (t.approvalId) continue;
      else if (inRange(t.createdAt)) out.push({ kind: "tool", id: `t-${t.id}`, at: t.createdAt, toolCall: t });
    }
    // Each run's final answer: its last bot message that was not replaced by a corrected one.
    const runs = new Map<string, Run>();
    for (const p of pages) for (const r of p.runs) runs.set(r.id, r);
    const finalOf = new Map<string, string>();
    for (const m of messages) {
      if (m.senderType === "bot" && m.runId && !m.superseded && m.kind === "chat") finalOf.set(m.runId, m.id);
    }
    // The message has no mark of its own (only the run has `important`): the run it started says it.
    const importantTriggers = new Set<string>();
    for (const r of runs.values()) if (r.important && r.triggerMessageId) importantTriggers.add(r.triggerMessageId);
    for (const m of messages) {
      const run = m.runId && finalOf.get(m.runId) === m.id ? runs.get(m.runId) : undefined;
      out.push({
        kind: "message",
        id: `m-${m.id}`,
        at: m.createdAt,
        message: m,
        steered: m.senderType === "user" && m.steered,
        important: m.senderType === "user" && (importantTriggers.has(m.id) || sentImportant.has(m.id)),
        ...(run ? { run } : {}),
      });
    }
    for (const a of approvals.values()) {
      if (inRange(a.createdAt)) {
        out.push({ kind: "approval", id: `a-${a.id}`, at: a.createdAt, approval: a, toolCall: byApproval.get(a.id) });
      }
    }
    return out.sort((x, y) => (x.at === y.at ? rank(x) - rank(y) : x.at < y.at ? -1 : 1));
  }, [data, messages, hasPreviousPage, hasNextPage, logins.data]);

  return { items, messages, messagesQuery };
}

function rank(item: TimelineItem): number {
  return item.kind === "message" ? (item.message.senderType === "user" ? 0 : 2) : 1;
}
