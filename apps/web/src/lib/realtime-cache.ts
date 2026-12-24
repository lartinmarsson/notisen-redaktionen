import type { QueryClient } from "@tanstack/react-query";
import type { BotToolsResponse, ConnectorsResponse, InboxResponse, Message, QueuedMessagesResponse, RealtimeEvent, SettingsResponse } from "@redaktionen/shared";
import {
  addBoardComment,
  isActiveRun,
  keepReportDecision,
  messageAhead,
  type MessagesData,
  qk,
  refreshColleagues,
  storeAdminUser,
  refetchIfFirstLoad,
  refetchIfInsertLost,
  refresh,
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
import {
  addNotification,
  markReadInCache,
  addConnectorTriggerPoll,
  removeBoardTrigger,
  removeConnectorTrigger,
  removeRoutine,
  removeSuggestionRule,
  removeWebhook,
  setScan,
  upsertBoardTrigger,
  upsertBoardTriggerEvent,
  upsertConnectorTrigger,
  upsertConnectorTriggerEvent,
  upsertBrief,
  upsertRoutine,
  upsertRoutineRun,
  upsertSuggestion,
  upsertSuggestionRule,
  upsertWebhook,
  upsertWebhookEvent,
} from "./proactive-queries";
import { addVaultUsage, removeVaultLogin, setBrowserStatus, upsertBrowserLogin, upsertSiteRule, upsertVaultLogin } from "./browser-queries";
import { setReflectionSettings, setReviewSettings, upsertImprovement, upsertReflection, upsertToolWish } from "./improvement-queries";
import { refreshAutomations, refreshWorkspace, upsertSkill } from "./skills-queries";
import { setNotificationSettings } from "./proactive-queries";
import { applyBotTransferred, applySubstituteApproval, removeSubstitute, storeAdminBot, storeSubstitute } from "./team-queries";
import { setSlackConnection, setSlackUnread, upsertSlackRequest, upsertSlackThread } from "./slack-queries";

/**
 * Replaces a message wherever it is loaded; a new one is appended to the last page, but only
 * when that page reaches the end of the thread (after a search jump the newest messages may
 * not be loaded; paging forward fetches them).
 */
export function upsertMessage(qc: QueryClient, botId: string, message: Message): void {
  upsertMessageIn(qc, qk.messages(botId), message);
  if (message.senderType !== "user" || message.kind !== "chat") return;
  // Only GET can establish queue membership. Socket and mutation answers
  // may update or remove an existing row, never add a draft or a decision.
  const queue = qc.getQueryCache().find<QueuedMessagesResponse>({
    queryKey: qk.queuedMessages(botId), exact: false, type: "active",
  });
  if (!queue) return;
  const held = queue.state.data?.messages.find(m => m.id === message.id);
  if (!held) {
    // A can leave as B arrives, with both bot.updated events reporting the
    // same final count. The count-based query key alone won't reload B.
    if (queue.state.data === undefined && queue.state.fetchStatus === "fetching") {
      refetchIfFirstLoad(qc, queue.queryKey);
    } else if (message.runId === null && message.status === "complete") {
      void refresh(qc, { queryKey: queue.queryKey, exact: true });
    }
    return;
  }
  if (messageAhead(held, message)) return;
  // A read begun before this edit must not bring back the previous version.
  if (queue.state.fetchStatus === "fetching") void refresh(qc, { queryKey: queue.queryKey, exact: true });
  qc.setQueryData<QueuedMessagesResponse>(queue.queryKey, data => data && ({
    messages: message.runId || message.status === "stopped"
      ? data.messages.filter(m => m.id !== message.id)
      : data.messages.map(m => m.id === message.id ? message : m),
  }));
}

export function upsertMessageIn(qc: QueryClient, key: ThreadKey, message: Message): void {
  refetchIfFirstLoad(qc, key);
  qc.setQueryData<MessagesData>(key, (old) => {
    if (!old || old.pages.length === 0) return old;
    let found = false;
    const pages = old.pages.map((p) => {
      const i = p.messages.findIndex((m) => m.id === message.id);
      if (i === -1) return p;
      found = true;
      // A late "created" must neither truncate the draft nor turn a finished reply back into dots.
      const prev = p.messages[i]!;
      if (message.senderType === "user" && messageAhead(prev, message)) return p;
      if (message.status === "streaming" && (prev.status !== "streaming" || prev.text.length > message.text.length)) return p;
      const messages = p.messages.slice();
      messages[i] = keepReportDecision(prev, message);
      return { ...p, messages };
    });
    if (!found) {
      const last = pages[pages.length - 1]!;
      if (last.nextAfter !== null) return old;
      refetchIfInsertLost(qc, key, () =>
        !!qc.getQueryData<MessagesData>(key)?.pages.some((p) => p.messages.some((m) => m.id === message.id)));
      pages[pages.length - 1] = { ...last, messages: [...last.messages, message] };
    }
    return { ...old, pages };
  });
}

/**
 * Streamed text waits for the next animation frame and is written once per thread per frame,
 * not once per token (each write re-renders the open thread). Any other event writes what waits
 * first, so the order of events is kept (a delta never lands after its message.completed).
 */
const pendingDeltas = new Map<string, { qc: QueryClient; key: ThreadKey; parts: Map<string, string> }>();
let flushFrame: number | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function appendDelta(qc: QueryClient, key: ThreadKey, messageId: string, delta: string): void {
  refetchIfFirstLoad(qc, key);
  const hash = JSON.stringify(key);
  let entry = pendingDeltas.get(hash);
  if (!entry) {
    entry = { qc, key, parts: new Map() };
    pendingDeltas.set(hash, entry);
  }
  entry.parts.set(messageId, (entry.parts.get(messageId) ?? "") + delta);
  if (flushFrame === null && flushTimer === null) {
    // A hidden tab gets no animation frames: the timer writes the text there.
    flushFrame = requestAnimationFrame(flushDeltas);
    flushTimer = setTimeout(flushDeltas, 250);
  }
}

function flushDeltas(): void {
  if (flushFrame !== null) cancelAnimationFrame(flushFrame);
  if (flushTimer !== null) clearTimeout(flushTimer);
  flushFrame = null;
  flushTimer = null;
  const entries = [...pendingDeltas.values()];
  pendingDeltas.clear();
  for (const { qc, key, parts } of entries) {
    qc.setQueryData<MessagesData>(key, (old) => {
      if (!old) return old;
      let changed = false;
      const pages = old.pages.map((p) => {
        if (!p.messages.some((m) => parts.has(m.id) && m.status === "streaming")) return p;
        changed = true;
        const messages = p.messages.map((m) => {
          const delta = parts.get(m.id);
          return delta !== undefined && m.status === "streaming" ? { ...m, text: m.text + delta } : m;
        });
        return { ...p, messages };
      });
      return changed ? { ...old, pages } : old;
    });
  }
}

/** A missed message.completed must not leave the typing bubble after its run ends.
 * The server owns the final text and status, including failed and stopped replies.
 * Wait out an older snapshot without cancelling paging. First loads are already
 * covered by upsertRun's refetchIfFirstLoad. */
function recoverStreamingReply(qc: QueryClient, key: ThreadKey, runId: string): void {
  const filters = { queryKey: key, exact: true };
  const cache = qc.getQueryCache();
  const query = cache.find(filters);
  if (!query?.state.data) return;
  const reconcile = () => {
    if (cache.find(filters) !== query) return;
    const data = qc.getQueryData<MessagesData>(key);
    if (data?.pages.some(p => p.messages.some(m => m.runId === runId && m.status === "streaming"))) {
      void qc.invalidateQueries(filters, { cancelRefetch: false });
    }
  };
  if (query.state.fetchStatus === "fetching" && query.promise) void query.promise.then(reconcile, reconcile);
  else reconcile();
}

/** Applies one realtime event to the query cache. */
export function applyRealtimeEvent(qc: QueryClient, event: RealtimeEvent): void {
  if (pendingDeltas.size > 0 && event.type !== "message.delta" && event.type !== "group.message.delta") flushDeltas();
  switch (event.type) {
    case "hello":
    case "ping":
      return;
    case "message.created":
    case "message.completed":
      upsertMessage(qc, event.botId, event.message);
      return;
    case "message.delta":
      appendDelta(qc, qk.messages(event.botId), event.messageId, event.delta);
      return;
    case "run.updated":
      // A scan's run (M5 step C) has its own hidden thread: never into the DM's caches.
      if (event.run.trigger === "scan") {
        if (!isActiveRun(event.run)) {
          void refresh(qc, { queryKey: qk.scans(event.botId) });
          refreshAutomations(qc);
        }
        return;
      }
      upsertRun(qc, event.run);
      if (!isActiveRun(event.run)) {
        recoverStreamingReply(qc, event.run.slackThreadId ? qk.slackThread(event.run.slackThreadId) : qk.messages(event.botId), event.run.id);
        // Its last-run outcome, and files it may have written.
        if (["routine", "webhook", "board_trigger", "connector_trigger", "brief"].includes(event.run.trigger)) refreshAutomations(qc);
        refreshWorkspace(qc);
        // The run is over: make sure the log tab is complete.
        void refresh(qc, { queryKey: qk.run(event.run.id) });
        void refresh(qc, { queryKey: qk.events(event.botId) });
        void refresh(qc, { queryKey: qk.bots });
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
      if (event.approval.exchangeId) void refresh(qc, { queryKey: qk.exchange(event.approval.exchangeId) });
      if (event.type === "approval.resolved" && event.approval.status === "allowed_always") {
        void refresh(qc, { queryKey: qk.tools(event.botId) });
      }
      return;
    case "bot.updated": {
      // Tool loading changed (here or in another window): the mode in effect comes from GET /bots/:id/tools.
      const tools = qc.getQueryData<BotToolsResponse>(qk.tools(event.bot.id));
      if (tools?.toolLoading && tools.toolLoading.setting !== event.bot.toolLoading) void refresh(qc, { queryKey: qk.tools(event.bot.id) });
      upsertBot(qc, event.bot);
      return;
    }
    case "bot.public_updated":
      upsertColleagueBot(qc, event.bot);
      return;
    case "bot.deleted":
      qc.setQueryData<{ bots: { id: string }[] }>(qk.bots, (old) =>
        old ? { ...old, bots: old.bots.filter((b) => b.id !== event.botId) } : old,
      );
      void refresh(qc, { queryKey: qk.colleagues });
      void refresh(qc, { queryKey: qk.inbox });
      return;
    case "memory.changed":
      void refresh(qc, { queryKey: ["memory"] });
      return;
    case "connector.changed":
      // Added, changed, synced, a tool reviewed, or deleted: the lists and every bot's tools.
      if (event.deleted) {
        qc.setQueryData<ConnectorsResponse>(qk.connectors, (old) =>
          old ? { connectors: old.connectors.filter((c) => c.id !== event.connectorId) } : old,
        );
        qc.removeQueries({ queryKey: qk.admin.connectorTools(event.connectorId) });
      } else {
        void refresh(qc, { queryKey: qk.admin.connectorTools(event.connectorId) });
      }
      void refresh(qc, { queryKey: qk.connectors });
      void refresh(qc, { queryKey: qk.admin.connectors });
      void refresh(qc, { queryKey: ["tools"] });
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
      void refresh(qc, { queryKey: qk.connectors });
      void refresh(qc, { queryKey: ["tools"] });
      return;
    case "exchange.updated":
      // Sent to both owners, each with their own view. The recipient's steps are only in
      // GET /exchanges/:id, so a loaded exchange is refetched.
      upsertExchange(qc, event.exchange);
      void refresh(qc, { queryKey: qk.exchange(event.exchange.id) });
      for (const botId of new Set([event.botId, event.exchange.asker.botId, event.exchange.target.botId])) {
        void refresh(qc, { queryKey: ["exchanges", botId] });
        void refresh(qc, { queryKey: qk.events(botId) });
      }
      return;
    case "exchange.activity":
      // Something happened in the exchange's own thread (sent to the recipient's owner, at most
      // a few per second): its steps are only in GET /exchanges/:id.
      void refresh(qc, { queryKey: qk.exchange(event.exchangeId) });
      return;
    case "inbox.updated":
      // The count is the truth for the sidebar at once; the items follow with a refetch.
      qc.setQueryData<InboxResponse>(qk.inbox, (old) => (old ? { ...old, count: event.count } : old));
      void refresh(qc, { queryKey: qk.inbox });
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
      if (!isActiveRun(event.run)) {
        recoverStreamingReply(qc, qk.groupMessages(event.groupId), event.run.id);
        void refresh(qc, { queryKey: qk.run(event.run.id) });
        void refresh(qc, { queryKey: qk.events(event.botId) });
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
        void refresh(qc, { queryKey: qk.tools(event.botId) });
      }
      return;
    // Proactivity (milestone 4): routines, triggers, scans, suggestions, notifications, briefs.
    case "routine.updated":
      upsertRoutine(qc, event.routine);
      refreshAutomations(qc);
      return;
    case "routine.deleted":
      removeRoutine(qc, event.botId, event.routineId);
      refreshAutomations(qc);
      return;
    case "routine.run.updated":
      upsertRoutineRun(qc, event.run);
      refreshAutomations(qc);
      return;
    case "followups.changed":
      void refresh(qc, { queryKey: qk.followups(event.botId) });
      return;
    case "webhook.updated":
      upsertWebhook(qc, event.webhook);
      refreshAutomations(qc);
      return;
    case "webhook.deleted":
      removeWebhook(qc, event.botId, event.webhookId);
      refreshAutomations(qc);
      return;
    case "webhook.event.updated":
      upsertWebhookEvent(qc, event.event);
      refreshAutomations(qc);
      return;
    case "board_trigger.updated":
      upsertBoardTrigger(qc, event.trigger);
      refreshAutomations(qc);
      return;
    case "board_trigger.deleted":
      removeBoardTrigger(qc, event.botId, event.triggerId);
      refreshAutomations(qc);
      return;
    case "board_trigger.event.updated":
      upsertBoardTriggerEvent(qc, event.event);
      refreshAutomations(qc);
      return;
    // Connector triggers (M7 step C): new mail, new file.
    case "connector_trigger.updated":
      upsertConnectorTrigger(qc, event.trigger);
      refreshAutomations(qc);
      return;
    case "connector_trigger.deleted":
      removeConnectorTrigger(qc, event.botId, event.triggerId);
      refreshAutomations(qc);
      return;
    case "connector_trigger.event.updated":
      upsertConnectorTriggerEvent(qc, event.event);
      refreshAutomations(qc);
      return;
    case "connector_trigger.polled":
      addConnectorTriggerPoll(qc, event.poll);
      return;
    case "scan.updated":
      // Also sent when a scan ends (its run has no events of its own: it runs in a hidden thread).
      setScan(qc, event.scan);
      refreshAutomations(qc);
      void refresh(qc, { queryKey: qk.scans(event.botId) });
      void refresh(qc, { queryKey: qk.runs(event.botId) });
      return;
    case "suggestion.updated":
      upsertSuggestion(qc, event.suggestion);
      return;
    case "suggestion_rule.updated":
      upsertSuggestionRule(qc, event.rule);
      return;
    case "suggestion_rule.deleted":
      removeSuggestionRule(qc, event.botId, event.ruleId);
      return;
    case "notification.created":
      addNotification(qc, event.notification, event.unreadCount);
      return;
    case "notification.read":
      markReadInCache(qc, event.ids, event.unreadCount);
      return;
    case "brief.updated":
      upsertBrief(qc, event.brief);
      refreshAutomations(qc);
      return;
    // The browser (milestone 5): the profile's status, login requests and site rules.
    case "browser.updated":
      setBrowserStatus(qc, event.browser);
      return;
    case "browser_login.updated":
      upsertBrowserLogin(qc, event.login);
      return;
    case "browser_site_rule.updated":
      upsertSiteRule(qc, event.rule, event.deleted);
      return;
    case "notification_settings.updated":
      // The brief's time and days live here too.
      setNotificationSettings(qc, event.settings);
      refreshAutomations(qc);
      return;
    case "skill.updated":
      upsertSkill(qc, event.skill, event.deleted);
      return;
    // The vault: logins and their use, live (owner only; never a password).
    case "vault_login.updated":
      upsertVaultLogin(qc, event.login);
      return;
    case "vault_login.deleted":
      removeVaultLogin(qc, event.loginId);
      return;
    case "vault_login.used":
      addVaultUsage(qc, event.usage);
      return;
    // Self-improvement (milestone 6).
    case "review_settings.updated":
      setReviewSettings(qc, event.settings);
      return;
    case "reflection_settings.updated":
      setReflectionSettings(qc, event.settings);
      return;
    case "reflection.updated":
      upsertReflection(qc, event.reflection);
      return;
    case "improvement.updated":
      upsertImprovement(qc, event.proposal);
      // An accepted proposal changed a routine, a skill or the instruction: those come with their
      // own events; the metrics follow on their next read.
      return;
    case "tool_wish.updated":
      upsertToolWish(qc, event.wish);
      return;
    // The Slack bridge (milestone 6 step B): owner only.
    case "slack_connection.updated":
      setSlackConnection(qc, event.botId, event.connection);
      void qc.invalidateQueries({ queryKey: qk.slackInstall(event.botId) });
      return;
    case "slack_thread.updated":
      upsertSlackThread(qc, event.thread);
      return;
    case "slack_message.created":
      // Into the conversation if it is open (a closed one is read fresh when opened).
      if (qc.getQueryData(qk.slackThread(event.slackThreadId))) upsertMessageIn(qc, qk.slackThread(event.slackThreadId), event.message);
      return;
    case "slack_request.updated":
      upsertSlackRequest(qc, event.request);
      return;
    case "slack_unread.updated":
      setSlackUnread(qc, { botId: event.botId, unreadCount: event.unreadCount, unreadThreads: event.unreadThreads });
      return;
    // People (M7 step B): Personer for admins, and the pickers for everyone.
    case "user.changed":
      storeAdminUser(qc, event.user);
      return;
    case "colleagues.changed":
      refreshColleagues(qc);
      return;
    // Team management and substitutes (M8 step A).
    case "bot.transferred":
      applyBotTransferred(qc, event);
      return;
    case "admin_bot.updated":
      storeAdminBot(qc, event.bot);
      return;
    case "substitute.updated":
      storeSubstitute(qc, event.substitute);
      return;
    case "substitute.deleted":
      removeSubstitute(qc, event.substituteId);
      return;
    case "substitute_approval.updated":
      applySubstituteApproval(qc, event.item);
      return;
    case "system.emergency_stop":
      qc.setQueryData<SettingsResponse>(qk.settings, (old) =>
        old ? { ...old, settings: { ...old.settings, emergencyStop: event.active } } : old,
      );
      void refresh(qc, { queryKey: qk.settings });
      void refresh(qc, { queryKey: qk.admin.settings });
      return;
    case "browser_profile.updated":
      // M8 C (G-08): the app has no view of the logged-in sites yet; the live view reads GET /browser.
      return;
    default:
      event satisfies never;
  }
}
