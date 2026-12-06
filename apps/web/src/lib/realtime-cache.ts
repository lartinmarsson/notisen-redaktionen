import type { QueryClient } from "@tanstack/react-query";
import type { ConnectorsResponse, InboxResponse, Message, RealtimeEvent, SettingsResponse } from "@redaktionen/shared";
import {
  addBoardComment,
  type MessagesData,
  qk,
  removeBoardPost,
  removeGroup,
  type ThreadKey,
  upsertBoardPost,
  upsertGroup,
  upsertApproval,
  upsertBot,
  upsertColleagueBot,
  upsertExchange,
  upsertRun,
  upsertToolCall,
} from "./queries";

/**
 * Replaces a message wherever it is loaded; a new one is appended to the last page, but only
 * when that page reaches the end of the thread (after a search jump the newest messages may
 * not be loaded; paging forward fetches them).
 */
export function upsertMessage(qc: QueryClient, botId: string, message: Message): void {
  upsertMessageIn(qc, qk.messages(botId), message);
}

export function upsertMessageIn(qc: QueryClient, key: ThreadKey, message: Message): void {
  qc.setQueryData<MessagesData>(key, (old) => {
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
      const last = pages[pages.length - 1]!;
      if (last.nextAfter !== null) return old;
      pages[pages.length - 1] = { ...last, messages: [...last.messages, message] };
    }
    return { ...old, pages };
  });
}

function appendDelta(qc: QueryClient, key: ThreadKey, messageId: string, delta: string): void {
  qc.setQueryData<MessagesData>(key, (old) => {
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
      appendDelta(qc, qk.messages(event.botId), event.messageId, event.delta);
      return;
    case "run.updated":
      upsertRun(qc, event.run);
      if (!["queued", "running", "waiting_approval"].includes(event.run.status)) {
        // The run is over: make sure the log tab is complete.
        void qc.invalidateQueries({ queryKey: qk.run(event.run.id) });
        void qc.invalidateQueries({ queryKey: qk.events(event.botId) });
        void qc.invalidateQueries({ queryKey: qk.bots });
      }
      return;
    case "tool_call.started":
    case "tool_call.finished":
      upsertToolCall(qc, event.botId, event.toolCall);
      return;
    case "approval.created":
    case "approval.resolved":
      upsertApproval(qc, event.approval);
      // A card in an exchange: refetch the exchange's steps (they are not sent over realtime).
      if (event.approval.exchangeId) void qc.invalidateQueries({ queryKey: qk.exchange(event.approval.exchangeId) });
      if (event.type === "approval.resolved" && event.approval.status === "allowed_always") {
        void qc.invalidateQueries({ queryKey: qk.tools(event.botId) });
      }
      return;
    case "bot.updated":
      upsertBot(qc, event.bot);
      return;
    case "bot.public_updated":
      upsertColleagueBot(qc, event.bot);
      return;
    case "bot.deleted":
      qc.setQueryData<{ bots: { id: string }[] }>(qk.bots, (old) =>
        old ? { ...old, bots: old.bots.filter((b) => b.id !== event.botId) } : old,
      );
      void qc.invalidateQueries({ queryKey: qk.colleagues });
      void qc.invalidateQueries({ queryKey: qk.inbox });
      return;
    case "memory.changed":
      void qc.invalidateQueries({ queryKey: ["memory"] });
      return;
    case "connector.changed":
      // Added, changed, synced, a tool reviewed, or deleted: the lists and every bot's tools.
      if (event.deleted) {
        qc.setQueryData<ConnectorsResponse>(qk.connectors, (old) =>
          old ? { connectors: old.connectors.filter((c) => c.id !== event.connectorId) } : old,
        );
        qc.removeQueries({ queryKey: qk.admin.connectorTools(event.connectorId) });
      } else {
        void qc.invalidateQueries({ queryKey: qk.admin.connectorTools(event.connectorId) });
      }
      void qc.invalidateQueries({ queryKey: qk.connectors });
      void qc.invalidateQueries({ queryKey: qk.admin.connectors });
      void qc.invalidateQueries({ queryKey: ["tools"] });
      return;
    case "connection.updated":
      // Your own connection: show the new status at once, then fetch the rest (connectedAt).
      qc.setQueryData<ConnectorsResponse>(qk.connectors, (old) =>
        old
          ? {
              connectors: old.connectors.map((c) =>
                c.id === event.connectorId ? { ...c, status: event.status, statusMessage: event.statusMessage } : c,
              ),
            }
          : old,
      );
      void qc.invalidateQueries({ queryKey: qk.connectors });
      void qc.invalidateQueries({ queryKey: ["tools"] });
      return;
    case "exchange.updated":
      // Sent to both owners, each with their own view. The recipient's steps are only in
      // GET /exchanges/:id, so a loaded exchange is refetched.
      upsertExchange(qc, event.exchange);
      void qc.invalidateQueries({ queryKey: qk.exchange(event.exchange.id) });
      for (const botId of new Set([event.botId, event.exchange.asker.botId, event.exchange.target.botId])) {
        void qc.invalidateQueries({ queryKey: ["exchanges", botId] });
        void qc.invalidateQueries({ queryKey: qk.events(botId) });
      }
      return;
    case "exchange.activity":
      // Something happened in the exchange's own thread (sent to the recipient's owner, at most
      // a few per second): its steps are only in GET /exchanges/:id.
      void qc.invalidateQueries({ queryKey: qk.exchange(event.exchangeId) });
      return;
    case "inbox.updated":
      // The count is the truth for the sidebar at once; the items follow with a refetch.
      qc.setQueryData<InboxResponse>(qk.inbox, (old) => (old ? { ...old, count: event.count } : old));
      void qc.invalidateQueries({ queryKey: qk.inbox });
      return;
    // The board: one for everyone.
    case "board.updated":
      upsertBoardPost(qc, event.post);
      return;
    case "board.deleted":
      removeBoardPost(qc, event.postId);
      return;
    case "board.comment_created":
      addBoardComment(qc, event.postId, event.comment);
      return;
    // Group chats: only ever into the group's own cache entries, never a DM's.
    case "group.updated":
      upsertGroup(qc, event.group);
      return;
    case "group.deleted":
      removeGroup(qc, event.groupId);
      return;
    case "group.message.created":
    case "group.message.completed":
      upsertMessageIn(qc, qk.groupMessages(event.groupId), event.message);
      return;
    case "group.message.delta":
      appendDelta(qc, qk.groupMessages(event.groupId), event.messageId, event.delta);
      return;
    case "group.run.updated":
      upsertRun(qc, event.run.groupId ? event.run : { ...event.run, groupId: event.groupId });
      if (!["queued", "running", "waiting_approval"].includes(event.run.status)) {
        void qc.invalidateQueries({ queryKey: qk.run(event.run.id) });
        void qc.invalidateQueries({ queryKey: qk.events(event.botId) });
      }
      return;
    case "group.tool_call.started":
    case "group.tool_call.finished":
      upsertToolCall(qc, event.botId, event.toolCall, event.groupId);
      return;
    case "group.approval.created":
    case "group.approval.resolved":
      upsertApproval(qc, event.approval.groupId ? event.approval : { ...event.approval, groupId: event.groupId });
      if (event.type === "group.approval.resolved" && event.approval.status === "allowed_always") {
        void qc.invalidateQueries({ queryKey: qk.tools(event.botId) });
      }
      return;
    case "system.emergency_stop":
      qc.setQueryData<SettingsResponse>(qk.settings, (old) =>
        old ? { ...old, settings: { ...old.settings, emergencyStop: event.active } } : old,
      );
      void qc.invalidateQueries({ queryKey: qk.settings });
      void qc.invalidateQueries({ queryKey: qk.admin.settings });
      return;
    default:
      event satisfies never;
  }
}
