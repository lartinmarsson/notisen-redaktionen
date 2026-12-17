"use client";

import { ReportDecisionSchema, type ReportDecision } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Check, LoaderCircle } from "lucide-react";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { qk, refresh, storeReportDecision } from "@/lib/queries";
import { Markdown } from "./markdown";

/** Options come exclusively from the report record. Never interpret chat text as a command. */
export function ReportDecisionCard({ botId, messageId, decision }: {
  botId: string;
  messageId: string;
  decision: ReportDecision;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const titleId = `report-${messageId}-title`;
  const locked = !!decision.selected;
  const drafted = (id: string) => id === "draft" && !!decision.draft;

  async function choose(choice: string) {
    if (busy || locked || drafted(choice)) return;
    setError(null);
    setBusy(choice);
    try {
      const response = await api.decideReport(botId, messageId, choice);
      const updated = ReportDecisionSchema.parse(response.decision);
      if (!updated.selected && !(choice === "draft" && updated.draft) &&
          !(choice === "check_comment" && updated.options.some(o => o.id === "hide_comment"))) throw new Error("Missing decision");
      storeReportDecision(qc, botId, messageId, updated);
      if (choice === "check_comment") await refresh(qc, { queryKey: qk.messages(botId), exact: true });
    } catch (err) {
      // Another tab may already have decided, or only the response may have been lost.
      setError(errorMessage(err));
      await refresh(qc, { queryKey: qk.messages(botId), exact: true });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section
      aria-labelledby={titleId}
      data-testid="report-decision"
      className="mt-2 w-full min-w-0 max-w-lg rounded-2xl border border-line bg-surface p-2.5 [overflow-wrap:anywhere] sm:w-[85%]"
    >
      <h3 id={titleId} className="px-1.5 pt-1 pb-2.5 text-[15px] leading-snug font-semibold">{decision.question}</h3>
      <div className="grid gap-1">
        {decision.options.map((option, index) => {
          const selected = option.id === decision.selected;
          return (
            <button
              type="button"
              key={option.id}
              disabled={locked || busy !== null || drafted(option.id)}
              aria-pressed={selected}
              onClick={() => void choose(option.id)}
              className={`flex min-h-11 w-full min-w-0 items-center gap-2.5 rounded-xl border p-2 text-left text-sm transition-colors enabled:cursor-pointer focus-visible:outline-2 focus-visible:outline-accent ${
                selected ? "border-accent/50 bg-accent/10" : "border-transparent enabled:hover:border-line-strong enabled:hover:bg-surface-2 disabled:text-text-3"
              }`}
            >
              <span className="grid size-7 shrink-0 place-items-center rounded-lg border border-line-strong bg-surface-2 text-[13px] font-semibold">
                {"ABCD"[index]}
              </span>
              <span className="min-w-0 flex-1">
                <span className="font-medium">{option.label}</span>
                {option.detail && <span className="mt-0.5 block text-[13px] text-text-2">{option.detail}</span>}
              </span>
              {(selected || (!locked && drafted(option.id))) && <Check className="size-4 shrink-0 text-accent" aria-hidden />}
              {!locked && !drafted(option.id) && busy === option.id && <LoaderCircle className="size-4 shrink-0 motion-safe:animate-spin" aria-hidden />}
            </button>
          );
        })}
      </div>
      <div role="status" className="mx-1.5 mt-2 text-[13px] text-text-2 empty:hidden">
        {decision.result ? <Markdown text={decision.result} /> : locked ? "Valet har registrerats." :
          busy ? "Skickar ditt val …" : decision.draft ? <span className="sr-only">Mejlutkastet är klart. Du kan fortfarande välja ett annat alternativ.</span> : null}
      </div>
      {decision.draft && (
        <div className="mt-2 rounded-xl bg-surface-2 p-3" data-testid="report-draft">
          <h4 className="mb-1.5 text-[13px] font-semibold text-text-2">Mejlutkast · Inget skickat</h4>
          <p className="text-sm whitespace-pre-wrap select-text">{decision.draft}</p>
        </div>
      )}
      {error && !locked && <p role="alert" className="mx-1.5 mt-2 text-[13px] text-danger">{error}</p>}
    </section>
  );
}
