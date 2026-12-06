"use client";

import type { MessageFile, ToolCall } from "@redaktionen/shared";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { FileChips } from "../files/file-chips";

/**
 * run_code's structured result. The hub is adding it to the tool call (planned `ToolCall.code`);
 * until it is in the contract this reads it defensively, in this one place, and shows nothing
 * more than the outcome when it is absent.
 */
export type CodeResult = {
  output: string;
  outputTruncated: boolean;
  value: string | null;
  files: MessageFile[];
  errorLine: number | null;
  ms: number;
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

function isFile(v: unknown): v is MessageFile {
  return isObj(v) && typeof v.path === "string" && typeof v.name === "string" && typeof v.size === "number";
}

export function codeResultOf(t: ToolCall): CodeResult | null {
  const raw: unknown = (t as ToolCall & { code?: unknown }).code;
  if (!isObj(raw)) return null;
  return {
    output: typeof raw.output === "string" ? raw.output : "",
    outputTruncated: raw.outputTruncated === true,
    value: typeof raw.value === "string" ? raw.value : null,
    files: Array.isArray(raw.files) ? raw.files.filter(isFile) : [],
    errorLine: typeof raw.errorLine === "number" ? raw.errorLine : null,
    ms: typeof raw.ms === "number" ? raw.ms : 0,
  };
}

/** The outcome in words: ran, a time-out, the memory limit, or the error (the hub's text with the line, as plain text). */
export function codeOutcomeText(t: ToolCall): string | null {
  if (t.outcome === "running" || t.outcome === "pending_approval") return null;
  switch (t.errorCode) {
    case "code_timeout":
      return "Koden stoppades: den tog för lång tid.";
    case "code_memory_limit":
      return "Koden stoppades: den använde för mycket minne.";
    default:
      break;
  }
  if (t.outcome === "ok") return "Koden kördes.";
  return t.error;
}

/** A run_code call: the code (collapsed), the outcome, and when the hub sends it, output, value and files. */
export function CodeRun({ toolCall }: { toolCall: ToolCall }) {
  const [showCode, setShowCode] = useState(false);
  const code = typeof toolCall.arguments.code === "string" ? toolCall.arguments.code : "";
  const r = codeResultOf(toolCall);
  const outcome = codeOutcomeText(toolCall);
  const failed = toolCall.outcome === "error" || toolCall.outcome === "refused";
  const lines = code.split("\n").length;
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
      </button>
      {showCode && (
        <pre className="scroll-thin max-h-80 overflow-auto rounded-md border border-line bg-surface-2 p-2 font-mono text-[12px] leading-relaxed" data-testid="code-run-code">
          {code.split("\n").map((l, i) => (
            <span key={i} className={`block ${r?.errorLine === i + 1 ? "bg-danger-soft" : ""}`} data-line={i + 1}>
              <span className="mr-3 inline-block w-6 text-right text-text-3 select-none">{i + 1}</span>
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
          {r.outputTruncated && <p className="text-xs text-text-3">Utskriften kortades.</p>}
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
