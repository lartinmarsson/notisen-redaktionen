"use client";

import type { ToolCall } from "@redaktionen/shared";
import { Ban, Check, ChevronRight, CircleAlert, Wrench } from "lucide-react";
import { useState } from "react";
import { formatDuration } from "@/lib/format";
import { displayToolName, OUTCOME_LABELS } from "@/lib/labels";
import { useConnectors } from "@/lib/queries";
import { Spinner } from "../ui/spinner";
import { ArgumentsView } from "./arguments-view";

function OutcomeIcon({ outcome }: { outcome: ToolCall["outcome"] }) {
  switch (outcome) {
    case "running":
    case "pending_approval":
      return <Spinner className="size-3.5 text-accent" />;
    case "ok":
      return <Check className="size-3.5 text-ok" aria-hidden />;
    case "error":
      return <CircleAlert className="size-3.5 text-danger" aria-hidden />;
    default:
      return <Ban className="size-3.5 text-text-3" aria-hidden />;
  }
}

function preview(t: ToolCall): string {
  const a = t.arguments;
  const v = a.url ?? a.path ?? a.to ?? a.text ?? Object.values(a).find((x) => typeof x === "string") ?? null;
  return typeof v === "string" ? v : "";
}

/** Compact inline row for a tool the bot used; expands to arguments and outcome. */
export function ToolRow({ toolCall }: { toolCall: ToolCall }) {
  const [open, setOpen] = useState(false);
  const connectors = useConnectors();
  // ToolCall carries only connectorId: the name comes from the connector list.
  const connectorName = toolCall.connectorId
    ? (connectors.data?.find((c) => c.id === toolCall.connectorId)?.name ?? "App")
    : null;
  const name = displayToolName(toolCall.tool, connectorName);
  const p = preview(toolCall);
  const failed = toolCall.outcome === "error" || toolCall.outcome === "refused";
  return (
    <div className="pl-9" data-testid="tool-row" data-tool={toolCall.tool} data-outcome={toolCall.outcome}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="group flex max-w-full items-center gap-2 rounded-md py-1 pr-2 pl-1 text-[12.5px] text-text-2 hover:bg-surface-2"
      >
        <ChevronRight className={`size-3 shrink-0 text-text-3 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
        <Wrench className="size-3 shrink-0 text-text-3" aria-hidden />
        <span className="font-medium whitespace-nowrap text-text" data-testid="tool-row-name">
          {name}
        </span>
        {p && <span className="min-w-0 truncate text-text-3">{p}</span>}
        <span className="flex shrink-0 items-center gap-1 whitespace-nowrap">
          <OutcomeIcon outcome={toolCall.outcome} />
          <span className={failed ? "text-danger" : ""}>{OUTCOME_LABELS[toolCall.outcome]}</span>
        </span>
        {toolCall.durationMs !== null && <span className="tabular shrink-0 text-text-3">{formatDuration(toolCall.durationMs)}</span>}
      </button>
      {failed && toolCall.error && !open && (
        <p className="ml-6 text-[12.5px] text-danger [overflow-wrap:anywhere]">{toolCall.error}</p>
      )}
      {open && (
        <div className="mt-1 mb-2 ml-6 flex flex-col gap-2 rounded-lg border border-line bg-surface px-3 py-2.5">
          <ArgumentsView args={toolCall.arguments} />
          {toolCall.error && (
            <p className="text-[13px] text-danger [overflow-wrap:anywhere]">
              <span className="font-medium">Fel: </span>
              {toolCall.error}
            </p>
          )}
          <p className="text-xs text-text-3">
            {toolCall.toolClass === "read" ? "Läser" : "Skriver"}
            {connectorName ? ` · via ${connectorName}` : ""} · verktyg <code>{toolCall.tool}</code>
          </p>
        </div>
      )}
    </div>
  );
}
