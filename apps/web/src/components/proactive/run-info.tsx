"use client";

import type { Run } from "@redaktionen/shared";
import { ChevronRight, RefreshCw, ShieldCheck, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { formatUsd } from "@/lib/format";
import { SELF_CHECK_STATUS_LABELS, TIER_LABELS, TIER_REASON_LABELS } from "@/lib/labels";

/** "Standard · gpt-4.1": the tier (if any) and the model the task ran on. */
export function tierModelText(run: Pick<Run, "tier" | "modelName">): string | null {
  const parts = [run.tier ? TIER_LABELS[run.tier] : null, run.modelName].filter((p): p is string => !!p);
  return parts.length ? parts.join(" · ") : null;
}

/** Why the task got its tier: the hub's sentence, else the short reason. */
export function tierWhy(run: Pick<Run, "tierNote" | "tierReason">): string | null {
  return run.tierNote ?? (run.tierReason ? TIER_REASON_LABELS[run.tierReason] : null);
}

/** The run's tier, model and why, the fallback and the self-check, as a list. */
export function RunFacts({ run }: { run: Run }) {
  const why = tierWhy(run);
  const check = run.selfCheck;
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12.5px]" data-testid="run-facts">
      {run.tier && (
        <>
          <dt className="text-text-3">Nivå</dt>
          <dd data-testid="run-tier">{TIER_LABELS[run.tier]}</dd>
        </>
      )}
      <dt className="text-text-3">Modell</dt>
      <dd data-testid="run-model">{run.modelName ?? "Ingen modell"}</dd>
      {why && (
        <>
          <dt className="text-text-3">Varför</dt>
          <dd data-testid="run-tier-reason" data-reason={run.tierReason ?? undefined}>
            {why}
          </dd>
        </>
      )}
      {run.fallbackFromModelName && (
        <>
          <dt className="text-text-3">Reserv</dt>
          <dd data-testid="run-fallback">
            {run.fallbackFromModelName} svarade inte, så reservmodellen {run.modelName ?? ""} tog över.
          </dd>
        </>
      )}
      {check && (
        <>
          <dt className="text-text-3">Granskning</dt>
          <dd data-testid="run-self-check" data-status={check.status}>
            {SELF_CHECK_STATUS_LABELS[check.status]}
            {check.status === "corrected" && check.escalatedModelName
              ? ` – rättad på ${check.escalatedTier ? `${TIER_LABELS[check.escalatedTier]} · ` : ""}${check.escalatedModelName}`
              : ""}
            {check.note && <span className="block text-text-3">{check.note}</span>}
            {check.costUsd > 0 && <span className="tabular block text-text-3">Granskningen kostade {formatUsd(check.costUsd)}</span>}
          </dd>
        </>
      )}
    </dl>
  );
}

/**
 * Under a bot's answer, discreetly: the tier and model it ran on, with a mark when the
 * fallback took over or the self-check ran. Expands to why and what happened.
 */
export function RunInfo({ run }: { run: Run }) {
  const [open, setOpen] = useState(false);
  const text = tierModelText(run);
  if (!text) return null;
  const check = run.selfCheck;
  return (
    <div className="mt-0.5" data-testid="run-info" data-run-id={run.id} data-tier={run.tier ?? undefined}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="-ml-1 inline-flex max-w-full items-center gap-1 rounded px-1 py-0.5 text-[11.5px] text-text-3 hover:bg-surface-2 hover:text-text-2"
        data-testid="run-info-toggle"
      >
        <ChevronRight className={`size-3 shrink-0 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
        <span className="truncate">{text}</span>
        {run.fallbackFromModelName && (
          <span className="inline-flex items-center gap-0.5 text-attention" title="Reservmodellen tog över">
            <RefreshCw className="size-3" aria-hidden />
            reserv
          </span>
        )}
        {check && (
          <span
            className={`inline-flex items-center gap-0.5 ${check.status === "passed" ? "text-ok" : "text-attention"}`}
            title={SELF_CHECK_STATUS_LABELS[check.status]}
          >
            {check.status === "passed" ? <ShieldCheck className="size-3" aria-hidden /> : <ShieldAlert className="size-3" aria-hidden />}
            {check.status === "passed" ? "granskad" : check.status === "corrected" ? "rättad" : "ogranskad"}
          </span>
        )}
      </button>
      {open && (
        <div className="mt-1 rounded-lg border border-line bg-surface px-3 py-2">
          <RunFacts run={run} />
        </div>
      )}
    </div>
  );
}
