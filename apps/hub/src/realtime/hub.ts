import type { RealtimeEvent } from "@redaktionen/shared";

/** Minimal socket surface we need (satisfied by the `ws` WebSocket). */
export interface RealtimeSocket {
  readyState: number;
  send(data: string): void;
  close?(code?: number, reason?: string): void;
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
  "routine.updated",
  "routine.deleted",
  "connector_trigger.updated",
  "connector_trigger.deleted",
  "suggestion.updated",
  "browser_login.updated",
  "improvement.updated",
  "tool_wish.updated",
  "slack_request.updated",
  // M8 step A (G-04): a substitute's cards and settings.
  "substitute_approval.updated",
  "substitute.updated",
  "substitute.deleted",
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
  /** Exchange threads and the recipients' runs in them → exchangeId (their DM-shaped events are not sent). */
  private readonly hiddenThreads = new Map<string, string>();
  private readonly hiddenRuns = new Map<string, string>();
  /** exchange.activity throttle: `${userId}:${exchangeId}` → pending timer. */
  private readonly activityTimers = new Map<string, NodeJS.Timeout>();
  /** Group threads and the runs in them → groupId. */
  private readonly groupThreads = new Map<string, string>();
  private readonly groupRuns = new Map<string, string>();
  /** Scan threads and runs (P-01): their DM-shaped events are never sent. */
  private readonly scanThreads = new Set<string>();
  private readonly scanRuns = new Set<string>();
  /** M6 step B: Slack threads (X-09): their message events are sent as slack_message.created by the Slack service. */
  private readonly slackThreads = new Set<string>();
  /** Listeners that see every event sent to a user (the Slack bridge follows approvals with it). */
  private readonly observers: ((userId: string, event: RealtimeEvent) => void)[] = [];
  private inboxCounter: ((userId: string) => Promise<number>) | null = null;
  private readonly inboxTimers = new Map<string, NodeJS.Timeout>();

  /** M7 step B: which session (hash of its token) opened each socket, so logout closes only that session's. */
  private readonly socketSessions = new WeakMap<RealtimeSocket, string>();

  /** Heartbeat: a `ping` to every open socket while any is connected (the app reconnects when they stop). */
  private pingTimer: NodeJS.Timeout | null = null;

  constructor(private readonly pingMs = 25_000) {}

  add(userId: string, socket: RealtimeSocket, sessionKey?: string): () => void {
    let set = this.sockets.get(userId);
    if (!set) {
      set = new Set();
      this.sockets.set(userId, set);
    }
    set.add(socket);
    if (sessionKey) this.socketSessions.set(socket, sessionKey);
    this.startPing();
    return () => {
      set.delete(socket);
      if (set.size === 0 && this.sockets.get(userId) === set) this.sockets.delete(userId);
    };
  }

  /** Sends a ping to every open socket now (the timer calls this; stops itself when no one is connected). */
  ping(): void {
    if (this.sockets.size === 0) {
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = null;
      return;
    }
    const data = JSON.stringify({ type: "ping" } satisfies RealtimeEvent);
    for (const set of this.sockets.values()) {
      for (const s of set) {
        if (s.readyState !== OPEN) continue;
        try {
          s.send(data);
        } catch {
          // a socket that is going away; its close handler removes it
        }
      }
    }
  }

  private startPing(): void {
    if (this.pingTimer) return;
    this.pingTimer = setInterval(() => this.ping(), this.pingMs);
    this.pingTimer.unref();
  }

  /** M7 step B: the person logged out in one browser: that session's sockets close (4401); others stay. */
  closeSession(userId: string, sessionKey: string): number {
    const set = this.sockets.get(userId);
    if (!set) return 0;
    let n = 0;
    for (const socket of [...set]) {
      if (this.socketSessions.get(socket) !== sessionKey) continue;
      set.delete(socket);
      n++;
      try {
        socket.close?.(4401, "Utloggad");
      } catch {
        // already closing
      }
    }
    if (set.size === 0) this.sockets.delete(userId);
    return n;
  }

  /**
   * Marks an exchange's thread and run: their DM-style events are not delivered; the recipient's
   * owner gets a throttled `exchange.activity` instead.
   */
  hideExchange(threadId: string | null, runId: string | null, exchangeId: string): void {
    if (threadId) this.hiddenThreads.set(threadId, exchangeId);
    if (runId) this.hiddenRuns.set(runId, exchangeId);
  }

  /** Marks a scan's thread and run: their DM-shaped events are not sent (the scan is never in the DM). */
  hideScan(threadId: string | null, runId: string | null): void {
    if (threadId) this.scanThreads.add(threadId);
    if (runId) this.scanRuns.add(runId);
  }

  /** Marks a Slack conversation's hub thread: its message events are not sent as DM-shaped events. */
  hideSlack(threadId: string): void {
    this.slackThreads.add(threadId);
  }

  isSlackThread(threadId: string): boolean {
    return this.slackThreads.has(threadId);
  }

  /** Calls `fn` with every event given to toUser (before any hiding). Errors in `fn` are not the sender's. */
  /** M7: the person was deactivated: their open sockets are closed (4401, as for a missing session) and forgotten. */
  closeUser(userId: string): number {
    const set = this.sockets.get(userId);
    if (!set) return 0;
    this.sockets.delete(userId);
    for (const socket of set) {
      try {
        socket.close?.(4401, "Kontot är avstängt");
      } catch {
        // already closing
      }
    }
    return set.size;
  }

  observe(fn: (userId: string, event: RealtimeEvent) => void): void {
    this.observers.push(fn);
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
    for (const fn of this.observers) {
      try {
        fn(userId, event);
      } catch (err) {
        console.error("realtime observer failed", err);
      }
    }
    if (INBOX_EVENTS.has(event.type) ||
        ((event.type === "message.created" || event.type === "message.completed") && event.message.reportDecision)) {
      this.scheduleInbox(userId);
    }
    if (this.hidden(event)) {
      const exchangeId = this.exchangeOf(event);
      if (exchangeId && "botId" in event && typeof event.botId === "string") this.scheduleActivity(userId, exchangeId, event.botId);
      return;
    }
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

  /** The exchange a hidden event belongs to, if known. */
  private exchangeOf(event: RealtimeEvent): string | null {
    switch (event.type) {
      case "message.created":
      case "message.completed":
        return this.hiddenThreads.get(event.message.threadId) ?? null;
      case "message.delta":
        return this.hiddenThreads.get(event.threadId) ?? null;
      case "run.updated":
        return this.hiddenRuns.get(event.run.id) ?? (event.run.trigger === "exchange" ? event.run.exchangeId : null);
      case "tool_call.started":
      case "tool_call.finished":
        return this.hiddenRuns.get(event.toolCall.runId) ?? null;
      default:
        return null;
    }
  }

  /** exchange.activity at once, then at most one more per 250 ms while events keep coming. */
  private scheduleActivity(userId: string, exchangeId: string, botId: string): void {
    const key = `${userId}:${exchangeId}`;
    const pending = this.activityTimers.get(key);
    if (pending) {
      (pending as NodeJS.Timeout & { again?: boolean }).again = true;
      return;
    }
    this.sendRaw(userId, { type: "exchange.activity", exchangeId, botId });
    const timer = setTimeout(() => {
      this.activityTimers.delete(key);
      if ((timer as NodeJS.Timeout & { again?: boolean }).again) this.scheduleActivity(userId, exchangeId, botId);
    }, 250);
    timer.unref();
    this.activityTimers.set(key, timer);
  }

  private sendRaw(userId: string, event: RealtimeEvent): void {
    const set = this.sockets.get(userId);
    if (!set) return;
    const data = JSON.stringify(event);
    for (const s of set) if (s.readyState === OPEN) s.send(data);
  }

  private hidden(event: RealtimeEvent): boolean {
    switch (event.type) {
      case "message.created":
      case "message.completed":
        return (
          this.hiddenThreads.has(event.message.threadId) ||
          this.scanThreads.has(event.message.threadId) ||
          this.slackThreads.has(event.message.threadId)
        );
      case "message.delta":
        return this.hiddenThreads.has(event.threadId) || this.scanThreads.has(event.threadId) || this.slackThreads.has(event.threadId);
      case "run.updated":
        // A scan's run is sent (M5 step C), marked by run.trigger "scan"; its thread's events stay hidden.
        return event.run.trigger === "exchange" || this.hiddenRuns.has(event.run.id);
      case "tool_call.started":
      case "tool_call.finished":
        return this.hiddenRuns.has(event.toolCall.runId) || this.scanRuns.has(event.toolCall.runId);
      case "approval.created":
      case "approval.resolved":
        return this.scanThreads.has(event.approval.threadId);
      default:
        return false;
    }
  }
}
