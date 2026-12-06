"use client";

import type { Run } from "@redaktionen/shared";
import { ChevronRight, RefreshCw, ShieldCheck, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { formatUsd } from "@/lib/format";
import { openSkill } from "../skills/skill-parts";
import { SlackRunPlace } from "../slack/slack-parts";
import { ReviewFacts, ReviewLine } from "../review/review-parts";
import { SELF_CHECK_STATUS_LABELS, TIER_LABELS, TIER_REASON_LABELS } from "@/lib/labels";

/**
 * "Standard · gpt-4.1": the tier and model that produced the delivered answer. When the
 * self-check corrected it, that is the correction round's (Run.answerTier), not the start tier.
 */
export function tierModelText(run: Pick<Run, "tier" | "modelName" | "answerTier" | "selfCheck">): string | null {
  const corrected = run.selfCheck?.status === "corrected";
  const tier = run.answerTier ?? run.tier;
  const model = corrected && run.selfCheck?.escalatedModelName ? run.selfCheck.escalatedModelName : run.modelName;
  const parts = [tier ? TIER_LABELS[tier] : null, model].filter((p): p is string => !!p);
  return parts.length ? parts.join(" · ") : null;
}

/** "Färdighet: Veckorapport (v2)" when the run used a skill. */
export function skillText(run: Pick<Run, "skillName" | "skillVersion">): string | null {
  return run.skillName ? `Färdighet: ${run.skillName}${run.skillVersion ? ` (v${run.skillVersion})` : ""}` : null;
}

/** M7 step B: the run's connector tools were loaded on demand (shown only then; "all" is the ordinary case). */
export const TOOL_SEARCH_TEXT = "verktyg via sökning";

/** Why the task got its tier: the hub's sentence, else the short reason. */
export function tierWhy(run: Pick<Run, "tierNote" | "tierReason">): string | null {
  return run.tierNote ?? (run.tierReason ? TIER_REASON_LABELS[run.tierReason] : null);
}

/** The run's tier, model and why, the fallback and the self-check, as a list. */
export function RunFacts({ run, withoutReview = false }: { run: Run; withoutReview?: boolean }) {
  const why = tierWhy(run);
  const check = run.selfCheck;
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12.5px]" data-testid="run-facts">
      {run.tier && (
        <>
          <dt className="text-text-3">Nivå</dt>
          <dd data-testid="run-tier">
            {TIER_LABELS[run.tier]}
            {run.answerTier && run.answerTier !== run.tier ? ` – svaret kom från ${TIER_LABELS[run.answerTier]}` : ""}
          </dd>
        </>
      )}
      {run.skillName && (
        <>
          <dt className="text-text-3">Färdighet</dt>
          <dd data-testid="run-skill">
            {run.skillId ? (
              <button type="button" className="font-medium text-accent-text hover:underline" onClick={() => openSkill(run.botId, run.skillId!)}>
                {run.skillName}
              </button>
            ) : (
              run.skillName
            )}
            {run.skillVersion ? `, version ${run.skillVersion}` : ""}
          </dd>
        </>
      )}
      {run.trigger === "slack" && (
        <>
          <dt className="text-text-3">Från</dt>
          <dd data-testid="run-trigger">
            <SlackRunPlace run={run} link />
          </dd>
        </>
      )}
      <dt className="text-text-3">Modell</dt>
      <dd data-testid="run-model">{run.modelName ?? "Ingen modell"}</dd>
      {run.toolLoading === "search" && (
        <>
          <dt className="text-text-3">Verktyg</dt>
          <dd data-testid="run-tool-loading">Laddades vid behov (sökning) – boten fick bara de verktyg den sökte fram.</dd>
        </>
      )}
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
          <dt className="text-text-3">Självgranskning</dt>
          <dd data-testid="run-self-check" data-status={check.status}>
            {SELF_CHECK_STATUS_LABELS[check.status]}
            {check.status === "corrected" && check.escalatedModelName
              ? ` – rättad på ${check.escalatedTier ? `${TIER_LABELS[check.escalatedTier]} · ` : ""}${check.escalatedModelName}`
              : ""}
            {check.note && <span className="block text-text-3">{check.note}</span>}
            {check.costUsd > 0 && <span className="tabular block text-text-3">Självgranskningen kostade {formatUsd(check.costUsd)}</span>}
          </dd>
        </>
      )}
      {run.review && !withoutReview && (
        <>
          <dt className="text-text-3">Oberoende granskning</dt>
          <dd data-testid="run-review">
            <ReviewFacts review={run.review} />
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
  const skill = skillText(run);
  if (!text && !skill) return null;
  const check = run.selfCheck;
  return (
    <div className="mt-0.5" data-testid="run-info" data-run-id={run.id} data-tier={run.answerTier ?? run.tier ?? undefined}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="-ml-1 inline-flex max-w-full items-center gap-1 rounded px-1 py-0.5 text-[11.5px] text-text-3 hover:bg-surface-2 hover:text-text-2"
        data-testid="run-info-toggle"
      >
        <ChevronRight className={`size-3 shrink-0 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
        <span className="truncate" data-testid="run-info-text">
          {[text, skill].filter(Boolean).join(" · ")}
          {run.toolLoading === "search" && <span data-testid="run-info-tool-search"> · {TOOL_SEARCH_TEXT}</span>}
        </span>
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
            {check.status === "passed" ? "självgranskad" : check.status === "corrected" ? "rättad" : "ej självgranskad"}
          </span>
        )}
      </button>
      {open && (
        <div className="mt-1 rounded-lg border border-line bg-surface px-3 py-2">
          <RunFacts run={run} withoutReview />
        </div>
      )}
      <ReviewLine run={run} />
    </div>
  );
}
