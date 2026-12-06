"use client";

import type { AutomationRunStatus } from "@redaktionen/shared";
import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { AUTOMATION_STATUS_LABELS } from "@/lib/labels";
import { Badge } from "../ui/badge";
import { IconButton } from "../ui/button";

export function SectionHeading({ title, text }: { title: string; text?: string }) {
  return (
    <div>
      <h3 className="text-[13px] font-semibold">{title}</h3>
      {text && <p className="mt-0.5 text-[12.5px] text-text-3">{text}</p>}
    </div>
  );
}

const TONE: Record<AutomationRunStatus, "neutral" | "accent" | "attention" | "danger" | "ok"> = {
  queued: "accent",
  running: "accent",
  waiting: "attention",
  completed: "ok",
  failed: "danger",
  stopped: "neutral",
  skipped: "neutral",
};

/** A routine run's or trigger event's status. */
export function HistoryStatus({ status }: { status: AutomationRunStatus }) {
  return (
    <Badge tone={TONE[status]}>
      <span data-testid="history-status" data-status={status}>
        {AUTOMATION_STATUS_LABELS[status]}
      </span>
    </Badge>
  );
}

/** A value to copy (a URL or a secret): shown in full, with a copy button. */
export function CopyField({ label, value, testId, secret = false }: { label: string; value: string; testId: string; secret?: boolean }) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setFailed(false);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setFailed(true);
    }
  };
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[12px] text-text-3">{label}</span>
      <div className="flex items-center gap-1 rounded-lg border border-line-strong bg-surface px-2 py-1">
        <code
          className={`min-w-0 flex-1 font-mono text-[12.5px] break-all select-all ${secret ? "text-text" : "text-text-2"}`}
          data-testid={testId}
        >
          {value}
        </code>
        <IconButton size="sm" label={copied ? "Kopierat" : `Kopiera ${label.toLowerCase()}`} onClick={() => void copy()} data-testid={`${testId}-copy`}>
          {copied ? <Check className="size-3.5 text-ok" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
        </IconButton>
      </div>
      {copied && (
        <span role="status" className="text-[11.5px] text-ok">
          Kopierat
        </span>
      )}
      {failed && <span className="text-[11.5px] text-text-3">Kunde inte kopiera automatiskt – markera texten och kopiera själv.</span>}
    </div>
  );
}
