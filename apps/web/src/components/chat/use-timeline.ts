"use client";

import type { Approval, BrowserLoginRequest, Message, Run, ToolCall } from "@redaktionen/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { useBrowserLogins } from "@/lib/browser-queries";
import { routinesQuery } from "@/lib/proactive-queries";
import { type ThreadQuery, useActiveRun, useMessages } from "@/lib/queries";

export type TimelineItem =
  /** `run`: set on the final answer of a run (its tier, model and self-check are shown under it). */
  /** `important`: a person's message sent as Viktigt (Message.important). */
  | { kind: "message"; id: string; at: string; message: Message; steered: boolean; important: boolean; run?: Run }
  | { kind: "tool"; id: string; at: string; toolCall: ToolCall; run?: Run; handoff?: Message }
  /** ask_bot: the question to another bot, shown as an exchange row. */
  | { kind: "exchange"; id: string; at: string; toolCall: ToolCall }
  /** hand_off: the task handed to another bot, shown as a hand-over row. */
  | { kind: "handoff"; id: string; at: string; toolCall: ToolCall }
  | { kind: "approval"; id: string; at: string; approval: Approval; toolCall: ToolCall | undefined }
  /** "Logga in åt mig": a run of this thread waits (or waited) for its owner to log in. */
  | { kind: "login"; id: string; at: string; login: BrowserLoginRequest };

/**
 * Builds one transcript from the loaded pages of GET /bots/:id/messages: each page carries
 * its messages and the tool calls and approval cards of the runs they belong to. Everything
 * is ordered by time, so approval cards and tool rows land exactly where they happened.
 */
export function useTimeline(botId: string) {
  const { items, messages, messagesQuery } = useThreadTimeline(useMessages(botId));
  const current = useActiveRun(botId);
  const pages = messagesQuery.data?.pages;
  const qc = useQueryClient();
  // Only older start cards need the current delivery setting. New quiet runs are
  // identifiable from the run itself, including on reload before any reply exists.
  const routines = useQuery({
    ...routinesQuery(qc, botId),
    enabled: messages.some((m) => m.kind === "routine" && m.senderType === "system"),
  });
  const visible = useMemo(() => {
    const quiet = new Set<string>();
    const oldStarts = new Set<string>();
    const switched = new Set(
      routines.data?.routines.filter((r) => r.delivery === "decision" || r.delivery === "updates").map((r) => r.id),
    );
    for (const page of pages ?? []) {
      for (const run of page.runs) {
        if (run.trigger !== "routine") continue;
        if (run.triggerMessageId === null) quiet.add(run.id);
        else if (!run.manual && run.routineId && switched.has(run.routineId)) {
          oldStarts.add(run.triggerMessageId);
          quiet.add(run.id);
        }
      }
    }
    if (current?.trigger === "routine" && current.triggerMessageId === null) quiet.add(current.id);
    if (!quiet.size) return { items, activeRun: current };

    // Keep every real message intact. A steering message brings the live run
    // back into the conversation. Answered runs retain their details under Info.
    const answered = new Set<string>();
    for (const m of messages) {
      if (!m.runId) continue;
      if (m.senderType === "user" && m.steered) quiet.delete(m.runId);
      if (m.senderType === "bot" && m.kind === "chat" && !m.superseded) answered.add(m.runId);
    }
    return {
      activeRun: current && quiet.has(current.id) ? undefined : current,
      items: items.filter((item) => {
        if (item.kind === "approval" || item.kind === "login") return true;
        if (item.kind === "message") {
          const m = item.message;
          return m.senderType !== "system" || m.kind !== "routine" || !oldStarts.has(m.id);
        }
        return !quiet.has(item.toolCall.runId) || answered.has(item.toolCall.runId);
      }),
    };
  }, [items, messages, pages, current, routines.data]);
  return { ...visible, messages, messagesQuery };
}

/** Only the old hub's exact automatic fallback notice. The last visible chat
 * message can still be a draft, even when run.updated already says completed. */
function recoveredFallback(notice: Message, run: Run | undefined, answer: Message | undefined): boolean {
  if (!run?.fallbackFromModelName || !run.modelName || run.status !== "completed" || run.error ||
      notice.kind !== "chat" || notice.status !== "complete" || notice.threadId !== run.threadId ||
      notice.files?.length || notice.reportDecision || notice.replyToId ||
      answer?.status !== "complete" || answer.threadId !== run.threadId || answer.senderBotId !== run.botId ||
      answer.systemKind || !answer.text.trim()) return false;
  const from = run.fallbackFromModelName + " ";
  const to = " med reservmodellen " + run.modelName + ".";
  return notice.text.startsWith(from) && notice.text.endsWith(to) &&
    /^(?:är tillfälligt spärrad\. Jag fortsätter|svarade inte \((?:HTTP \d{3}|kunde inte nås)\), så jag fortsätter)$/
      .test(notice.text.slice(from.length, -to.length));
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
    const runs = new Map<string, Run>();
    for (const p of pages) for (const r of p.runs) {
      const previous = runs.get(r.id);
      if (!previous || previous.updatedAt < r.updatedAt) runs.set(r.id, r);
    }
    const ownLogins = (logins.data ?? []).filter((l) => runs.has(l.runId));
    const loginRuns = new Set(ownLogins.map((l) => l.runId));

    // Delivery and execution can be minutes apart. Match the original card
    // by its persisted identity, never by position in the conversation.
    const handoffs = new Map<string, Message>();
    for (const m of messages) {
      if (m.kind !== "handoff") continue;
      handoffs.set(m.id, m);
      if (m.exchangeId) handoffs.set(m.exchangeId, m);
      if (m.runId) handoffs.set(m.runId, m);
    }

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
      else if (inRange(t.createdAt)) {
        const run = runs.get(t.runId);
        const handoff = handoffs.get(run?.triggerMessageId ?? "") ?? handoffs.get(run?.exchangeId ?? "") ?? handoffs.get(t.runId);
        out.push({ kind: "tool", id: `t-${t.id}`, at: t.createdAt, toolCall: t, run, handoff });
      }
    }
    // Each run's final answer: its last bot message that was not replaced by a corrected one.
    const finalOf = new Map<string, Message>();
    for (const m of messages) {
      if (m.senderType === "bot" && m.runId && !m.superseded && m.kind === "chat") finalOf.set(m.runId, m);
    }
    for (const m of messages) {
      // The hub's rows about the review and the self-check are not shown: what they say is in the
      // answer's review line and its run facts (opened).
      if (m.systemKind) continue;
      if (m.senderType === "system" && m.runId && recoveredFallback(m, runs.get(m.runId), finalOf.get(m.runId))) continue;
      const run = m.runId && finalOf.get(m.runId)?.id === m.id ? runs.get(m.runId) : undefined;
      out.push({
        kind: "message",
        id: `m-${m.id}`,
        at: m.createdAt,
        message: m,
        steered: m.senderType === "user" && m.steered,
        important: m.senderType === "user" && m.important,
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
