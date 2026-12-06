"use client";

import type { Exchange, ExchangeStatus } from "@redaktionen/shared";
import { Ban, Check, CircleAlert, Clock, Square } from "lucide-react";
import { askReason, EXCHANGE_STATUS_LABELS, exchangeTone, partyName } from "@/lib/labels";
import { Spinner } from "../ui/spinner";
import { Markdown } from "../chat/markdown";

const TONE_CLASSES = {
  work: "text-text-2",
  attention: "text-attention font-medium",
  ok: "text-ok",
  danger: "text-danger",
  muted: "text-text-3",
} as const;

/** The exchange's status with an icon, e.g. "✓ Svarade" or "Väntar på tillstånd". */
export function ExchangeStatusText({ status, className = "" }: { status: ExchangeStatus; className?: string }) {
  const tone = exchangeTone(status);
  const icon =
    status === "running" ? (
      <Spinner className="size-3.5 text-accent" />
    ) : status === "awaiting_permission" ? (
      <Clock className="size-3.5" aria-hidden />
    ) : status === "answered" ? (
      <Check className="size-3.5" aria-hidden />
    ) : status === "stopped" || status === "cancelled" ? (
      <Square className="size-3" aria-hidden />
    ) : status === "failed" || status === "expired" ? (
      <CircleAlert className="size-3.5" aria-hidden />
    ) : (
      <Ban className="size-3.5" aria-hidden />
    );
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap ${TONE_CLASSES[tone]} ${className}`} data-testid="exchange-status" data-status={status}>
      {icon}
      {EXCHANGE_STATUS_LABELS[status]}
    </span>
  );
}

/** Why the exchange ended without an answer, in plain Swedish; null while open or when answered. */
export function exchangeReason(ex: Exchange, meId: string | undefined): string | null {
  if (ex.status === "answered" || ex.status === "running" || ex.status === "awaiting_permission") return null;
  if (ex.status === "cancelled") return "Frågan avbröts eftersom uppdraget som ställde den stoppades.";
  if (ex.status === "stopped") return `${ex.target.botName}s uppdrag stoppades innan det hann svara.`;
  const target = partyName(ex.target, meId);
  return askReason(ex.errorCode, target, ex.target.ownerName, ex.declineReason) ?? ex.statusMessage;
}

/** A labelled block of text (question, context, answer). */
export function ExchangeBlock({
  label,
  children,
  testId,
  tone = "plain",
}: {
  label: string;
  children: React.ReactNode;
  testId?: string;
  tone?: "plain" | "quoted";
}) {
  return (
    <div>
      <p className="mb-0.5 text-[11.5px] font-semibold tracking-wide text-text-3 uppercase">{label}</p>
      <div
        data-testid={testId}
        className={`text-[13.5px] leading-relaxed [overflow-wrap:anywhere] ${
          tone === "quoted" ? "border-l-2 border-line-strong pl-2.5 whitespace-pre-wrap text-text-2" : ""
        }`}
      >
        {children}
      </div>
    </div>
  );
}

/** The answer, rendered like a bot message. */
export function ExchangeAnswer({ text }: { text: string }) {
  return (
    <ExchangeBlock label="Svar" testId="exchange-answer">
      <Markdown text={text} />
    </ExchangeBlock>
  );
}
