"use client";

import type { ToolCall } from "@redaktionen/shared";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { FileChips } from "../files/file-chips";

/**
 * run_code's structured result (`ToolCall.code`): what the code printed, its last value, the files
 * it wrote, and on failure the error with its line. Null for a call that never ran (refused, denied,
 * waiting for approval); then only the outcome in words is shown.
 */
export function codeOutcomeText(t: ToolCall): string | null {
  if (t.outcome === "running" || t.outcome === "pending_approval") return null;
  const kind = t.code?.errorKind ?? null;
  if (kind === "timeout" || t.errorCode === "code_timeout") return "Koden stoppades: den tog för lång tid.";
  if (kind === "memory" || t.errorCode === "code_memory_limit") return "Koden stoppades: den använde för mycket minne.";
  if (t.code?.error) return t.code.error;
  if (t.outcome === "ok") return "Koden kördes.";
  return t.error;
}

/** A run_code call: the code (collapsed unless it failed on a line), the outcome, output, value and written files. */
export function CodeRun({ toolCall }: { toolCall: ToolCall }) {
  // An error on a known line opens the code at that line (also when the result arrives after the
  // row was shown); otherwise the code stays collapsed. The person's own toggle wins.
  const [toggled, setShowCode] = useState<boolean | null>(null);
  const showCode = toggled ?? (toolCall.code?.errorLine ?? null) !== null;
  const code = typeof toolCall.arguments.code === "string" ? toolCall.arguments.code : "";
  const r = toolCall.code;
  const outcome = codeOutcomeText(toolCall);
  const failed = toolCall.outcome === "error" || toolCall.outcome === "refused" || !!r?.error;
  const lines = code.split("\n").length;
  const errorLine = r?.errorLine ?? null;
  return (
    <div className="flex flex-col gap-2" data-testid="code-run" data-error-code={toolCall.errorCode ?? undefined}>
      <button
        type="button"
        aria-expanded={showCode}
        onClick={() => setShowCode(!showCode)}
        className="-ml-1 inline-flex items-center gap-1 self-start rounded px-1 text-[12.5px] font-medium text-text-2 hover:bg-surface-2 hover:text-text"
        data-testid="code-run-toggle"
      >
        <ChevronRight className={`size-3 transition-transform ${showCode ? "rotate-90" : ""}`} aria-hidden />
        {showCode ? "Dölj koden" : `Visa koden (${lines} ${lines === 1 ? "rad" : "rader"})`}
        {!showCode && errorLine !== null && <span className="font-normal text-danger">· fel på rad {errorLine}</span>}
      </button>
      {showCode && (
        <pre className="scroll-thin max-h-80 overflow-auto rounded-md border border-line bg-surface-2 p-2 font-mono text-[12px] leading-relaxed" data-testid="code-run-code">
          {code.split("\n").map((l, i) => (
            <span
              key={i}
              className={`block ${errorLine === i + 1 ? "-mx-2 border-l-2 border-danger bg-danger-soft px-1.5" : ""}`}
              data-line={i + 1}
              data-error={errorLine === i + 1 || undefined}
              data-testid={errorLine === i + 1 ? "code-run-error-line" : undefined}
            >
              <span className={`mr-3 inline-block w-6 text-right select-none ${errorLine === i + 1 ? "font-semibold text-danger" : "text-text-3"}`}>{i + 1}</span>
              {errorLine === i + 1 && <span className="sr-only">Felet är på den här raden: </span>}
              {l}
            </span>
          ))}
        </pre>
      )}
      {outcome && (
        <p
          className={`text-[13px] whitespace-pre-wrap [overflow-wrap:anywhere] ${failed ? "text-danger" : "text-text-2"}`}
          data-testid="code-run-outcome"
        >
          {outcome}
          {r && r.ms > 0 && !failed ? ` (${r.ms} ms)` : ""}
        </p>
      )}
      {r && r.output && (
        <div>
          <p className="text-[11.5px] font-semibold tracking-wide text-text-3 uppercase">Utskrift</p>
          <pre className="scroll-thin max-h-64 overflow-auto rounded-md border border-line bg-surface-2 p-2 font-mono text-[12px] whitespace-pre-wrap" data-testid="code-run-output">
            {r.output}
          </pre>
          {r.truncated && <p className="text-xs text-text-3">Utskriften kortades.</p>}
        </div>
      )}
      {r && r.value !== null && (
        <div>
          <p className="text-[11.5px] font-semibold tracking-wide text-text-3 uppercase">Värde</p>
          <pre className="scroll-thin max-h-64 overflow-auto rounded-md border border-line bg-surface-2 p-2 font-mono text-[12px] whitespace-pre-wrap" data-testid="code-run-value">
            {r.value}
          </pre>
        </div>
      )}
      {r && r.files.length > 0 && (
        <div>
          <p className="text-[11.5px] font-semibold tracking-wide text-text-3 uppercase">Skrivna filer</p>
          <FileChips files={r.files} className="mt-1" />
        </div>
      )}
    </div>
  );
}
