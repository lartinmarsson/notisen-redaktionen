"use client";

import type { Bot, SlackThread } from "@redaktionen/shared";
import { Hash, MessageCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { errorMessage } from "@/lib/api";
import { formatFull, formatWhen } from "@/lib/format";
import { useMediaQuery } from "@/lib/use-media-query";
import { useSlackThreads } from "@/lib/slack-queries";
import { useShell } from "../shell/shell-context";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { participantNames, slackConversationHref, slackPlace } from "./slack-parts";
import { joinNames } from "@/lib/labels";

function ThreadRow({ thread, onOpen }: { thread: SlackThread; onOpen: () => void }) {
  const Icon = thread.isDm ? MessageCircle : Hash;
  const when = thread.lastMessageAt ?? thread.createdAt;
  const unread = thread.unreadCount;
  const people = participantNames(thread);
  return (
    <li className="border-b border-line last:border-0">
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full items-start gap-2.5 rounded-md px-1 py-2.5 text-left hover:bg-surface-2"
        data-testid="slack-thread-row"
        data-slack-thread-id={thread.id}
        data-unread={unread}
      >
        <Icon className="mt-0.5 size-3.5 shrink-0 text-text-3" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className={`block truncate text-[13.5px] ${unread > 0 ? "font-semibold" : "font-medium"}`} data-testid="slack-thread-title">
            {thread.title || "(utan text)"}
          </span>
          {people.length > 0 && (
            <span className="mt-0.5 block truncate text-xs text-text-2" data-testid="slack-thread-participants">
              Med {joinNames(people)}
            </span>
          )}
          <span className="mt-0.5 block text-xs text-text-3">
            <span data-testid="slack-thread-place">{thread.isDm ? "Direktmeddelande" : slackPlace(thread)}</span> ·{" "}
            <span title={formatFull(when)}>{formatWhen(when)}</span> · {thread.messageCount}{" "}
            {thread.messageCount === 1 ? "meddelande" : "meddelanden"}
          </span>
        </span>
        {unread > 0 && (
          <span
            className="tabular mt-0.5 min-w-5 shrink-0 rounded-full bg-accent px-1.5 text-center text-[11px] leading-5 font-semibold text-on-accent"
            aria-label={`${unread} olästa`}
            data-testid="slack-thread-unread"
          >
            {unread}
          </span>
        )}
      </button>
    </li>
  );
}

/** Aktivitet → Slack-samtal: the bot's conversations in Slack, newest activity first (read only). */
export function SlackThreadList({ bot }: { bot: Bot }) {
  const threads = useSlackThreads(bot.id);
  const router = useRouter();
  const { setDetailsOpen } = useShell();
  const wide = useMediaQuery("(min-width: 1280px)");
  if (threads.isPending) return <Spinner className="size-4 text-text-3" label="Laddar samtal" />;
  if (threads.error) return <p role="alert" className="text-sm text-danger">{errorMessage(threads.error)}</p>;
  const all = threads.data.pages.flatMap((p) => p.threads);
  const open = (t: SlackThread) => {
    // On a narrow screen the panel covers the chat: close it so the conversation is seen.
    if (!wide) setDetailsOpen(false);
    router.push(slackConversationHref(bot.id, t.id));
  };
  return (
    <section data-testid="slack-thread-list">
      <p className="mb-2 text-xs text-text-3">
        Samtal där {bot.name} deltog i Slack. Här läser du en kopia; svaren skrivs i Slack.
      </p>
      {all.length === 0 ? (
        <p className="text-[13.5px] text-text-3" data-testid="slack-threads-empty">
          Inga samtal ännu. Nämn @{bot.name} i en kanal där boten är inbjuden, eller skriv direkt till den.
        </p>
      ) : (
        <ul className="flex flex-col">
          {all.map((t) => (
            <ThreadRow key={t.id} thread={t} onOpen={() => open(t)} />
          ))}
        </ul>
      )}
      {threads.hasNextPage && (
        <Button size="sm" className="mt-2" onClick={() => void threads.fetchNextPage()} disabled={threads.isFetchingNextPage}>
          Visa äldre samtal
        </Button>
      )}
    </section>
  );
}
