"use client";

import type { Speaker } from "./message-item";
import { ApprovalCard } from "./approval-card";
import { ToolRow } from "./tool-row";
import type { TimelineItem } from "./use-timeline";
import { BotAvatar } from "../ui/avatar";
import { RowMenu } from "../ui/row-menu";
import { ExchangeRow } from "../exchanges/exchange-row";
import { HandoffRow } from "../exchanges/handoff-row";

/** What a bot did on the way to an answer: tool rows, questions to other bots, hand-overs and decided cards. */
export type StepItem = Extract<TimelineItem, { kind: "tool" | "exchange" | "handoff" | "approval" }>;

/**
 * localStorage, "1": this browser keeps the steps in the chat, as they were shown before, instead of folding them
 * under the answer's Visa info. No setting in the app; the e2e suite uses it for the specs that are about the rows.
 */
export const STEPS_IN_CHAT_KEY = "stringer.steg-i-chatten";

/** The run a step belongs to. */
export function stepRunId(item: StepItem): string {
  return item.kind === "approval" ? item.approval.runId : item.toolCall.runId;
}

/**
 * A step is folded away from the chat (and shown under the answer's Visa info) when it needs nothing from the
 * reader: every tool row, question and hand-over, and a card once it is decided. A card that waits stays in the chat.
 */
export function isStep(item: TimelineItem): item is StepItem {
  if (item.kind === "tool" || item.kind === "exchange" || item.kind === "handoff") return true;
  if (item.kind !== "approval" || item.approval.status === "pending") return false;
  // Closed by a new message, without a decision: it still offers "Ta upp igen", so it stays where you can reach it.
  return !(item.approval.status === "cancelled" && item.approval.closedByMessage);
}

/** The steps as they used to be shown in the chat, in order (Visa info). */
export function RunSteps({ items }: { items: StepItem[] }) {
  return (
    // The rows are indented to stand under the bot's text in the chat; here they start at the edge.
    <div className="flex flex-col gap-2 [&>.pl-10]:pl-0" data-testid="run-steps">
      {items.map((item) =>
        item.kind === "tool" ? (
          <ToolRow key={item.id} toolCall={item.toolCall} />
        ) : item.kind === "exchange" ? (
          <ExchangeRow key={item.id} toolCall={item.toolCall} />
        ) : item.kind === "handoff" ? (
          <HandoffRow key={item.id} toolCall={item.toolCall} />
        ) : (
          <ApprovalCard key={item.id} approval={item.approval} toolCall={item.toolCall} />
        ),
      )}
    </div>
  );
}

/**
 * The bot is working on an answer: its figure and a bubble with three moving dots, like someone typing. What it
 * does right now stands beside the dots. The answer replaces the bubble in one piece when it is done.
 */
export function TypingBubble({ label }: { label?: string | null }) {
  return (
    <div
      className="flex items-center gap-2.5 rounded-2xl rounded-tl-md border border-line bg-surface px-4 py-3"
      data-testid="typing-bubble"
      role="status"
      aria-label={label || "Skriver …"}
    >
      <span className="typing-dots" aria-hidden>
        <span />
        <span />
        <span />
      </span>
      {label && (
        <span className="min-w-0 text-[14px] leading-snug text-text-2 [overflow-wrap:anywhere]" data-testid="typing-label">
          {label}
        </span>
      )}
    </div>
  );
}

/** The same menu as a finished answer, while the bot is still at work. */
export function LiveInfoMenu({ onInfo }: { onInfo: () => void }) {
  return <RowMenu label="Fler val för uppdraget" items={[{ key: "info", label: "Visa info", onSelect: onInfo }]} />;
}

export function TypingRow({ bot, label, onInfo }: { bot: Speaker; label?: string | null; onInfo?: () => void }) {
  return (
    <div className="group mt-1 flex gap-3" data-testid="typing-row" data-bot-id={bot.id}>
      <div className="w-7 shrink-0 pt-0.5">
        <BotAvatar avatar={bot.avatar} size={28} working />
      </div>
      <div className="flex min-w-0 flex-1 items-center gap-1">
        <TypingBubble label={label} />
        {onInfo && <LiveInfoMenu onInfo={onInfo} />}
      </div>
    </div>
  );
}
