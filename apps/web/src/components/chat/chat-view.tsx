"use client";

import type { Bot, Message } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { upsertBot, upsertRun, useActiveRun } from "@/lib/queries";
import { upsertMessage } from "@/lib/realtime-cache";
import { DetailsPanel } from "../details/details-panel";
import { useToast } from "../ui/toast";
import { ChatHeader } from "./chat-header";
import { Composer, type ComposerHandle } from "./composer";
import { ThreadSearch } from "./thread-search";
import { Transcript, type TranscriptHandle } from "./transcript";
import { useTimeline } from "./use-timeline";

/** Opening the thread (and seeing new messages while it is open) marks it read. */
function useMarkRead(bot: Bot) {
  const qc = useQueryClient();
  const unread = bot.unreadCount ?? 0;
  const botRef = useRef(bot);
  botRef.current = bot;

  const mark = useCallback(() => {
    if (document.visibilityState !== "visible") return;
    api
      .markRead(botRef.current.id)
      .then(() => upsertBot(qc, { ...botRef.current, unreadCount: 0 }))
      .catch(() => {
        // Marking read is best effort; the count is corrected by the next bot.updated.
      });
  }, [qc]);

  useEffect(() => {
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [bot.id, mark]);

  useEffect(() => {
    if (unread > 0) mark();
  }, [unread, mark]);
}

export function ChatView({ bot }: { bot: Bot }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [steered, setSteered] = useState<ReadonlySet<string>>(new Set());
  const { items, messages, messagesQuery } = useTimeline(bot.id, steered);
  const activeRun = useActiveRun(bot.id);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const transcript = useRef<TranscriptHandle>(null);
  const composer = useRef<ComposerHandle>(null);

  useMarkRead(bot);

  const onSend = useCallback(
    async (text: string) => {
      setSendError(null);
      try {
        const res = await api.sendMessage(bot.id, { text, ...(replyTo ? { replyToId: replyTo.id } : {}) });
        upsertMessage(qc, bot.id, res.message);
        if (res.steered) setSteered((s) => new Set(s).add(res.message.id));
        setReplyTo(null);
        transcript.current?.scrollToBottom();
        return true;
      } catch (err) {
        setSendError(errorMessage(err));
        return false;
      }
    },
    [bot.id, qc, replyTo],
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

  const { fetchNextPage, hasNextPage, isFetchingNextPage } = messagesQuery;
  const loadOlder = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [fetchNextPage, hasNextPage, isFetchingNextPage]);

  /** Scrolls to a message, loading older pages until it is there. */
  const jumpTo = useCallback(
    async (id: string) => {
      setSearchOpen(false);
      for (let i = 0; i < 40; i++) {
        if (transcript.current?.scrollToMessage(id)) {
          setHighlightId(id);
          setTimeout(() => setHighlightId((h) => (h === id ? null : h)), 2500);
          return;
        }
        const res = await fetchNextPage();
        await new Promise((r) => requestAnimationFrame(r));
        if (!res.hasNextPage && i > 0 && !document.getElementById(`msg-${id}`)) break;
      }
      toast.info("Meddelandet kunde inte visas.");
    },
    [fetchNextPage, toast],
  );

  const onReply = useCallback((m: Message) => {
    setReplyTo(m);
    composer.current?.focus();
  }, []);

  return (
    <div className="flex min-h-0 flex-1">
      <section className="flex min-w-0 flex-1 flex-col" aria-label={`Chatt med ${bot.name}`}>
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
          ref={transcript}
          bot={bot}
          items={items}
          messages={messages}
          loading={messagesQuery.isPending}
          error={messagesQuery.error ? errorMessage(messagesQuery.error) : null}
          hasOlder={hasNextPage}
          loadingOlder={isFetchingNextPage}
          onLoadOlder={loadOlder}
          highlightId={highlightId}
          onReply={onReply}
          onJump={(id) => void jumpTo(id)}
        />
        <Composer
          ref={composer}
          bot={bot}
          working={activeRun !== undefined}
          replyTo={replyTo}
          onCancelReply={() => setReplyTo(null)}
          onSend={onSend}
          onStop={() => void onStop()}
          stopping={stopping}
          error={sendError}
        />
      </section>
      <DetailsPanel bot={bot} />
    </div>
  );
}
