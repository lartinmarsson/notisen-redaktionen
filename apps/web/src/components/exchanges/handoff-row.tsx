"use client";

import type { Exchange, ToolCall } from "@redaktionen/shared";
import { ArrowRightLeft, ArrowUpRight, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { formatUsd } from "@/lib/format";
import { askReason, partyName } from "@/lib/labels";
import { useBots, useExchange, useMeId } from "@/lib/queries";
import { ExchangeBlock, exchangeReason, ExchangeStatusText, HandoffFiles } from "./exchange-parts";

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v : null;
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

/**
 * A hand_off call in the sender's thread: "Ekonomi lämnade över till Sälj" with the hand-over's
 * status (väntar på tillstånd, levererad, kvitterad, avböjd, klar), live through
 * exchange.updated. Expanded: the summary, what remains and the files. For your own recipient
 * a link to its thread; for a colleague's bot only status and reason (U-04).
 */
export function HandoffRow({ toolCall }: { toolCall: ToolCall }) {
  const [open, setOpen] = useState(false);
  const meId = useMeId();
  const bots = useBots();
  const query = useExchange(toolCall.exchangeId);
  const ex: Exchange | undefined = query.data?.exchange;

  const senderName = ex?.asker.botName ?? bots.data?.find((b) => b.id === toolCall.botId)?.name ?? "Boten";
  const recipient = str(toolCall.arguments.recipient) ?? "en bot";
  const targetName = ex ? partyName(ex.target, meId) : recipient;
  const summary = ex?.question ?? str(toolCall.arguments.summary) ?? "";
  const remaining = ex ? ex.remaining : str(toolCall.arguments.remaining);
  const files = ex ? ex.files : strings(toolCall.arguments.files);
  const pending = ex ? ex.status === "awaiting_permission" : toolCall.outcome === "running";
  const reason = ex
    ? exchangeReason(ex, meId)
    : toolCall.outcome === "ok" || toolCall.outcome === "running"
      ? null
      : (askReason(toolCall.errorCode, recipient, "Ägaren") ?? toolCall.error);
  const ownRecipient = ex !== undefined && meId !== undefined && ex.target.ownerId === meId;
  const contentId = `handoff-${toolCall.id}`;

  return (
    <div
      className="pl-10"
      data-testid="handoff-row"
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
          <ArrowRightLeft className="size-3.5 shrink-0 text-text-3" aria-hidden />
          <span className="min-w-0 font-medium" data-testid="handoff-title">
            {senderName} {pending ? "vill lämna över till" : "lämnade över till"} {targetName}
          </span>
          {ex ? (
            <ExchangeStatusText status={ex.status} kind="handoff" outcome={ex.statusMessage} publishedEdit={ex.publishedEdit} delivery={ex.handoffDelivery} className="text-[13px]" />
          ) : (
            reason && <span className="text-[13px] text-danger">Nekades</span>
          )}
        </button>
        {!open && summary && (
          <p className="truncate px-2.5 pb-1.5 pl-[2.6rem] text-[13px] text-text-3" title={summary}>
            {summary}
          </p>
        )}
        {!open && reason && (
          <p className="px-2.5 pb-2 pl-[2.6rem] text-[13px] text-danger [overflow-wrap:anywhere]" data-testid="handoff-reason">
            {reason}
          </p>
        )}
        {open && (
          <div id={contentId} className="flex flex-col gap-3 border-t border-line px-3 py-3 sm:pl-[2.6rem]">
            <ExchangeBlock label="Sammanfattning" testId="handoff-summary" tone="quoted">
              {summary}
            </ExchangeBlock>
            {remaining && (
              <ExchangeBlock label="Återstår" testId="handoff-remaining" tone="quoted">
                {remaining}
              </ExchangeBlock>
            )}
            {files.length > 0 && <HandoffFiles files={files} />}
            {reason && (
              <p className="text-[13.5px] text-danger [overflow-wrap:anywhere]" data-testid="handoff-reason">
                {reason}
              </p>
            )}
            {ex && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-3">
                {ex.crossOwner && (
                  <span data-testid="handoff-colleague">
                    {ex.target.ownerName} äger {ex.target.botName}. Arbetet syns bara för {ex.target.ownerName}.
                  </span>
                )}
                {ex.costUsd > 0 && <span className="tabular">Kostnad {formatUsd(ex.costUsd)}</span>}
                {ownRecipient && (
                  <Link
                    href={`/bot/${ex.target.botId}`}
                    className="inline-flex items-center gap-0.5 font-medium text-accent-text hover:underline"
                    data-testid="handoff-open"
                  >
                    Till {ex.target.botName}s tråd
                    <ArrowUpRight className="size-3" aria-hidden />
                  </Link>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
