"use client";

import { useState } from "react";
import { collapseDiff, type DiffLine, lineDiff } from "@/lib/line-diff";

const ROW: Record<DiffLine["kind"], string> = {
  same: "text-text-2",
  added: "bg-ok/10 text-text",
  removed: "bg-danger/10 text-text-2 line-through decoration-danger/50",
};
const SIGN: Record<DiffLine["kind"], string> = { same: " ", added: "+", removed: "−" };
const SR: Record<DiffLine["kind"], string> = { same: "", added: "Tillagd rad: ", removed: "Borttagen rad: " };

/**
 * The text after the change with changed lines marked (added in green, removed struck through),
 * collapsed to the changed part with a line around it; "Visa hela" shows the whole text.
 */
export function TextDiff({ before, after, testId = "text-diff" }: { before: string; after: string; testId?: string }) {
  const [whole, setWhole] = useState(false);
  const lines = lineDiff(before, after);
  const changed = lines.some((l) => l.kind !== "same");
  const rows = whole ? lines : collapseDiff(lines, 1);
  const collapsible = rows.some((r) => r.kind === "gap");
  return (
    <div className="flex flex-col gap-1" data-testid={testId}>
      {!changed ? (
        <p className="text-[13px] text-text-3">Ingen skillnad i texten.</p>
      ) : (
        <div className="scroll-thin max-h-96 overflow-auto rounded-lg border border-line bg-surface font-mono text-[12.5px] leading-relaxed">
          {rows.map((r, i) =>
            r.kind === "gap" ? (
              <p key={i} className="border-y border-line bg-surface-2 px-2.5 py-0.5 font-sans text-[11.5px] text-text-3">
                {r.count === 1 ? "1 oförändrad rad" : `${r.count} oförändrade rader`}
              </p>
            ) : (
              <p key={i} className={`flex gap-2 px-2.5 whitespace-pre-wrap [overflow-wrap:anywhere] ${ROW[r.kind]}`} data-testid="diff-line" data-kind={r.kind}>
                <span aria-hidden className="w-2 shrink-0 select-none text-text-3">
                  {SIGN[r.kind]}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="sr-only">{SR[r.kind]}</span>
                  {r.text || " "}
                </span>
              </p>
            ),
          )}
        </div>
      )}
      {(collapsible || whole) && changed && (
        <button type="button" className="self-start text-[12.5px] font-medium text-accent-text hover:underline" onClick={() => setWhole(!whole)} data-testid="diff-whole">
          {whole ? "Visa bara ändringarna" : "Visa hela"}
        </button>
      )}
    </div>
  );
}
