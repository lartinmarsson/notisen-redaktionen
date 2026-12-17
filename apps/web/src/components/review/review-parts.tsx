"use client";

import type { Run, RunReview } from "@redaktionen/shared";
import { ChevronRight, Flag, ShieldCheck, ShieldAlert, ShieldQuestion } from "lucide-react";
import { useState } from "react";
import { formatUsd } from "@/lib/format";

/**
 * The independent review (L-02, "oberoende granskning"): what is important is said by the person,
 * never guessed. Here: the checkbox in the routine and skill editors, the small "Viktigt" mark, and
 * the line under a reviewed answer with its details.
 */

/** "Granska svaren oberoende": one checkbox with a one-line explanation. */
export function ImportantCheckbox({
  id,
  checked,
  onChange,
  what,
}: {
  id: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  /** "rutinens" / "färdighetens": whose answers. */
  what: string;
}) {
  return (
    <div className="flex items-start gap-2.5">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 size-4 shrink-0 accent-[var(--color-accent)]"
        data-testid="important-checkbox"
      />
      <label htmlFor={id} className="flex flex-col gap-0.5">
        <span className="text-[13.5px] font-medium">Granska svaren oberoende</span>
        <span className="text-xs text-text-3">En modell från en annan tillverkare läser {what} svar innan du får dem. Kostar ett extra anrop.</span>
      </label>
    </div>
  );
}

/** The small "Viktigt" mark: on a sent message, and on rows of routines and skills whose answers are reviewed. */
export function ImportantMark({ title = "Granskas av en annan modell innan du får svaret" }: { title?: string }) {
  return (
    <span
      className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-line px-1.5 text-[11px] leading-[18px] font-medium text-text-2"
      title={title}
      data-testid="important-mark"
    >
      <Flag className="size-2.5" aria-hidden />
      Viktigt
    </span>
  );
}

const remarksText = (n: number) => (n === 1 ? "1 anmärkning" : `${n} anmärkningar`);

/** Keep the diagnostic in the expandable details, never in the status button. */
export function reviewLineText(review: RunReview): string {
  const by = review.reviewerModelName ?? "en annan modell";
  switch (review.status) {
    case "pending":
      return `Granskas av ${by} …`;
    case "approved":
      return `Granskad av ${by} · inga anmärkningar`;
    case "remarks":
      return review.corrected ? "Rättad efter granskning" : `Granskad av ${by} · ${remarksText(review.remarks.length)}`;
    case "not_available":
    case "error":
      return "Kunde inte granskas";
  }
}

function tone(review: RunReview): string {
  if (review.status === "approved") return "text-ok";
  if (review.status === "pending") return "text-text-3";
  return "text-attention";
}

function ReviewIcon({ review }: { review: RunReview }) {
  if (review.status === "approved") return <ShieldCheck className="size-3 shrink-0" aria-hidden />;
  if (review.status === "remarks") return <ShieldAlert className="size-3 shrink-0" aria-hidden />;
  return <ShieldQuestion className="size-3 shrink-0" aria-hidden />;
}

/** Who wrote and who reviewed, by maker or (when a maker was unknown) by provider. */
function independenceText(review: RunReview): string | null {
  if (review.independence === "vendor") {
    return `Svaret skrevs av en modell från ${review.answerVendor ?? "okänd tillverkare"} och granskades av en från ${review.reviewerVendor ?? "okänd tillverkare"}.`;
  }
  if (review.independence === "provider") {
    return `Tillverkaren är okänd, så granskaren valdes från en annan leverantör (${review.answerProviderName ?? "?"} → ${review.reviewerProviderName ?? "?"}). Det kan vara samma tillverkare.`;
  }
  return null;
}

/** The review's details: the remarks, who reviewed and how independence was decided, the cost. */
export function ReviewFacts({ review }: { review: RunReview }) {
  const independence = independenceText(review);
  return (
    <div className="flex min-w-0 flex-col gap-1.5 text-[13px] [overflow-wrap:anywhere]" data-testid="review-facts" data-status={review.status}>
      {review.remarks.length > 0 && (
        <div>
          <p className="font-medium">{review.corrected ? "Anmärkningarna som svaret rättades efter" : "Anmärkningar"}</p>
          <ul className="mt-0.5 list-disc pl-5 text-text-2" data-testid="review-remarks">
            {review.remarks.map((r, i) => (
              <li key={i} data-testid="review-remark">
                {r}
              </li>
            ))}
          </ul>
        </div>
      )}
      {(review.status === "not_available" || review.status === "error") && review.note && <p className="text-text-2">{review.note}</p>}
      {review.reviewerModelName && (
        <p className="text-text-2" data-testid="review-reviewer">
          Granskare: {review.reviewerModelName}
          {review.reviewerProviderName ? ` (${review.reviewerProviderName})` : ""}
        </p>
      )}
      {independence && (
        <p className="text-text-3" data-testid="review-independence" data-independence={review.independence ?? undefined}>
          {independence}
        </p>
      )}
      {review.costUsd > 0 && (
        <p className="tabular text-text-3" data-testid="review-cost">
          Granskningen kostade {formatUsd(review.costUsd)}
        </p>
      )}
    </div>
  );
}

/**
 * Under an answer with a review: one compact line in the same style as the tier and model line,
 * opening to the details.
 */
export function ReviewLine({ run }: { run: Pick<Run, "id" | "review"> }) {
  const [open, setOpen] = useState(false);
  const review = run.review;
  if (!review) return null;
  const expandable = review.status !== "pending";
  return (
    <div className="min-w-0 max-w-full" data-testid="review-line" data-status={review.status} data-corrected={review.corrected || undefined}>
      <button
        type="button"
        aria-expanded={expandable ? open : undefined}
        disabled={!expandable}
        onClick={() => setOpen(!open)}
        data-work-toggle
        className={`-ml-1 inline-flex max-w-full items-center gap-1 rounded px-1 py-0.5 text-[12px] hover:bg-surface-2 disabled:hover:bg-transparent ${tone(review)}`}
        data-testid="review-line-toggle"
      >
        <ChevronRight className={`size-3 shrink-0 text-text-3 transition-transform ${open ? "rotate-90" : ""} ${expandable ? "" : "invisible"}`} aria-hidden />
        <ReviewIcon review={review} />
        <span className="min-w-0 truncate text-left" data-testid="review-line-text">
          {reviewLineText(review)}
        </span>
      </button>
      {open && (
        <div className="mt-1 rounded-lg border border-line bg-surface px-3 py-2">
          <ReviewFacts review={review} />
        </div>
      )}
    </div>
  );
}
