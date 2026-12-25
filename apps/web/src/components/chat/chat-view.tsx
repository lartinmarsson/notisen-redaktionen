"use client";

import type { Bot, Message, ModelTier, Run } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { api, ApiError, errorMessage } from "@/lib/api";
import { loadAroundMessage, qk, refresh, markBotRead, resetToLatest, upsertRun } from "@/lib/queries";
import { upsertMessage } from "@/lib/realtime-cache";
import { DetailsPanel } from "../details/details-panel";
import { type DetailsTabId, useShell } from "../shell/shell-context";
import { useToast } from "../ui/toast";
import { ChatHeader } from "./chat-header";
import { RunInfoSheet } from "./run-info-sheet";
import { RunProgress } from "./run-progress";
import { QueuedMessages } from "./queued-messages";
import { Composer, type ComposerHandle } from "./composer";
import { EmptyThreadHint } from "./empty-thread-hint";
import { SlackConversation } from "../slack/slack-conversation";
import { ThreadSearch } from "./thread-search";
import { Transcript, type TranscriptHandle } from "./transcript";
import { useTimeline } from "./use-timeline";

/** Switching bots should not write to the hub for a read conversation, or
 * acknowledge a thread that is still loading or failed to open. */
function useMarkRead({ id, unreadCount }: Bot, ready: boolean) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!ready || !unreadCount) return;
    let frame = 0;
    const mark = () => {
      cancelAnimationFrame(frame);
      if (document.visibilityState !== "visible") return;
      frame = requestAnimationFrame(() => {
        // A visible desktop window may be behind another application.
        if (window.stringerBadge && !document.hasFocus()) return;
        void api.markRead(id).then(() => markBotRead(qc, id)).catch(() => {
          // Best effort; the count is corrected by the next bot.updated.
        });
      });
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    if (window.stringerBadge) window.addEventListener("focus", mark);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", mark);
      window.removeEventListener("focus", mark);
    };
  }, [qc, id, unreadCount, ready]);
}

/** Speed: when each bot was last asked to warm its connectors (the hub throttles too). */
const warmedAt = new Map<string, number>();

/** Opening the thread or starting to write lets the hub open the bot's connector sessions; at most once a minute, silent. */
function warmBot(botId: string) {
  const now = Date.now();
  if (now - (warmedAt.get(botId) ?? 0) < 60_000) return;
  warmedAt.set(botId, now);
  api.warmBot(botId).catch(() => undefined);
}

/**
 * ?flik=automatik (and the like) opens the details panel on that tab: links from notifications
 * and Väntar på dig. The old names (from before the four tabs) still lead to the right place.
 */
const TAB_PARAMS: Record<string, DetailsTabId> = {
  oversikt: "overview",
  automatik: "automation",
  kunskap: "knowledge",
  installningar: "settings",
  aktivitet: "activity",
  detaljer: "overview",
  verktyg: "settings",
  minne: "knowledge",
  rutiner: "automation",
  triggers: "automation",
  forslag: "automation",
  samarbete: "settings",
  logg: "activity",
  slack: "slack",
};

function useTabFromLink(botId: string) {
  const { openDetails, setDetailsTab } = useShell();
  const search = useSearchParams();
  const flik = search.get("flik");
  const uppdrag = search.get("uppdrag");
  const lastBot = useRef<string | null>(null);
  useEffect(() => {
    const botChanged = lastBot.current !== botId;
    lastBot.current = botId;
    const tab = TAB_PARAMS[flik ?? ""];
    if (!tab) {
      // Another bot: its panel starts on Översikt, as a freshly opened one.
      if (botChanged) setDetailsTab("overview");
      return;
    }
    openDetails(tab, uppdrag ?? undefined);
    const params = new URLSearchParams(window.location.search);
    params.delete("flik");
    params.delete("uppdrag");
    const rest = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${rest ? `?${rest}` : ""}`);
    // When the bot changes or a link with ?flik= is followed (also to the bot already open).
  }, [botId, flik, uppdrag]);
}

/** The bot's page: its DM, or (with ?slack=<id>) a read-only copy of one of its Slack conversations. */
export function ChatView({ bot }: { bot: Bot }) {
  const slackThreadId = useSearchParams().get("slack");
  useTabFromLink(bot.id);
  if (slackThreadId) {
    return (
      <div className="flex min-h-0 flex-1">
        <SlackConversation key={slackThreadId} bot={bot} slackThreadId={slackThreadId} />
        <DetailsPanel bot={bot} />
      </div>
    );
  }
  return <DmView bot={bot} />;
}

// Mirror separateOwnerChat in the hub. A pending approval can still be answered
// directly, and the stop button always targets the job currently running.
function queuesOwnerMessage(run: Run): boolean {
  return run.status !== "waiting_approval" && (
    (run.trigger === "routine" && run.triggerMessageId === null) ||
    ["handoff", "webhook", "connector_trigger", "board_trigger", "brief"].includes(run.trigger)
  );
}

function DmView({ bot }: { bot: Bot }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { me, focusComposerFor } = useShell();
  const { items, messages, messagesQuery, activeRun } = useTimeline(bot.id);
  // While the bot works, the chat shows a typing bubble instead of its steps. Not while it waits for a
  // decision from you: then the card is what the chat shows.
  const activeRunId = activeRun?.id;
  const activeRunIds = useMemo(() => (activeRunId ? new Set([activeRunId]) : undefined), [activeRunId]);
  const atWork = activeRun !== undefined && (activeRun.status !== "waiting_approval" || !!activeRun.waitingForExchangeId);
  // Keep the transcript quiet. Longer tasks can show a transient status by the composer.
  // Keep the open sheet mounted when the typing bubble becomes a real answer.
  const [inspecting, setInspecting] = useState<Run | null>(null);
  useEffect(() => setInspecting(null), [bot.id]);
  const typing = useMemo(() => (atWork && activeRun ? {
    bot, onInfo: () => setInspecting(activeRun),
  } : null), [atWork, activeRun, bot]);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const transcript = useRef<TranscriptHandle>(null);
  const composer = useRef<ComposerHandle>(null);
  useEffect(() => {
    if (focusComposerFor.current !== bot.id) return;
    focusComposerFor.current = null;
    // A search or dialog may already own the focus if navigation took a while.
    if (document.querySelector('[role="dialog"][data-state="open"], dialog[open]')) return;
    const active = document.activeElement;
    if (active && active !== document.body && !active.matches("a[data-bot-link]")) return;
    composer.current?.focus();
  }, [bot.id, focusComposerFor]);
  const [dragging, setDragging] = useState(false);

  useMarkRead(bot, messages.length > 0 && messagesQuery.isSuccess && !messagesQuery.hasNextPage && !messagesQuery.isRefetching);
  useEffect(() => warmBot(bot.id), [bot.id]);

  const {
    fetchNextPage,
    fetchPreviousPage,
    hasNextPage,
    hasPreviousPage,
    isFetchingNextPage,
    isFetchingPreviousPage,
  } = messagesQuery;

  const onSend = useCallback(
    async (text: string, tier: ModelTier | null, files: string[], important: boolean, independent?: boolean) => {
      setSendError(null);
      try {
        const res = await api.sendMessage(bot.id, {
          text,
          ...(independent ? { independent: true } : {}),
          ...(files.length ? { files } : {}),
          ...(replyTo ? { replyToId: replyTo.id } : {}),
          ...(tier ? { tier } : {}),
          ...(important ? { important: true } : {}),
        });
        setReplyTo(null);
        transcript.current?.scrollToBottom();
        // After a search jump the newest messages may not be loaded: go back to them.
        if (hasNextPage) void resetToLatest(qc, bot.id);
        else upsertMessage(qc, bot.id, res.message);
        // Picks up the run this message started (or steered); run.updated may already be
        // ahead of this response, and upsertRun / useRuns keep the newer copy by updatedAt.
        void refresh(qc, { queryKey: qk.runs(bot.id) });
        return true;
      } catch (err) {
        setSendError(err instanceof ApiError && (err.code === "network" || err.code === "unreachable")
          ? "Stringer kunde inte bekräfta att meddelandet kom fram. Kontrollera chatten och kön innan du skickar igen."
          : errorMessage(err));
        return false;
      }
    },
    [bot.id, qc, replyTo, hasNextPage],
  );

  const onStop = useCallback(async () => {
    if (!activeRun) return;
    setStopping(true);
    try {
      const res = await api.stopRun(activeRun.id);
      upsertRun(qc, res.run);
    } catch (err) {
      toast.error(err);
    } finally {
      setStopping(false);
    }
  }, [activeRun, qc, toast]);

  const loadOlder = useCallback(() => {
    if (hasPreviousPage && !isFetchingPreviousPage) void fetchPreviousPage();
  }, [fetchPreviousPage, hasPreviousPage, isFetchingPreviousPage]);
  const loadNewer = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [fetchNextPage, hasNextPage, isFetchingNextPage]);
  const showLatest = useCallback(() => {
    transcript.current?.scrollToBottom();
    void resetToLatest(qc, bot.id);
  }, [qc, bot.id]);

  /**
   * Scrolls to a message (a search hit or a replied-to message). If it is not loaded, the
   * thread is reloaded around it (GET …/messages?around=) and pages on in both directions.
   */
  const jumpTo = useCallback(
    async (id: string) => {
      setSearchOpen(false);
      try {
        await loadAroundMessage(qc, bot.id, id);
      } catch (err) {
        toast.error(err);
        return;
      }
      // Give React a few frames to render the new page.
      for (let i = 0; i < 20; i++) {
        if (transcript.current?.scrollToMessage(id)) {
          setHighlightId(id);
          setTimeout(() => setHighlightId((h) => (h === id ? null : h)), 2500);
          return;
        }
        await new Promise((r) => requestAnimationFrame(r));
      }
      toast.info("Meddelandet kunde inte visas.");
    },
    [qc, bot.id, toast],
  );

  const onJump = useCallback((id: string) => void jumpTo(id), [jumpTo]);

  const linkedMessage = useSearchParams().get("meddelande");
  const jumped = useRef<string | null>(null);
  useEffect(() => {
    if (!linkedMessage || !messagesQuery.isSuccess || jumped.current === linkedMessage) return;
    jumped.current = linkedMessage;
    void jumpTo(linkedMessage);
  }, [linkedMessage, messagesQuery.isSuccess, jumpTo]);

  const onReply = useCallback((m: Message) => {
    setReplyTo(m);
    composer.current?.focus();
  }, []);

  return (
    <div className="flex min-h-0 flex-1">
      <section
        className="relative flex min-w-0 flex-1 flex-col"
        aria-label={`Chatt med ${bot.name}`}
        onDragEnter={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          setDragging(false);
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setDragging(false);
          composer.current?.addFiles(Array.from(e.dataTransfer.files));
        }}
        data-testid="chat-drop-zone"
      >
        {dragging && (
          <div
            className="pointer-events-none absolute inset-2 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-accent bg-accent-soft/70 text-[15px] font-medium text-accent-text"
            data-testid="drop-overlay"
          >
            Släpp filerna för att bifoga dem till {bot.name}
          </div>
        )}
        <ChatHeader
          bot={bot}
          activeRun={activeRun}
          searchOpen={searchOpen}
          onToggleSearch={() => setSearchOpen(!searchOpen)}
        />
        {searchOpen && (
          <ThreadSearch
            botId={bot.id}
            botName={bot.name}
            onPick={(id) => void jumpTo(id)}
            onClose={() => setSearchOpen(false)}
          />
        )}
        <Transcript
          key={messagesQuery.isPending ? "loading" : "loaded"}
          ref={transcript}
          label={`Samtal med ${bot.name}`}
          limitInitialHistory={!bot.unreadCount && !linkedMessage}
          speakerFor={() => bot}
          empty={!activeRun && <EmptyThreadHint bot={bot} onPick={(prompt) => composer.current?.insertPrompt(prompt)} />}
          items={items}
          messages={messages}
          loading={messagesQuery.isPending}
          error={messagesQuery.error ? errorMessage(messagesQuery.error) : null}
          hasOlder={hasPreviousPage}
          loadingOlder={isFetchingPreviousPage}
          onLoadOlder={loadOlder}
          hasNewer={hasNextPage}
          loadingNewer={isFetchingNextPage}
          onLoadNewer={loadNewer}
          onShowLatest={showLatest}
          highlightId={highlightId}
          onReply={onReply}
          onJump={onJump}
          foldSteps
          activeRunIds={activeRunIds}
          typing={typing}
        />
        {inspecting?.botId === bot.id && (
          <RunInfoSheet run={activeRun?.id === inspecting.id ? activeRun : inspecting} botName={bot.name}
            open onOpenChange={(open) => { if (!open) setInspecting(null); }} />
        )}
        {typing && activeRun && <RunProgress key={activeRun.id} run={activeRun} items={items} onInfo={typing.onInfo} />}
        <QueuedMessages key={`queue-${bot.id}`} botId={bot.id} count={bot.queuedMessages ?? 0}
          focusComposer={() => composer.current?.focus()} />
        <Composer
          key={bot.id}
          ref={composer}
          draftKey={bot.id}
          targetName={bot.name}
          tierChoice
          importantChoice
          attachments
          working={activeRun !== undefined}
          queueNext={bot.ownerId === me.id && !!activeRun && queuesOwnerMessage(activeRun)}
          allowIndependent={bot.ownerId === me.id && bot.queuedMessages !== undefined && !!activeRun && activeRun.status !== "waiting_approval"}
          replyTo={replyTo}
          onCancelReply={() => setReplyTo(null)}
          onSend={onSend}
          onTyping={() => warmBot(bot.id)}
          onStop={() => void onStop()}
          stopping={stopping}
          error={sendError}
        />
      </section>
      <DetailsPanel bot={bot} />
    </div>
  );
}
