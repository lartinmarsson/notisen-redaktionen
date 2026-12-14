"use client";

import type { Approval, ApprovalChoice, JsonObject, SubstituteFor } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { MessagesSquare } from "lucide-react";
import { useState } from "react";
import { api, ApiError, errorMessage } from "@/lib/api";
import { formatWhen, genitive } from "@/lib/format";
import { qk, refresh, upsertApproval, useBots } from "@/lib/queries";
import { Button } from "../ui/button";
import { ErrorText } from "../ui/field";
import { ArgumentsView } from "./arguments-view";

/** The arguments an answer's call runs with (ask_owner's own arguments: alternativ[i].argument). */
function argumentOf(approval: Approval, index: number): JsonObject {
  const alts = approval.arguments.alternativ;
  const arg = Array.isArray(alts) ? (alts[index] as JsonObject | undefined)?.argument : undefined;
  return arg && typeof arg === "object" && !Array.isArray(arg) ? (arg as JsonObject) : {};
}

/** What happened to the question, in one short line. */
function answerText(approval: Approval, choice: ApprovalChoice): string {
  const alt = choice.chosen === null ? undefined : choice.alternatives[choice.chosen];
  const who = approval.decidedAsSubstitute && approval.decidedByName ? `${approval.decidedByName} (ersättare)` : "Du";
  if (approval.status === "allowed_once" && alt) return `${who} valde: ${alt.text}`;
  if (approval.status === "cancelled" && approval.closedByMessage) return "Du svarade med ett meddelande.";
  if (approval.status === "denied") return `${who} valde inget av svaren.`;
  if (approval.status === "expired") return "Ingen svarade i tid.";
  return "Uppdraget avslutades innan svar.";
}

/**
 * ask_owner: a short question, its background and one button per answer. An answer that does something says
 * what under the buttons; the hub runs exactly that when it is chosen. No "Tillåt alltid", nothing to edit.
 */
export function ChoiceCard({
  approval,
  choice,
  context,
  substituteFor = null,
}: {
  approval: Approval;
  choice: ApprovalChoice;
  context?: React.ReactNode;
  substituteFor?: SubstituteFor | null;
}) {
  const qc = useQueryClient();
  const bots = useBots();
  const botName = substituteFor?.botName ?? bots.data?.find((b) => b.id === approval.botId)?.name ?? "Boten";
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pending = approval.status === "pending";
  const titleId = `approval-${approval.id}-title`;

  const answer = async (index: number) => {
    setError(null);
    setBusy(index);
    try {
      const res = await api.decide(approval.id, { decision: "allow_once", choice: index });
      upsertApproval(qc, res.approval);
    } catch (err) {
      setError(errorMessage(err));
      if (!(err instanceof ApiError && err.status === 400)) {
        void refresh(qc, {
          queryKey: approval.exchangeId ? qk.exchange(approval.exchangeId) : approval.groupId ? qk.groupMessages(approval.groupId) : qk.messages(approval.botId),
        });
        void refresh(qc, { queryKey: qk.inbox });
      }
    } finally {
      setBusy(null);
    }
  };

  const hasActions = choice.alternatives.some((a) => a.action);

  return (
    <section
      aria-labelledby={titleId}
      data-testid="approval-card"
      data-choice="true"
      data-status={approval.status}
      data-approval-id={approval.id}
      className={`overflow-hidden rounded-xl border bg-surface ${pending ? "border-attention-line shadow-pop" : "border-line"}`}
    >
      {context}
      <header className={`flex items-center gap-2 px-4 py-2.5 ${pending ? "bg-attention-soft" : "bg-surface-2"}`}>
        <MessagesSquare className={`size-4 shrink-0 ${pending ? "text-attention" : "text-text-3"}`} aria-hidden />
        <h3 id={titleId} className="min-w-0 flex-1 text-[13.5px] font-semibold">
          {substituteFor ? `${botName} frågar ${substituteFor.ownerName}` : `${botName} frågar dig`}
        </h3>
      </header>
      <div className="flex flex-col gap-3 px-4 py-3.5">
        <p className="text-[15px] leading-snug font-semibold [overflow-wrap:anywhere]" data-testid="choice-question">
          {choice.question}
        </p>
        {choice.background && (
          <p className="text-[13.5px] whitespace-pre-wrap text-text-2 [overflow-wrap:anywhere]" data-testid="choice-background">
            {choice.background}
          </p>
        )}
        {pending ? (
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap" data-testid="choice-actions">
            {choice.alternatives.map((alt, i) => (
              <Button key={i} className="h-12 sm:h-9" disabled={busy !== null} onClick={() => void answer(i)}>
                {alt.text}
              </Button>
            ))}
          </div>
        ) : (
          <p className="text-[13px] text-text-2" data-testid="choice-answer">
            {answerText(approval, choice)}
            {approval.decidedAt ? ` · ${formatWhen(approval.decidedAt)}` : ""}
          </p>
        )}
        {pending && hasActions && (
          <ul className="flex flex-col gap-1.5 text-[12.5px] text-text-3" data-testid="choice-effects">
            {choice.alternatives.map((a, i) =>
              a.action ? (
                <li key={i} className="[overflow-wrap:anywhere]">
                  <span className="font-medium text-text-2">{a.text}:</span> <span className="whitespace-pre-wrap">{a.action}</span>
                  {/* Exactly what runs: the call's arguments as the bot gave them. */}
                  <details className="mt-1">
                    <summary className="cursor-pointer select-none">Visa uppgifterna</summary>
                    <div className="mt-1.5">
                      <ArgumentsView args={argumentOf(approval, i)} />
                    </div>
                  </details>
                </li>
              ) : null,
            )}
          </ul>
        )}
        <ErrorText error={error} />
        {pending && (
          <p className="text-xs text-text-3">
            {substituteFor
              ? `Du svarar som ersättare för ${substituteFor.ownerName}. Ett svar som gör något görs med ${genitive(substituteFor.ownerName)} verktyg.`
              : "Du kan också svara med ett vanligt meddelande."}
          </p>
        )}
      </div>
    </section>
  );
}
