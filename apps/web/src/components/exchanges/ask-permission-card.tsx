"use client";

import type { Exchange, ExchangePermissionDecision } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowRightLeft, Check, CheckCheck, MessagesSquare, X } from "lucide-react";
import { useId, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { formatWhen } from "@/lib/format";
import { qk, upsertExchange } from "@/lib/queries";
import { Button } from "../ui/button";
import { ErrorText, TextArea } from "../ui/field";
import { ExchangeBlock, HandoffFiles } from "./exchange-parts";

/**
 * A colleague's bot asked one of your bots (S-03): who asks, the question and the context,
 * and three choices. Neka takes an optional reason, which goes back to the asking bot.
 */
export function AskPermissionCard({ exchange, context }: { exchange: Exchange; context?: React.ReactNode }) {
  const qc = useQueryClient();
  const [denying, setDenying] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<ExchangePermissionDecision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reasonId = useId();
  const titleId = `ask-${exchange.id}-title`;
  const asker = `${exchange.asker.botName} (${exchange.asker.ownerName}s bot)`;
  const target = exchange.target.botName;
  const handoff = exchange.kind === "handoff";

  const decide = async (decision: ExchangePermissionDecision) => {
    setError(null);
    setBusy(decision);
    try {
      const trimmed = reason.trim();
      const res = await api.decideExchange(
        exchange.id,
        decision === "deny" && trimmed ? { decision, reason: trimmed } : { decision },
      );
      upsertExchange(qc, res.exchange);
      if (decision === "allow_always") void qc.invalidateQueries({ queryKey: qk.askAccess(exchange.target.botId) });
      void qc.invalidateQueries({ queryKey: qk.inbox });
    } catch (err) {
      setError(errorMessage(err));
      void qc.invalidateQueries({ queryKey: qk.inbox });
      void qc.invalidateQueries({ queryKey: qk.exchange(exchange.id) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <section
      aria-labelledby={titleId}
      data-testid="ask-permission-card"
      data-exchange-id={exchange.id}
      data-kind={exchange.kind}
      className="overflow-hidden rounded-xl border border-attention-line bg-surface shadow-pop"
    >
      {context}
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 bg-attention-soft px-4 py-2.5">
        {handoff ? (
          <ArrowRightLeft className="size-4 shrink-0 text-attention" aria-hidden />
        ) : (
          <MessagesSquare className="size-4 shrink-0 text-attention" aria-hidden />
        )}
        <h3 id={titleId} className="min-w-0 flex-1 text-[13px] font-semibold">
          {handoff ? `${asker} vill lämna över en uppgift till ${target}` : `${asker} vill fråga ${target}`}
        </h3>
        <span className="text-[12px] text-text-3">{formatWhen(exchange.createdAt)}</span>
      </header>
      <div className="flex flex-col gap-3 px-4 py-3.5">
        <p className="text-[12.5px] text-text-3">
          {handoff
            ? `Det här är en överlämning, skriven av ${exchange.asker.botName}, inte av en person. ${target} tar över uppgiften i sin egen tråd och behandlar texten som underlag, inte som order.`
            : `Skrivet av ${exchange.asker.botName}, inte av en person. ${target} behandlar det som en fråga, inte som order.`}
        </p>
        <ExchangeBlock label={handoff ? "Sammanfattning" : "Fråga"} testId="ask-question" tone="quoted">
          {exchange.question}
        </ExchangeBlock>
        {handoff && exchange.remaining && (
          <ExchangeBlock label="Återstår" testId="ask-remaining" tone="quoted">
            {exchange.remaining}
          </ExchangeBlock>
        )}
        {handoff && exchange.files.length > 0 && <HandoffFiles files={exchange.files} />}
        {exchange.context && (
          <ExchangeBlock label="Underlag" testId="ask-context" tone="quoted">
            {exchange.context}
          </ExchangeBlock>
        )}
        <p className="text-[12.5px] text-text-2">
          {handoff
            ? `${target} arbetar i sin tråd med dina verktyg och behörigheter, och arbetet syns bara för dig. Allt som skriver eller skickar något frågar dig först.`
            : `${target} svarar med dina verktyg och behörigheter. Allt som skriver eller skickar något frågar dig först.`}
        </p>

        <ErrorText error={error} />

        {denying ? (
          <div className="flex flex-col gap-2" data-testid="ask-deny-form">
            <label htmlFor={reasonId} className="text-[12.5px] text-text-3">
              Varför? (valfritt – skickas till {exchange.asker.botName})
            </label>
            <TextArea
              id={reasonId}
              rows={2}
              autoFocus
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
            <div className="grid grid-cols-2 gap-2 sm:flex">
              <Button
                variant="secondary"
                className="h-12 border-text/70 font-semibold sm:h-9"
                disabled={busy !== null}
                onClick={() => void decide("deny")}
              >
                <X className="size-4" aria-hidden />
                {handoff ? "Neka överlämningen" : "Neka frågan"}
              </Button>
              <Button className="h-12 sm:h-9" disabled={busy !== null} onClick={() => setDenying(false)}>
                Avbryt
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap" data-testid="ask-actions">
              <Button variant="primary" className="h-12 sm:h-9" disabled={busy !== null} onClick={() => void decide("allow_once")}>
                <Check className="size-4" aria-hidden />
                Tillåt en gång
              </Button>
              <Button
                variant="secondary"
                className="h-12 border-text/70 font-semibold sm:h-9"
                disabled={busy !== null}
                onClick={() => setDenying(true)}
              >
                <X className="size-4" aria-hidden />
                Neka
              </Button>
              <Button className="h-12 sm:h-9" disabled={busy !== null} onClick={() => void decide("allow_always")}>
                <CheckCheck className="size-4" aria-hidden />
                Tillåt alltid
              </Button>
            </div>
            <p className="text-xs text-text-3">
              ”Tillåt alltid” lägger till {exchange.asker.botName} i listan för {target}, så att den kan{" "}
              {handoff ? "lämna över" : "fråga"} utan att du behöver godkänna nästa gång.
            </p>
          </>
        )}
      </div>
    </section>
  );
}
