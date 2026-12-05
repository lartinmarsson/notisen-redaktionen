import type { QueryClient } from "@tanstack/react-query";
import type { Message, RealtimeEvent, RunDetailResponse, Settings, ToolCall } from "@redaktionen/shared";
import { type MessagesData, qk, upsertApproval, upsertBot, upsertRun } from "./queries";

/** Insert or replace a message in the newest page of a thread. */
export function upsertMessage(qc: QueryClient, botId: string, message: Message): void {
  qc.setQueryData<MessagesData>(qk.messages(botId), (old) => {
    if (!old || old.pages.length === 0) return old;
    let found = false;
    const pages = old.pages.map((p) => {
      const i = p.messages.findIndex((m) => m.id === message.id);
      if (i === -1) return p;
      found = true;
      const messages = p.messages.slice();
      // A late "created" must not overwrite text already streamed in.
      const prev = messages[i]!;
      messages[i] = message.status === "streaming" && prev.text.length > message.text.length ? prev : message;
      return { ...p, messages };
    });
    if (!found) {
      const first = pages[0]!;
      pages[0] = { ...first, messages: [...first.messages, message] };
    }
    return { ...old, pages };
  });
}

function appendDelta(qc: QueryClient, botId: string, messageId: string, delta: string): void {
  qc.setQueryData<MessagesData>(qk.messages(botId), (old) => {
    if (!old) return old;
    const pages = old.pages.map((p) => {
      const i = p.messages.findIndex((m) => m.id === messageId);
      if (i === -1) return p;
      const messages = p.messages.slice();
      const prev = messages[i]!;
      if (prev.status !== "streaming") return p;
      messages[i] = { ...prev, text: prev.text + delta };
      return { ...p, messages };
    });
    return { ...old, pages };
  });
}

function upsertToolCall(qc: QueryClient, toolCall: ToolCall): void {
  const key = qk.run(toolCall.runId);
  if (!qc.getQueryData(key)) {
    void qc.invalidateQueries({ queryKey: key });
    return;
  }
  qc.setQueryData<RunDetailResponse>(key, (old) => {
    if (!old) return old;
    const rest = old.toolCalls.filter((t) => t.id !== toolCall.id);
    return { ...old, toolCalls: [...rest, toolCall].sort((a, b) => a.createdAt.localeCompare(b.createdAt)) };
  });
}

/** Applies one realtime event to the query cache. */
export function applyRealtimeEvent(qc: QueryClient, event: RealtimeEvent): void {
  switch (event.type) {
    case "hello":
      return;
    case "message.created":
    case "message.completed":
      upsertMessage(qc, event.botId, event.message);
      return;
    case "message.delta":
      appendDelta(qc, event.botId, event.messageId, event.delta);
      return;
    case "run.updated":
      upsertRun(qc, event.run);
      if (!["queued", "running", "waiting_approval"].includes(event.run.status)) {
        // The run is over: make sure its tool calls and the log are complete.
        void qc.invalidateQueries({ queryKey: qk.run(event.run.id) });
        void qc.invalidateQueries({ queryKey: qk.events(event.botId) });
        void qc.invalidateQueries({ queryKey: qk.bots });
      }
      return;
    case "tool_call.started":
    case "tool_call.finished":
      upsertToolCall(qc, event.toolCall);
      return;
    case "approval.created":
    case "approval.resolved":
      upsertApproval(qc, event.approval);
      if (event.type === "approval.resolved" && event.approval.status === "allowed_always") {
        void qc.invalidateQueries({ queryKey: qk.tools(event.botId) });
      }
      return;
    case "bot.updated":
      upsertBot(qc, event.bot);
      return;
    case "bot.public_updated":
      void qc.invalidateQueries({ queryKey: qk.colleagues });
      void qc.invalidateQueries({ queryKey: qk.publicBot(event.bot.id) });
      return;
    case "bot.deleted":
      qc.setQueryData<{ bots: { id: string }[] }>(qk.bots, (old) =>
        old ? { ...old, bots: old.bots.filter((b) => b.id !== event.botId) } : old,
      );
      void qc.invalidateQueries({ queryKey: qk.colleagues });
      void qc.invalidateQueries({ queryKey: qk.pendingApprovals });
      return;
    case "memory.changed":
      void qc.invalidateQueries({ queryKey: ["memory"] });
      return;
    case "system.emergency_stop":
      qc.setQueryData<{ settings: Settings }>(qk.settings, (old) =>
        old ? { settings: { ...old.settings, emergencyStop: event.active } } : old,
      );
      void qc.invalidateQueries({ queryKey: qk.settings });
      void qc.invalidateQueries({ queryKey: qk.admin.settings });
      return;
  }
}
