"use client";

import type { Bot, Message } from "@redaktionen/shared";
import { ArrowLeft, Hash, MessageCircle } from "lucide-react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef } from "react";
import { errorMessage } from "@/lib/api";
import { joinNames } from "@/lib/labels";
import { qk, useSlackThreadMessages } from "@/lib/queries";
import { markSlackThreadRead, useSlackThreadInfo } from "@/lib/slack-queries";
import { Transcript, type TranscriptHandle } from "../chat/transcript";
import { useThreadTimeline } from "../chat/use-timeline";
import { MenuButton } from "../shell/mobile-top-bar";
import { useShell } from "../shell/shell-context";
import { BotAvatar } from "../ui/avatar";
import { participantNames, slackPlace } from "./slack-parts";

const noop = () => {};

/**
 * A Slack conversation of the bot, read only (X-09): the hub's copy, with who wrote each message,
 * and the runs, tool calls and approval cards as in the DM. Answers are written in Slack.
 */
export function SlackConversation({ bot, slackThreadId }: { bot: Bot; slackThreadId: string }) {
  const query = useSlackThreadMessages(slackThreadId);
  const { items, messages } = useThreadTimeline(query);
  const { openDetails } = useShell();
  const transcript = useRef<TranscriptHandle>(null);
  // Filled when the conversation (or the list) was loaded, and kept live by slack_thread.updated.
  const detail = useSlackThreadInfo(slackThreadId);
  const qc = useQueryClient();
  const unread = detail?.unreadCount ?? 0;
  // Open means read: once now, and again when a message arrives while it is open.
  useEffect(() => {
    if (unread > 0) void markSlackThreadRead(qc, slackThreadId).catch(() => undefined);
  }, [unread, qc, slackThreadId]);
  const jump = useCallback((id: string) => {
    transcript.current?.scrollToMessage(id);
  }, []);
  const Icon = detail?.isDm ? MessageCircle : Hash;
  const people = participantNames(detail);
  const place = detail ? (detail.isDm ? "direktmeddelande" : slackPlace(detail)) : "Slack";

  return (
    <section className="relative flex min-h-0 min-w-0 flex-1 flex-col" aria-label={`Slack-samtal med ${bot.name}`} data-testid="slack-conversation" data-slack-thread-id={slackThreadId}>
      <header className="flex h-14 shrink-0 items-center gap-1 border-b border-line px-2 sm:px-3">
        <MenuButton />
        <Link
          href={`/bot/${bot.id}`}
          aria-label={`Tillbaka till chatten med ${bot.name}`}
          className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-text-2 hover:bg-surface-2 hover:text-text"
          data-testid="slack-back"
        >
          <ArrowLeft className="size-4" aria-hidden />
        </Link>
        <BotAvatar avatar={bot.avatar} size={28} className="hidden sm:inline-flex" />
        <div className="min-w-0 flex-1 px-1.5">
          <p className="truncate text-[15px] font-semibold" data-testid="slack-conversation-title">
            {detail?.title || `${bot.name} i Slack`}
          </p>
          <p className="flex items-center gap-1 text-xs text-text-3" data-testid="slack-conversation-place">
            <Icon className="size-3 shrink-0" aria-hidden />
            <span className="truncate">
              {bot.name} i Slack · {place}
              {people.length > 0 && (
                <span className="hidden sm:inline" data-testid="slack-participants">
                  {" "}
                  · med {joinNames(people)}
                </span>
              )}
            </span>
          </p>
        </div>
        <button
          type="button"
          onClick={() => openDetails("slack")}
          className="shrink-0 rounded-md px-2 py-1 text-[13px] font-medium text-accent-text hover:bg-surface-2"
          data-testid="slack-all-conversations"
        >
          Alla samtal
        </button>
      </header>
      <p className="border-b border-line bg-surface-2 px-4 py-2 text-center text-xs text-text-2" data-testid="slack-copy-note">
        En kopia av ett samtal i Slack. Svar skrivs i Slack.
        {/* Phones: who took part gets its own line here instead of being cut off in the header. */}
        {people.length > 0 && (
          <span className="mt-0.5 block text-text-3 sm:hidden" data-testid="slack-participants-phone">
            Med {joinNames(people)}
          </span>
        )}
      </p>
      <Transcript
        ref={transcript}
        label={`Slack-samtal med ${bot.name}`}
        speakerFor={() => bot}
        empty={<p className="py-10 text-center text-[13.5px] text-text-3">Inga meddelanden i samtalet.</p>}
        items={items}
        messages={messages}
        loading={query.isPending}
        error={query.error ? errorMessage(query.error) : null}
        hasOlder={false}
        loadingOlder={false}
        onLoadOlder={noop}
        hasNewer={false}
        loadingNewer={false}
        onLoadNewer={noop}
        onShowLatest={noop}
        highlightId={null}
        onReply={noop as (m: Message) => void}
        onJump={jump}
        threadKey={qk.slackThread(slackThreadId)}
        readOnly
        showNames
      />
    </section>
  );
}
