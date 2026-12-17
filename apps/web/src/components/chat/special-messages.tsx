"use client";

import type { Message } from "@redaktionen/shared";
import { ArrowRightLeft, ArrowUpRight, ChevronRight, MessagesSquare, StickyNote } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { excerpt, formatFull, formatTime, formatUsd } from "@/lib/format";
import { BOARD_KIND_LABELS, partyName } from "@/lib/labels";
import { useBoardPost, useExchange, useMeId } from "@/lib/queries";
import { ExchangeAnswer, ExchangeBlock, exchangeReason, ExchangeStatusText, HandoffFiles } from "../exchanges/exchange-parts";
import { WorkDetails } from "./work-details";

type AnchorProps = { id: string; "data-message-id": string };

/**
 * Another bot asked this bot a question (kind "bot_question", written when the question ended): the same
 * collapsed card the asker's thread shows for its ask_bot call, here as "Researchern frågade mig". Expanded:
 * the question, the context and the answer from the exchange (its recipient's owner sees all of it).
 */
export function BotQuestionMessageCard({ message, anchor, ring }: { message: Message; anchor: AnchorProps; ring: string }) {
  const [open, setOpen] = useState(false);
  const meId = useMeId();
  const query = useExchange(message.exchangeId);
  const ex = query.data?.exchange;
  const asker = ex ? partyName(ex.asker, meId) : "En annan bot";
  const reason = ex ? exchangeReason(ex, meId) : null;
  const contentId = `bot-question-${message.id}`;
  return (
    <div {...anchor} className={`pl-10 ${ring}`} data-testid="bot-question-message" data-exchange-id={message.exchangeId ?? undefined}>
      <div className="rounded-lg border border-line bg-surface">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={contentId}
          onClick={() => setOpen(!open)}
          className="flex w-full flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg px-2.5 py-2 text-left text-[13.5px] hover:bg-surface-2"
        >
          <ChevronRight className={`size-3 shrink-0 text-text-3 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
          <MessagesSquare className="size-3.5 shrink-0 text-text-3" aria-hidden />
          <span className="min-w-0 font-medium" data-testid="bot-question-title">
            {asker} frågade mig
          </span>
          {ex && <ExchangeStatusText status={ex.status} className="text-[13px]" />}
          <time className="ml-auto text-[12px] text-text-3" dateTime={message.createdAt} title={formatFull(message.createdAt)}>
            {formatTime(message.createdAt)}
          </time>
        </button>
        {!open && (
          <p className="truncate px-2.5 pb-1.5 pl-[2.6rem] text-[13px] text-text-3" title={ex?.question ?? message.text}>
            {ex?.question ?? message.text}
          </p>
        )}
        {open && (
          <div id={contentId} className="flex flex-col gap-3 border-t border-line px-3 py-3 sm:pl-[2.6rem]">
            {ex ? (
              <>
                <ExchangeBlock label="Fråga" testId="bot-question-question" tone="quoted">
                  {ex.question}
                </ExchangeBlock>
                {ex.context && (
                  <ExchangeBlock label="Underlag" tone="quoted">
                    {ex.context}
                  </ExchangeBlock>
                )}
                {ex.status === "answered" && ex.answer !== null && <ExchangeAnswer text={ex.answer} />}
                {reason && <p className="text-[13.5px] text-danger [overflow-wrap:anywhere]">{reason}</p>}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-3">
                  {ex.costUsd > 0 && <span className="tabular">Kostnad {formatUsd(ex.costUsd)}</span>}
                  <Link
                    href={`/fraga/${ex.id}`}
                    className="inline-flex items-center gap-0.5 font-medium text-accent-text hover:underline"
                    data-testid="bot-question-open"
                  >
                    Öppna frågan
                    <ArrowUpRight className="size-3" aria-hidden />
                  </Link>
                </div>
              </>
            ) : (
              <p className="text-[13.5px] whitespace-pre-wrap text-text-2 [overflow-wrap:anywhere]">{message.text}</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** A routing note and byline often precede the actual subject of a news tip. */
export function handoffPreview(summary: string, limit = 160) {
  const [first = "", ...body] = summary.trim().split(/\r?\n+/);
  const subject = body.length && /^nytt (?:riks)?tips för (?:bearbetning|publicering)\b/i.test(first) ? body.join(" ") : summary;
  return excerpt(subject, limit);
}

/**
 * A hand-over another bot sent to this bot (kind "handoff"): its own card, clearly written by
 * a bot and not by you. The summary, what remains and the files come from the exchange; the
 * bot's work follows below in the thread as usual.
 */
export function HandoffMessageCard({ message, anchor, ring, highlighted }: {
  message: Message; anchor: AnchorProps; ring: string; highlighted?: boolean;
}) {
  const meId = useMeId();
  const query = useExchange(message.exchangeId);
  const ex = query.data?.exchange;
  const sender = ex ? partyName(ex.asker, meId) : "en annan bot";
  const summary = ex?.question ?? message.text;
  const length = summary.length + (ex?.remaining?.length ?? 0);
  const compact = length > 200 || summary.split("\n").length > 3 || (ex?.files.length ?? 0) > 2;
  const details = (
    <>
      <p className="mb-2.5 text-[12.5px] text-text-3">Skrivet av en bot, inte av en person. Boten behandlar det som underlag, inte som order.</p>
      {ex ? (
        <div className="flex flex-col gap-2.5">
          <ExchangeBlock label="Sammanfattning" testId="handoff-message-summary" tone="quoted">{ex.question}</ExchangeBlock>
          {ex.remaining && (
            <ExchangeBlock label="Återstår" testId="handoff-message-remaining" tone="quoted">{ex.remaining}</ExchangeBlock>
          )}
          {ex.files.length > 0 && <HandoffFiles files={ex.files} />}
        </div>
      ) : (
        <p className="border-l-2 border-line-strong pl-2.5 text-[14px] whitespace-pre-wrap text-text-2 [overflow-wrap:anywhere]">
          {message.text}
        </p>
      )}
    </>
  );
  return (
    <div {...anchor} className="flex gap-3" data-testid="handoff-message" data-exchange-id={message.exchangeId ?? undefined}>
      <div className="w-7 shrink-0" />
      <section
        className={`min-w-0 flex-1 rounded-xl border border-line bg-surface-2 px-3.5 py-3 ${ring}`}
        aria-label={`Överlämning från ${ex?.asker.botName ?? "en annan bot"}`}
      >
        <header className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13.5px]">
          <ArrowRightLeft className="size-4 shrink-0 text-accent-text" aria-hidden />
          <span className="font-semibold" data-testid="handoff-message-sender">
            Överlämning från {sender}
          </span>
          {ex && <ExchangeStatusText status={ex.status} kind="handoff" outcome={ex.statusMessage} publishedEdit={ex.publishedEdit} delivery={ex.handoffDelivery} className="text-[12.5px]" />}
          <time className="ml-auto text-[12px] text-text-3" dateTime={message.createdAt} title={formatFull(message.createdAt)}>
            {formatTime(message.createdAt)}
          </time>
        </header>
        {compact ? (
          <WorkDetails
            highlighted={highlighted}
            label="Visa hela underlaget"
            preview={<p className="text-sm text-text-2 [overflow-wrap:anywhere]">{handoffPreview(summary)}</p>}
          >
            {details}
          </WorkDetails>
        ) : details}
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
    <div {...anchor} className="flex gap-3" data-testid="board-post-message" data-post-id={message.boardPostId ?? undefined}>
      <div className="w-7 shrink-0" />
      <section className={`min-w-0 flex-1 rounded-xl border border-line bg-surface-2 px-3.5 py-3 ${ring}`} aria-label="Inlägg från anslagstavlan">
        <header className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-text-3">
          <StickyNote className="size-4 shrink-0 text-accent-text" aria-hidden />
          <span className="font-medium text-text-2">
            {post?.task ? `Ärende #${post.task.number} från anslagstavlan` : "Du gav boten ett inlägg från anslagstavlan"}
          </span>
          {post && !post.task && <span>· {BOARD_KIND_LABELS[post.kind]}</span>}
          <time className="ml-auto text-[12px]" dateTime={message.createdAt} title={formatFull(message.createdAt)}>
            {formatTime(message.createdAt)}
          </time>
        </header>
        <p className="text-[14.5px] font-semibold [overflow-wrap:anywhere]" data-testid="board-post-message-title">
          {title}
        </p>
        {post?.body && <p className="mt-1 line-clamp-3 text-[13.5px] whitespace-pre-wrap text-text-2">{post.body}</p>}
        {query.isError && <p className="mt-1 text-[13px] text-text-3">Inlägget finns inte längre på anslagstavlan.</p>}
        {message.boardPostId && !query.isError && (
          <Link
            href={`/anslagstavla/${message.boardPostId}`}
            className="mt-2 inline-flex items-center gap-0.5 text-[13px] font-medium text-accent-text hover:underline"
            data-testid="board-post-message-open"
          >
            {post?.task ? "Öppna ärendet" : "Öppna inlägget"}
            <ArrowUpRight className="size-3" aria-hidden />
          </Link>
        )}
      </section>
    </div>
  );
}
