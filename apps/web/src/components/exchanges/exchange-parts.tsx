"use client";

import type { Exchange, ExchangeKind, ExchangeStatus, HandoffDelivery } from "@redaktionen/shared";
import { Ban, Check, CircleAlert, Clock, FileText, Square } from "lucide-react";
import { askReason, exchangeStatusLabel, exchangeTone, partyName } from "@/lib/labels";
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
export function ExchangeStatusText({
  status,
  kind = "ask",
  delivery = null,
  publishedEdit,
  outcome,
  className = "",
}: {
  status: ExchangeStatus;
  kind?: ExchangeKind;
  /** Hand-overs: delivered and waiting in the recipient's queue, or its run has started. */
  delivery?: HandoffDelivery | null;
  publishedEdit?: Exchange["publishedEdit"];
  outcome?: string | null;
  className?: string;
}) {
  const partial = status === "failed" && kind === "handoff" && publishedEdit;
  const label = kind === "handoff" && status === "completed" ? outcome : null;
  const skipped = label?.startsWith("Ej publicerad");
  const tone = partial || skipped ? "attention" : exchangeTone(status);
  const icon =
    status === "running" && kind === "handoff" && delivery === "started" ? (
      <Spinner className="size-3.5 text-accent" />
    ) : status === "running" && kind === "handoff" ? (
      <Clock className="size-3.5" aria-hidden />
    ) : status === "running" ? (
      <Spinner className="size-3.5 text-accent" />
    ) : status === "awaiting_permission" ? (
      <Clock className="size-3.5" aria-hidden />
    ) : skipped ? (
      <CircleAlert className="size-3.5 shrink-0" aria-hidden />
    ) : status === "answered" || status === "accepted" || status === "completed" ? (
      <Check className="size-3.5" aria-hidden />
    ) : status === "stopped" || status === "cancelled" ? (
      <Square className="size-3" aria-hidden />
    ) : status === "failed" || status === "expired" ? (
      <CircleAlert className="size-3.5" aria-hidden />
    ) : (
      <Ban className="size-3.5" aria-hidden />
    );
  return (
    <span className={`inline-flex items-center gap-1 ${partial || label ? "whitespace-normal" : "whitespace-nowrap"} ${TONE_CLASSES[tone]} ${className}`} data-testid="exchange-status" data-status={status} data-delivery={delivery ?? undefined}>
      {icon}
      {label || (partial === "blocked" ? "Publicerad · ändring stoppad" : partial === "unconfirmed" ? "Publicerad · ändring obekräftad" : exchangeStatusLabel(kind, status, delivery))}
    </span>
  );
}

/** Why the exchange ended without an answer, in plain Swedish; null while open or when answered. */
export function exchangeReason(ex: Exchange, meId: string | undefined): string | null {
  if (["answered", "running", "awaiting_permission", "accepted", "completed"].includes(ex.status)) return null;
  const handoff = ex.kind === "handoff";
  if (ex.status === "cancelled" && ex.errorCode === "ask_bot_owner_inactive")
    return askReason(ex.errorCode, partyName(ex.target, meId), ex.target.ownerName) ?? ex.statusMessage;
  // M8 step A: a bot in it moved to a new owner. The hub names the bot that moved (asker or target).
  if (ex.errorCode === "ask_bot_transferred")
    return ex.statusMessage ?? "En av botarna fick en ny ägare, så frågan eller överlämningen avslutades.";
  if (ex.status === "cancelled") return "Frågan avbröts eftersom uppdraget som ställde den stoppades.";
  if (ex.status === "stopped")
    return handoff ? `${ex.target.botName}s uppdrag stoppades.` : `${ex.target.botName}s uppdrag stoppades innan det hann svara.`;
  if (handoff && ex.status === "expired") return "Ingen gav tillstånd i tid, så överlämningen gick ut.";
  if (handoff && ex.status === "failed" && ex.publishedEdit)
    return ex.publishedEdit === "blocked" ? "Artikeln publicerades. Stringer stoppade en senare ändring." : "Artikeln publicerades. En senare ändring kunde inte bekräftas.";
  if (handoff && ex.status === "failed") return `${ex.target.botName}s uppdrag misslyckades.`;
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
      <p className="mb-0.5 text-[12px] font-semibold tracking-wide text-text-3 uppercase">{label}</p>
      <div
        data-testid={testId}
        className={`text-[14px] leading-relaxed [overflow-wrap:anywhere] ${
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

/** The files handed over, as paths in the recipient's workspace. */
export function HandoffFiles({ files }: { files: string[] }) {
  return (
    <div>
      <p className="mb-1 text-[12px] font-semibold tracking-wide text-text-3 uppercase">Filer</p>
      <ul className="flex flex-col gap-0.5 text-[13.5px]" data-testid="handoff-files">
        {files.map((f) => (
          <li key={f} className="flex min-w-0 items-center gap-1.5">
            <FileText className="size-3.5 shrink-0 text-text-3" aria-hidden />
            <code className="truncate font-mono text-[13px]" title={f}>
              {f}
            </code>
          </li>
        ))}
      </ul>
    </div>
  );
}
