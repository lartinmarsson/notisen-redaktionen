"use client";

import type { Message } from "@redaktionen/shared";
import { ArrowDown } from "lucide-react";
import { MESSAGES_PAGE_SIZE } from "@/lib/api";
import type { ThreadKey } from "@/lib/queries";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { formatDay, sameDay } from "@/lib/format";
import { Spinner } from "../ui/spinner";
import { ApprovalCard } from "./approval-card";
import { MessageItem, type Speaker } from "./message-item";
import { ToolRow } from "./tool-row";
import { TOOL_GROUP_MIN, ToolGroup } from "./tool-group";
import { ThreadLoginCard } from "../browser/thread-login-card";
import { ExchangeRow } from "../exchanges/exchange-row";
import { HandoffRow } from "../exchanges/handoff-row";
import { isStep, type StepItem, stepRunId, STEPS_IN_CHAT_KEY, TypingRow } from "./run-steps";
import type { TimelineItem } from "./use-timeline";
import { groupRelayNotices } from "./relay-groups";
import { RelayCard } from "./relay-card";

/** The wrapper of one transcript item (message, tool row, card) by its item id. */
function itemNode(scroller: HTMLElement, id: string): HTMLElement | null {
  return scroller.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(id)}"]`);
}

export type TranscriptHandle = { scrollToMessage: (id: string) => boolean; scrollToBottom: () => void };

type Props = {
  /** The log's accessible name ("Samtal med Sälj"). */
  label: string;
  /** Mount the tail of a DM first. Keep all pages in the query cache. */
  limitInitialHistory?: boolean;
  /** Who wrote a bot message: the DM's bot, or a group member. */
  speakerFor: (m: Message) => Speaker;
  /** Shown when the thread is empty. */
  empty: React.ReactNode;
  /** Group chats: member names for who got the floor; the thread's cache entry. */
  groupNames?: Map<string, string>;
  threadKey?: ThreadKey;
  items: TimelineItem[];
  messages: Message[];
  loading: boolean;
  error: string | null;
  hasOlder: boolean;
  loadingOlder: boolean;
  onLoadOlder: () => void;
  /** After a search jump: newer messages exist that are not loaded yet. */
  hasNewer: boolean;
  loadingNewer: boolean;
  onLoadNewer: () => void;
  onShowLatest: () => void;
  highlightId: string | null;
  onReply: (m: Message) => void;
  onJump: (id: string) => void;
  /** A copy (a Slack conversation): no feedback or reply controls. */
  readOnly?: boolean;
  /** Several speak here (a group, a Slack conversation): bot names over their messages. Default: in groups. */
  showNames?: boolean;
  /** Fold what a bot did on the way to an answer under the answer's Visa info (a DM, a group). */
  foldSteps?: boolean;
  /** Runs still at work: their steps are folded too. Keep this set stable. */
  activeRunIds?: ReadonlySet<string>;
  /** A bot is working on an answer right now. */
  typing?: { bot: Speaker; onInfo?: () => void } | null;
};

const NEAR_BOTTOM_PX = 120;
const INITIAL_ROWS = 24;

/** Slice after grouping, never in the middle of a tool group. Open decisions,
 * logins and streaming replies must be reachable even in a busy conversation. */
function historyStart(rows: TimelineItem[], index: number): string | null {
  const first = rows[index];
  if (!first || index <= 0) return null;
  if (first.kind === "tool") {
    while (index > 0) {
      const prev = rows[index - 1];
      if (prev?.kind !== "tool" || prev.toolCall.runId !== first.toolCall.runId) break;
      index--;
    }
  }
  return index > 0 ? rows[index]!.id : null;
}

function initialStart(rows: TimelineItem[]): string | null {
  const start = rows.length - INITIAL_ROWS;
  for (let i = 0; i < start; i++) {
    const row = rows[i]!;
    if (row.kind === "login" || (row.kind === "approval" && row.approval.status === "pending")) return row.id;
    if (row.kind === "message") {
      const { status, reportDecision } = row.message;
      if (status === "streaming" || (reportDecision && !reportDecision.selected)) return row.id;
    }
  }
  return historyStart(rows, start);
}

/**
 * Scroll behaviour: stays pinned to the bottom while you are there (so a streaming reply
 * grows without the view jumping), keeps your place when older pages are prepended, and
 * loads older messages when you reach the top. After a search jump the newest messages may
 * not be loaded: then nothing is pinned, and reaching the bottom loads newer ones.
 */
export const Transcript = forwardRef<TranscriptHandle, Props>(function Transcript(
  {
    label,
    limitInitialHistory = false,
    speakerFor,
    empty,
    groupNames,
    threadKey,
    items: originalItems,
    messages,
    loading,
    error,
    hasOlder,
    loadingOlder,
    onLoadOlder,
    hasNewer,
    loadingNewer,
    onLoadNewer,
    onShowLatest,
    highlightId,
    onReply,
    onJump,
    readOnly = false,
    showNames = groupNames !== undefined,
    foldSteps = false,
    activeRunIds,
    typing = null,
  },
  ref,
) {
  const scroller = useRef<HTMLDivElement>(null);
  const topSentinel = useRef<HTMLDivElement>(null);
  const bottomSentinel = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const [away, setAway] = useState(false);
  // Pinning to the bottom only makes sense when the bottom is the end of the thread.
  const pinnable = useRef(!hasNewer);
  pinnable.current = !hasNewer;
  const prevFirst = useRef<string | null>(null);
  const prevFirstTop = useRef<number | null>(null);

  const byId = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);
  const { items: allItems, groups, anchors } = useMemo(() => groupRelayNotices(originalItems), [originalItems]);
  // An automatic run can become a direct conversation when its owner steers it.
  const steeredRuns = useMemo(() => new Set(messages.filter(m => m.senderType === "user" && m.steered && m.runId).map(m => m.runId)), [messages]);

  // This browser is set to keep the steps in the chat, as they were before (STEPS_IN_CHAT_KEY).
  const [stepsInChat, setStepsInChat] = useState(false);
  useEffect(() => {
    try {
      setStepsInChat(window.localStorage.getItem(STEPS_IN_CHAT_KEY) === "1");
    } catch {
      // No storage (private mode): the default.
    }
  }, []);

  // What a bot did on the way to an answer is not shown in the chat: it is kept per run, for the answer's
  // Visa info. Steps of a run that neither answered nor is at work (it failed before saying anything) stay,
  // and a card you decided stays until the answer is there, so the decision is seen to have taken.
  const { items: rows, stepsByRun } = useMemo(() => {
    const stepsByRun = new Map<string, StepItem[]>();
    if (!foldSteps || stepsInChat) return { items: allItems, stepsByRun };
    const answered = new Set<string>();
    for (const it of allItems) if (it.kind === "message" && it.run) answered.add(it.run.id);
    const shown: TimelineItem[] = [];
    for (const it of allItems) {
      if (isStep(it)) {
        const runId = stepRunId(it);
        if (answered.has(runId) || (it.kind !== "approval" && activeRunIds?.has(runId))) {
          const list = stepsByRun.get(runId);
          if (list) list.push(it);
          else stepsByRun.set(runId, [it]);
          continue;
        }
      }
      shown.push(it);
    }
    return { items: shown, stepsByRun };
  }, [allItems, foldSteps, stepsInChat, activeRunIds]);
  // Keep the boundary tied to an item, not an array index. Incoming replies
  // must never push a row off screen. The normal prepend anchor works for
  // both cached rows and network pages, including when a search jumps back.
  const [startId, setStartId] = useState(() => limitInitialHistory && !hasNewer ? initialStart(rows) : null);
  const start = startId && !hasNewer ? Math.max(0, rows.findIndex(row => row.id === startId)) : 0;
  const items = useMemo(() => start ? rows.slice(start) : rows, [rows, start]);
  const olderStart = historyStart(rows, start - MESSAGES_PAGE_SIZE);
  const showOlder = useCallback(() => {
    if (start) setStartId(olderStart);
    else onLoadOlder();
  }, [start, olderStart, onLoadOlder]);
  const canShowOlder = start > 0 || hasOlder;
  // The bot's own streaming message carries the typing bubble; before it has one, a row of its own does.
  // Not while a card of the run waits for a decision: then the bot is not writing, it waits for you.
  const typingRow =
    typing &&
    !hasNewer &&
    !items.some(
      (it) =>
        (it.kind === "message" && it.message.status === "streaming" && it.message.senderBotId === typing.bot.id) ||
        (it.kind === "approval" && it.approval.status === "pending" && activeRunIds?.has(it.approval.runId)),
    );
  const last = items.at(-1);
  const followsAck = last?.kind === "message" && last.message.kind === "ack" &&
    last.message.senderBotId === typing?.bot.id && !!last.message.runId && !!activeRunIds?.has(last.message.runId);

  const scrollToBottom = useCallback(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
    atBottom.current = true;
    setAway(false);
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      scrollToMessage: (id: string) => {
        const target = anchors.get(id) ?? id;
        const node = document.getElementById(`msg-${target}`);
        if (!node || !scroller.current?.contains(node)) {
          // A cached search hit or reply can be outside the mounted tail.
          // The caller retries after React has committed the extra rows.
          if (start) {
            const pos = rows.findIndex(row => row.kind === "message" && row.message.id === target);
            if (pos >= 0 && pos < start) setStartId(historyStart(rows, pos - INITIAL_ROWS));
          }
          return false;
        }
        atBottom.current = false;
        node.scrollIntoView({ block: "center" });
        return true;
      },
      scrollToBottom,
    }),
    [scrollToBottom, anchors, rows, start],
  );

  // Before paint: keep position when older items were prepended, else follow the bottom.
  // The previous first item is the anchor: the view moves by exactly as much as it moved, so
  // pages appended below in the same render (or a page replaced by a jump, where the anchor is
  // gone) never shift what is on screen.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const first = items[0]?.id ?? null;
    const anchor = prevFirst.current && first !== prevFirst.current ? itemNode(el, prevFirst.current) : null;
    if (anchor && prevFirstTop.current !== null && !atBottom.current) {
      el.scrollTop += anchor.offsetTop - prevFirstTop.current;
    } else if (atBottom.current && pinnable.current) {
      el.scrollTop = el.scrollHeight;
    }
    prevFirst.current = first;
    prevFirstTop.current = first ? (itemNode(el, first)?.offsetTop ?? null) : null;
  }, [items]);

  // Content can also grow without new items (images, markdown reflow, cards expanding).
  useEffect(() => {
    const el = scroller.current;
    const content = el?.firstElementChild;
    if (!el || !content) return;
    const ro = new ResizeObserver(() => {
      if (atBottom.current && pinnable.current) el.scrollTop = el.scrollHeight;
      if (prevFirst.current) prevFirstTop.current = itemNode(el, prevFirst.current)?.offsetTop ?? null;
    });
    ro.observe(content);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = scroller.current;
    const sentinel = topSentinel.current;
    if (!el || !sentinel || !canShowOlder || loadingOlder) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        if (start || (el.scrollHeight > el.clientHeight && (!limitInitialHistory || !atBottom.current))) showOlder();
      },
      { root: el, rootMargin: "300px 0px 0px 0px" },
    );
    io.observe(sentinel);
    return () => io.disconnect();
  }, [canShowOlder, loadingOlder, showOlder, start, limitInitialHistory]);

  useEffect(() => {
    const el = scroller.current;
    const sentinel = bottomSentinel.current;
    if (!el || !sentinel || !hasNewer) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && !loadingNewer) onLoadNewer();
      },
      { root: el, rootMargin: "0px 0px 300px 0px" },
    );
    io.observe(sentinel);
    return () => io.disconnect();
  }, [hasNewer, loadingNewer, onLoadNewer]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    // After a jump the newest messages may not be loaded: the end of what is loaded is not the
    // bottom of the thread, so appending the next page must not pull the view down.
    atBottom.current = pinnable.current && el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
    setAway(!atBottom.current);
  };

  return (
    <>
    <div
      ref={scroller}
      onScroll={onScroll}
      onClickCapture={(event) => {
        // Reading an expanded report should start where it opened. Otherwise the resize
        // observer pins the view to the report's last line, particularly on a phone.
        if (!(event.target as Element).closest("[data-work-toggle]")) return;
        atBottom.current = false;
        requestAnimationFrame(onScroll);
      }}
      className="scroll-thin relative min-h-0 flex-1 overflow-y-auto overscroll-y-contain [overflow-anchor:none]"
      style={{ marginBottom: "var(--stringer-notice-height, 0px)" }}
      data-testid="transcript"
      role="log"
      aria-label={label}
      aria-busy={loading}
    >
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 pt-6 pb-8 sm:px-6">
        <div ref={topSentinel} />
        {canShowOlder && (
          <div className="flex justify-center">
            <button
              type="button"
              onClick={showOlder}
              disabled={loadingOlder}
              className="flex items-center gap-2 rounded-md px-2 py-1 text-xs text-text-3 hover:text-text-2"
            >
              {loadingOlder && <Spinner className="size-3" />}
              {loadingOlder ? "Hämtar äldre meddelanden …" : "Visa äldre meddelanden"}
            </button>
          </div>
        )}
        {loading && (
          <div className="flex justify-center py-10 text-text-3">
            <Spinner className="size-5" label="Laddar samtalet" />
          </div>
        )}
        {error && (
          <p role="alert" className="py-6 text-center text-sm text-danger">
            {error}
          </p>
        )}
        {!loading && !error && items.length === 0 && empty}
        {items.map((item, i) => {
          const prev = items[i - 1];
          // Many tool rows in a row are gathered under one line (tool-group.tsx): drawn at the first, skipped at the rest.
          if (item.kind === "tool") {
            const sameRun = (other: TimelineItem | undefined) =>
              other?.kind === "tool" && other.toolCall.runId === item.toolCall.runId;
            let a = i;
            while (sameRun(items[a - 1])) a--;
            let b = i;
            while (sameRun(items[b + 1])) b++;
            if (b - a + 1 >= TOOL_GROUP_MIN) {
              if (i !== a) return null;
              const calls = items.slice(a, b + 1).flatMap((x) => (x.kind === "tool" ? [x.toolCall] : []));
              // A failed handoff can end with tools and no answer. Being the last
              // visible group is not evidence that the bot is still working.
              const status = item.run?.status ?? (activeRunIds?.has(item.toolCall.runId) ? "running" : undefined);
              const ended = status === "completed" || status === "failed" || status === "stopped";
              return (
                <div key={item.id} className="flex flex-col gap-3" data-item-id={item.id}>
                  <ToolGroup
                    toolCalls={calls}
                    status={ended || (b === items.length - 1 && !hasNewer) ? status : undefined}
                    run={item.run}
                    handoff={item.handoff}
                  />
                </div>
              );
            }
          }
          const newDay = !prev || !sameDay(prev.at, item.at);
          const relay = item.kind === "message" ? groups.get(item.message.id) : undefined;
          const continued =
            !newDay &&
            item.kind === "message" &&
            item.message.senderType === "bot" &&
            prev?.kind === "message" &&
            prev.message.senderType === "bot" &&
            (prev.message.kind === "chat" || (prev.message.kind === "ack" && prev.message.runId === item.message.runId)) &&
            prev.message.senderBotId === item.message.senderBotId;
          return (
            <div key={item.id} className="flex flex-col gap-3" data-item-id={item.id}>
              {newDay && (
                <div className="flex items-center gap-3 py-1 text-[12px] font-medium text-text-3" role="separator">
                  <span className="h-px flex-1 bg-line" />
                  {formatDay(item.at)}
                  <span className="h-px flex-1 bg-line" />
                </div>
              )}
              {relay && item.kind === "message" ? (
                <RelayCard group={relay} bot={speakerFor(item.message)} at={item.at}
                  highlighted={!!highlightId && relay.ids.includes(highlightId)} />
              ) : item.kind === "message" ? (
                <MessageItem
                  message={item.message}
                  bot={speakerFor(item.message)}
                  groupNames={groupNames}
                  threadKey={threadKey}
                  steered={item.steered || (!!item.run && steeredRuns.has(item.run.id))}
                  important={item.important}
                  run={item.run}
                  steps={item.run ? stepsByRun.get(item.run.id) : undefined}
                  onTypingInfo={item.message.status === "streaming" && item.message.senderBotId === typing?.bot.id ? typing?.onInfo : undefined}
                  replyTarget={item.message.replyToId ? byId.get(item.message.replyToId) : undefined}
                  highlighted={highlightId === item.message.id}
                  continued={continued}
                  showName={showNames}
                  onReply={onReply}
                  onJump={onJump}
                  readOnly={readOnly}
                />
              ) : item.kind === "tool" ? (
                <ToolRow toolCall={item.toolCall} />
              ) : item.kind === "exchange" ? (
                <ExchangeRow toolCall={item.toolCall} />
              ) : item.kind === "handoff" ? (
                <HandoffRow toolCall={item.toolCall} />
              ) : item.kind === "login" ? (
                <div className="sm:pl-10">
                  <ThreadLoginCard login={item.login} />
                </div>
              ) : (
                <div className="sm:pl-10">
                  <ApprovalCard approval={item.approval} toolCall={item.toolCall} />
                </div>
              )}
            </div>
          );
        })}
        {typing && typingRow && (
          <div data-item-id="typing">
            <TypingRow bot={typing.bot} continued={followsAck} onInfo={typing.onInfo} />
          </div>
        )}
        {hasNewer && (
          <div className="flex items-center justify-center gap-3 text-xs text-text-3">
            {loadingNewer && <Spinner className="size-3" label="Hämtar nyare meddelanden" />}
            <button
              type="button"
              onClick={onShowLatest}
              className="rounded-md px-2 py-1 hover:text-text-2"
              data-testid="show-latest"
            >
              Till senaste meddelandet
            </button>
          </div>
        )}
        <div ref={bottomSentinel} />
      </div>
    </div>
    {away && !hasNewer && (
      <div className="relative flex h-0 shrink-0 justify-center">
        <button type="button" aria-label="Till senaste meddelandet" title="Till senaste meddelandet"
          onClick={scrollToBottom} data-testid="jump-to-bottom"
          className="absolute bottom-3 z-10 grid size-10 place-items-center rounded-full border border-line-strong bg-surface shadow-pop hover:bg-surface-2">
          <ArrowDown className="size-5" aria-hidden />
        </button>
      </div>
    )}
    </>
  );
});
