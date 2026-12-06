import type { RealtimeEvent } from "@redaktionen/shared";

/** Minimal socket surface we need (satisfied by the `ws` WebSocket). */
export interface RealtimeSocket {
  readyState: number;
  send(data: string): void;
}

const OPEN = 1;

/** Event types that may change a person's "Väntar på dig" count. */
const INBOX_EVENTS = new Set<RealtimeEvent["type"]>([
  "approval.created",
  "approval.resolved",
  "group.approval.created",
  "group.approval.resolved",
  "exchange.updated",
  "connection.updated",
]);

/**
 * Fan-out of realtime events to the sockets of logged-in users. Callers decide who may see
 * an event; this class only delivers.
 *
 * Two cross-cutting rules live here:
 * - Runs answering another bot (exchanges) happen in a thread of their own, not the owner's DM.
 *   Their message/run/tool_call events are not sent (the app keys those by bot into the DM);
 *   the exchange service sends `exchange.updated` instead.
 * - Group chats: message/run/tool_call/approval events in a group's thread are rewritten to
 *   their group.* form (with groupId) before delivery, so an app that keys the DM-shaped events
 *   by botId can never put a group's traffic in a DM.
 * - Any event that may change someone's inbox schedules an `inbox.updated` with the new count.
 */
export class RealtimeHub {
  private sockets = new Map<string, Set<RealtimeSocket>>();
  private readonly hiddenThreads = new Set<string>();
  private readonly hiddenRuns = new Set<string>();
  /** Group threads and the runs in them → groupId. */
  private readonly groupThreads = new Map<string, string>();
  private readonly groupRuns = new Map<string, string>();
  private inboxCounter: ((userId: string) => Promise<number>) | null = null;
  private readonly inboxTimers = new Map<string, NodeJS.Timeout>();

  add(userId: string, socket: RealtimeSocket): () => void {
    let set = this.sockets.get(userId);
    if (!set) {
      set = new Set();
      this.sockets.set(userId, set);
    }
    set.add(socket);
    return () => {
      set.delete(socket);
      if (set.size === 0) this.sockets.delete(userId);
    };
  }

  /** Marks an exchange's thread and run: their DM-style events are not delivered. */
  hideExchange(threadId: string | null, runId: string | null): void {
    if (threadId) this.hiddenThreads.add(threadId);
    if (runId) this.hiddenRuns.add(runId);
  }

  /** Marks a thread as a group's: its DM-shaped events are sent as group.* events. */
  registerGroup(threadId: string, groupId: string): void {
    this.groupThreads.set(threadId, groupId);
  }

  /** Marks a run as a group turn (its tool_call events carry only the run id). */
  registerGroupRun(runId: string, groupId: string): void {
    this.groupRuns.set(runId, groupId);
  }

  /** Called with a user id whenever their inbox may have changed; returns the new count. */
  setInboxCounter(fn: (userId: string) => Promise<number>): void {
    this.inboxCounter = fn;
  }

  toUser(userId: string, event: RealtimeEvent): void {
    if (INBOX_EVENTS.has(event.type)) this.scheduleInbox(userId);
    if (this.hidden(event)) return;
    const set = this.sockets.get(userId);
    if (!set) return;
    const data = JSON.stringify(this.groupForm(event) ?? event);
    for (const s of set) if (s.readyState === OPEN) s.send(data);
  }

  toAllExcept(userId: string | null, event: RealtimeEvent): void {
    for (const id of this.sockets.keys()) if (id !== userId) this.toUser(id, event);
  }

  toAll(event: RealtimeEvent): void {
    this.toAllExcept(null, event);
  }

  /** Recounts a user's inbox soon (debounced) and sends inbox.updated if they are online. */
  scheduleInbox(userId: string): void {
    if (!this.inboxCounter || !this.sockets.has(userId)) return;
    if (this.inboxTimers.has(userId)) return;
    const timer = setTimeout(() => {
      this.inboxTimers.delete(userId);
      this.inboxCounter!(userId)
        .then((count) => this.toUser(userId, { type: "inbox.updated", count }))
        .catch(() => undefined);
    }, 30);
    timer.unref();
    this.inboxTimers.set(userId, timer);
  }

  /** The group.* form of a DM-shaped event in a group's thread, or null if it is not one. */
  private groupForm(event: RealtimeEvent): RealtimeEvent | null {
    switch (event.type) {
      case "message.created":
      case "message.completed": {
        const groupId = this.groupThreads.get(event.message.threadId);
        if (!groupId) return null;
        return {
          type: event.type === "message.created" ? "group.message.created" : "group.message.completed",
          groupId,
          botId: event.message.senderBotId,
          message: event.message,
        };
      }
      case "message.delta": {
        const groupId = this.groupThreads.get(event.threadId);
        return groupId ? { type: "group.message.delta", groupId, botId: event.botId, messageId: event.messageId, delta: event.delta } : null;
      }
      case "run.updated": {
        const groupId = event.run.groupId ?? this.groupThreads.get(event.run.threadId);
        if (!groupId) return null;
        this.groupRuns.set(event.run.id, groupId);
        return { type: "group.run.updated", groupId, botId: event.botId, run: event.run };
      }
      case "tool_call.started":
      case "tool_call.finished": {
        const groupId = this.groupRuns.get(event.toolCall.runId);
        if (!groupId) return null;
        return {
          type: event.type === "tool_call.started" ? "group.tool_call.started" : "group.tool_call.finished",
          groupId,
          botId: event.botId,
          toolCall: event.toolCall,
        };
      }
      case "approval.created":
      case "approval.resolved": {
        const groupId = event.approval.groupId ?? this.groupThreads.get(event.approval.threadId);
        if (!groupId) return null;
        return {
          type: event.type === "approval.created" ? "group.approval.created" : "group.approval.resolved",
          groupId,
          botId: event.botId,
          approval: event.approval,
        };
      }
      default:
        return null;
    }
  }

  private hidden(event: RealtimeEvent): boolean {
    switch (event.type) {
      case "message.created":
      case "message.completed":
        return this.hiddenThreads.has(event.message.threadId);
      case "message.delta":
        return this.hiddenThreads.has(event.threadId);
      case "run.updated":
        return event.run.trigger === "exchange" || this.hiddenRuns.has(event.run.id);
      case "tool_call.started":
      case "tool_call.finished":
        return this.hiddenRuns.has(event.toolCall.runId);
      default:
        return false;
    }
  }
}
