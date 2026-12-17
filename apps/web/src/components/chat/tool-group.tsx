"use client";

import type { RunStatus, ToolCall } from "@redaktionen/shared";
import { Check, ChevronRight, CircleAlert, Clock, Square } from "lucide-react";
import { useState } from "react";
import { displayToolName, RUN_STATUS_LABELS } from "@/lib/labels";
import { Spinner } from "../ui/spinner";
import { ToolRow } from "./tool-row";

/** From this many tool rows in a row they are gathered under one line (fewer are shown as they are). */
export const TOOL_GROUP_MIN = 4;

/**
 * Many tool rows in a row (a bot working through a long task) as one line: what it does right now and how
 * many steps so far. Opens to every row, as they were shown before.
 */
export function ToolGroup({ toolCalls, status }: { toolCalls: ToolCall[]; status?: RunStatus }) {
  const [open, setOpen] = useState(false);
  const latest = toolCalls.at(-1)!;
  const failed = toolCalls.filter((t) => t.outcome === "error" || t.outcome === "refused").length;
  const state = status ?? (toolCalls.some((t) => t.outcome === "running") ? "running" : "completed");
  const busy = state === "running";
  const what = displayToolName(latest.tool, latest.connectorId ? (latest.connectorName ?? "App") : null, undefined);
  return (
    <div className="pl-10" data-testid="tool-group" data-count={toolCalls.length} data-working={busy} data-status={state}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="group flex max-w-full items-center gap-2 rounded-full border border-line bg-surface py-1 pr-3 pl-2 text-left text-[13px] text-text-2 transition-colors hover:bg-surface-2"
      >
        <ChevronRight className={`size-3 shrink-0 text-text-3 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
        {busy ? <Spinner className="size-3.5 shrink-0 text-accent" />
          : state === "failed" ? <CircleAlert className="size-3.5 shrink-0 text-danger" aria-hidden />
          : state === "stopped" ? <Square className="size-3 shrink-0 text-text-3" aria-hidden />
          : state === "completed" ? <Check className="size-3.5 shrink-0 text-ok" aria-hidden />
          : <Clock className="size-3.5 shrink-0 text-attention" aria-hidden />}
        <span className="min-w-0 truncate">
          <span className="font-medium text-text">{RUN_STATUS_LABELS[state]}</span>
          <span className="text-text-3">
            {" "}
            · {toolCalls.length} steg{failed > 0 ? ` · ${failed} fel` : ""}
            {busy ? ` · ${what}` : ""}
          </span>
        </span>
      </button>
      {open && (
        <div className="-ml-10 flex flex-col gap-1" data-testid="tool-group-rows">
          {toolCalls.map((t) => (
            <ToolRow key={t.id} toolCall={t} />
          ))}
        </div>
      )}
    </div>
  );
}
