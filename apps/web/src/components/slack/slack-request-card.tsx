"use client";

import type { SlackRequest } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Hash, X } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { formatWhen } from "@/lib/format";
import { qk, refresh } from "@/lib/queries";
import { upsertSlackRequest } from "@/lib/slack-queries";
import { slackRequestStatusLabel } from "@/lib/labels";
import { Button } from "../ui/button";
import { ErrorText } from "../ui/field";
import { ExchangeBlock } from "../exchanges/exchange-parts";
import { slackConversationHref } from "./slack-parts";

/**
 * Väntar på dig: a colleague (or a colleague's bot) asked your bot in Slack, and the bot asks you
 * first (X-05). Låt boten svara starts the answer in Slack; Neka sends a short no.
 */
export function SlackRequestCard({ request }: { request: SlackRequest }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<"allow" | "deny" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const asker = request.askerKind === "bot" && request.askerOwnerName ? `${request.askerName} (${request.askerOwnerName}s bot)` : request.askerName;
  const titleId = `slack-request-${request.id}-title`;
  const decide = async (decision: "allow" | "deny") => {
    setBusy(decision);
    setError(null);
    try {
      upsertSlackRequest(qc, (await api.decideSlackRequest(request.id, decision)).request);
    } catch (err) {
      setError(errorMessage(err));
      void refresh(qc, { queryKey: qk.inbox });
    } finally {
      setBusy(null);
    }
  };
  const where = request.channelName ? (request.channelName.startsWith("#") ? request.channelName : `#${request.channelName}`) : "direktmeddelande";
  return (
    <section
      aria-labelledby={titleId}
      className="overflow-hidden rounded-xl border border-attention-line bg-surface shadow-pop"
      data-testid="slack-request-card"
      data-request-id={request.id}
    >
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 bg-attention-soft px-4 py-2.5">
        <Hash className="size-4 shrink-0 text-attention" aria-hidden />
        <h3 id={titleId} className="min-w-0 flex-1 text-[13.5px] font-semibold" data-testid="slack-request-title">
          {asker} vill fråga {request.botName} i Slack
        </h3>
        <span className="text-[12.5px] text-text-3">{formatWhen(request.createdAt)}</span>
      </header>
      <div className="flex flex-col gap-3 px-4 py-3.5">
        <ExchangeBlock label="Fråga" testId="slack-request-text" tone="quoted">
          {request.text}
        </ExchangeBlock>
        <p className="text-[13px] text-text-2">
          {request.botName} svarar i {where} med dina verktyg och behörigheter. Allt som skriver eller skickar något frågar dig först.{" "}
          <Link href={slackConversationHref(request.botId, request.slackThreadId)} className="font-medium text-accent-text hover:underline" data-testid="slack-request-open">
            Visa samtalet
          </Link>
        </p>
        <ErrorText error={error} />
        {request.status !== "pending" ? (
          <p className="text-[13.5px] text-text-2" data-testid="slack-request-status" data-status={request.status}>
            {slackRequestStatusLabel(request)}
          </p>
        ) : (
        <div className="grid grid-cols-2 gap-2 sm:flex" data-testid="slack-request-actions">
          <Button variant="primary" className="h-12 sm:h-9" disabled={busy !== null} onClick={() => void decide("allow")} data-testid="slack-request-allow">
            <Check className="size-4" aria-hidden />
            Låt boten svara
          </Button>
          <Button
            variant="secondary"
            className="h-12 border-text/70 font-semibold sm:h-9"
            disabled={busy !== null}
            onClick={() => void decide("deny")}
            data-testid="slack-request-deny"
          >
            <X className="size-4" aria-hidden />
            Neka
          </Button>
        </div>
        )}
      </div>
    </section>
  );
}
