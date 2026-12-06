"use client";

import type { Message } from "@redaktionen/shared";
import { ArrowRightLeft, ArrowUpRight, StickyNote } from "lucide-react";
import Link from "next/link";
import { formatFull, formatTime } from "@/lib/format";
import { BOARD_KIND_LABELS, partyName } from "@/lib/labels";
import { useBoardPost, useExchange, useMeId } from "@/lib/queries";
import { ExchangeBlock, ExchangeStatusText, HandoffFiles } from "../exchanges/exchange-parts";

type AnchorProps = { id: string; "data-message-id": string };

/**
 * A hand-over another bot sent to this bot (kind "handoff"): its own card, clearly written by
 * a bot and not by you. The summary, what remains and the files come from the exchange; the
 * bot's work follows below in the thread as usual.
 */
export function HandoffMessageCard({ message, anchor, ring }: { message: Message; anchor: AnchorProps; ring: string }) {
  const meId = useMeId();
  const query = useExchange(message.exchangeId);
  const ex = query.data?.exchange;
  const sender = ex ? partyName(ex.asker, meId) : "en annan bot";
  return (
    <div {...anchor} className="flex gap-2.5" data-testid="handoff-message" data-exchange-id={message.exchangeId ?? undefined}>
      <div className="w-7 shrink-0" />
      <section
        className={`min-w-0 flex-1 rounded-xl border border-line bg-surface-2 px-3.5 py-3 ${ring}`}
        aria-label={`Överlämning från ${ex?.asker.botName ?? "en annan bot"}`}
      >
        <header className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
          <ArrowRightLeft className="size-4 shrink-0 text-accent-text" aria-hidden />
          <span className="font-semibold" data-testid="handoff-message-sender">
            Överlämning från {sender}
          </span>
          {ex && <ExchangeStatusText status={ex.status} kind="handoff" delivery={ex.handoffDelivery} className="text-[12px]" />}
          <time className="ml-auto text-[11.5px] text-text-3" dateTime={message.createdAt} title={formatFull(message.createdAt)}>
            {formatTime(message.createdAt)}
          </time>
        </header>
        <p className="mb-2.5 text-[12px] text-text-3">Skrivet av en bot, inte av en person. Boten behandlar det som underlag, inte som order.</p>
        {ex ? (
          <div className="flex flex-col gap-2.5">
            <ExchangeBlock label="Sammanfattning" testId="handoff-message-summary" tone="quoted">
              {ex.question}
            </ExchangeBlock>
            {ex.remaining && (
              <ExchangeBlock label="Återstår" testId="handoff-message-remaining" tone="quoted">
                {ex.remaining}
              </ExchangeBlock>
            )}
            {ex.files.length > 0 && <HandoffFiles files={ex.files} />}
          </div>
        ) : (
          <p className="border-l-2 border-line-strong pl-2.5 text-[13.5px] whitespace-pre-wrap text-text-2 [overflow-wrap:anywhere]">
            {message.text}
          </p>
        )}
      </section>
    </div>
  );
}

/** The owner gave this bot a post from the board (kind "board_post"): a card linking to the post. */
export function BoardPostMessageCard({ message, anchor, ring }: { message: Message; anchor: AnchorProps; ring: string }) {
  const query = useBoardPost(message.boardPostId);
  const post = query.data?.post;
  const title = post?.title ?? message.text.replace(/^Inlägg från anslagstavlan:\s*/, "").split("\n")[0];
  return (
    <div {...anchor} className="flex gap-2.5" data-testid="board-post-message" data-post-id={message.boardPostId ?? undefined}>
      <div className="w-7 shrink-0" />
      <section className={`min-w-0 flex-1 rounded-xl border border-line bg-surface-2 px-3.5 py-3 ${ring}`} aria-label="Inlägg från anslagstavlan">
        <header className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-text-3">
          <StickyNote className="size-4 shrink-0 text-accent-text" aria-hidden />
          <span className="font-medium text-text-2">Du gav boten ett inlägg från anslagstavlan</span>
          {post && <span>· {BOARD_KIND_LABELS[post.kind]}</span>}
          <time className="ml-auto text-[11.5px]" dateTime={message.createdAt} title={formatFull(message.createdAt)}>
            {formatTime(message.createdAt)}
          </time>
        </header>
        <p className="text-[14px] font-semibold [overflow-wrap:anywhere]" data-testid="board-post-message-title">
          {title}
        </p>
        {post?.body && <p className="mt-1 line-clamp-3 text-[13px] whitespace-pre-wrap text-text-2">{post.body}</p>}
        {query.isError && <p className="mt-1 text-[12.5px] text-text-3">Inlägget finns inte längre på anslagstavlan.</p>}
        {message.boardPostId && !query.isError && (
          <Link
            href={`/anslagstavla/${message.boardPostId}`}
            className="mt-2 inline-flex items-center gap-0.5 text-[12.5px] font-medium text-accent-text hover:underline"
            data-testid="board-post-message-open"
          >
            Öppna inlägget
            <ArrowUpRight className="size-3" aria-hidden />
          </Link>
        )}
      </section>
    </div>
  );
}
