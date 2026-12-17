"use client";

import type { Exchange, ToolCall } from "@redaktionen/shared";
import { ArrowUpRight, ChevronRight, MessagesSquare } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { formatDuration, formatUsd } from "@/lib/format";
import { askReason, partyName } from "@/lib/labels";
import { useBots, useExchange, useMeId } from "@/lib/queries";
import { ExchangeAnswer, ExchangeBlock, exchangeReason, ExchangeStatusText } from "./exchange-parts";

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v : null;
}

/**
 * An ask_bot call in the asker's thread: "Ekonomi frågade Sälj" with the exchange's status,
 * expanding to the question, the context and the answer. Live through exchange.updated.
 * A call refused before an exchange existed (unknown bot …) has no exchange: the call's own
 * arguments and error code are shown.
 */
export function ExchangeRow({ toolCall }: { toolCall: ToolCall }) {
  const [open, setOpen] = useState(false);
  const meId = useMeId();
  const bots = useBots();
  const query = useExchange(toolCall.exchangeId);
  const ex: Exchange | undefined = query.data?.exchange;

  const askerName = ex?.asker.botName ?? bots.data?.find((b) => b.id === toolCall.botId)?.name ?? "Boten";
  const recipient = str(toolCall.arguments.recipient) ?? "en bot";
  const targetName = ex ? partyName(ex.target, meId) : recipient;
  const question = ex?.question ?? str(toolCall.arguments.question) ?? "";
  const context = ex ? ex.context : str(toolCall.arguments.context);
  const openNow = ex ? ex.status === "running" || ex.status === "awaiting_permission" : toolCall.outcome === "running";
  const reason = ex
    ? exchangeReason(ex, meId)
    : toolCall.outcome === "ok" || toolCall.outcome === "running"
      ? null
      : (askReason(toolCall.errorCode, recipient, "Ägaren") ?? toolCall.error);
  const contentId = `exchange-${toolCall.id}`;

  return (
    <div
      className="pl-10"
      data-testid="exchange-row"
      data-exchange-id={toolCall.exchangeId ?? undefined}
      data-status={ex?.status ?? (toolCall.outcome === "refused" || toolCall.outcome === "error" ? "refused" : undefined)}
    >
      <div className="rounded-xl border border-line bg-surface shadow-card">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={contentId}
          onClick={() => setOpen(!open)}
          className="flex w-full flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg px-2.5 py-2 text-left text-[13.5px] hover:bg-surface-2"
        >
          <ChevronRight className={`size-3 shrink-0 text-text-3 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
          <MessagesSquare className="size-3.5 shrink-0 text-text-3" aria-hidden />
          <span className="min-w-0 font-medium" data-testid="exchange-title">
            {askerName} {openNow ? "frågar" : "frågade"} {targetName}
          </span>
          {ex ? (
            <ExchangeStatusText status={ex.status} kind={ex.kind} outcome={ex.statusMessage} publishedEdit={ex.publishedEdit} delivery={ex.handoffDelivery} className="text-[13px]" />
          ) : (
            reason && <span className="text-[13px] text-danger">Nekades</span>
          )}
          {toolCall.durationMs !== null && (
            <span className="tabular ml-auto text-[12.5px] text-text-3">{formatDuration(toolCall.durationMs)}</span>
          )}
        </button>
        {!open && question && (
          <p className="truncate px-2.5 pb-1.5 pl-[2.6rem] text-[13px] text-text-3" title={question}>
            {question}
          </p>
        )}
        {!open && reason && (
          <p className="px-2.5 pb-2 pl-[2.6rem] text-[13px] text-danger [overflow-wrap:anywhere]" data-testid="exchange-reason">
            {reason}
          </p>
        )}
        {open && (
          <div id={contentId} className="flex flex-col gap-3 border-t border-line px-3 py-3 sm:pl-[2.6rem]">
            <ExchangeBlock label="Fråga" testId="exchange-question" tone="quoted">
              {question}
            </ExchangeBlock>
            {context && (
              <ExchangeBlock label="Underlag" testId="exchange-context" tone="quoted">
                {context}
              </ExchangeBlock>
            )}
            {ex?.status === "answered" && ex.answer !== null && <ExchangeAnswer text={ex.answer} />}
            {reason && (
              <p className="text-[13.5px] text-danger [overflow-wrap:anywhere]" data-testid="exchange-reason">
                {reason}
              </p>
            )}
            {ex && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-3">
                {ex.crossOwner && <span>{ex.target.ownerName} äger boten som fick frågan.</span>}
                {ex.costUsd > 0 && <span className="tabular">Kostnad {formatUsd(ex.costUsd)}</span>}
                <Link
                  href={`/fraga/${ex.id}`}
                  className="inline-flex items-center gap-0.5 font-medium text-accent-text hover:underline"
                  data-testid="exchange-open"
                >
                  Öppna frågan
                  <ArrowUpRight className="size-3" aria-hidden />
                </Link>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
