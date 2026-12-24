"use client";

import type { Exchange, Message, Run, RunStatus, ToolCall } from "@redaktionen/shared";
import { Check, ChevronRight, CircleAlert, Clock, Square } from "lucide-react";
import { useState } from "react";
import { formatTime } from "@/lib/format";
import { displayToolName, RUN_STATUS_LABELS, TOOL_ERROR_LABELS } from "@/lib/labels";
import { useExchange } from "@/lib/queries";
import { Spinner } from "../ui/spinner";
import { handoffPreview } from "./special-messages";
import { ToolRow } from "./tool-row";

/** From this many tool rows in a row they are gathered under one line (fewer are shown as they are). */
export const TOOL_GROUP_MIN = 4;

// Only known, side-effect-free built-ins with a concrete target. Connector
// annotations and masked arguments are not proof that two calls were identical.
function readKey(t: ToolCall, run: Run) {
  if (t.toolClass !== "read" || t.runId !== run.id || t.botId !== run.botId || t.connectorId ||
      t.categories?.length !== 0 || !t.arguments || t.approvalId || t.exchangeId || !t.finishedAt) return null;
  const target = t.tool === "web_search" ? t.arguments.query : t.tool === "web_fetch" ? t.arguments.url
    : t.tool === "read_file" || t.tool === "list_files" ? t.arguments.path : null;
  if (typeof target !== "string" || !target.trim()) return null;
  const args = Object.keys(t.arguments).sort().map(key => [key, t.arguments[key]]);
  const signature = JSON.stringify([t.tool, args]);
  return signature.includes("[dold]") ? null : signature;
}

/** Match only distinct retries started after the failed call finished. A
 * concurrent success or an earlier success cannot resolve a later failure. */
function recoveredReads(calls: ToolCall[], run: Run) {
  const successes = new Map<string, number>();
  let recovered = 0;
  for (let i = calls.length - 1; i >= 0; i--) {
    const t = calls[i]!;
    if (t.outcome !== "ok" && !(t.outcome === "error" && t.errorCode === "tool_failed")) continue;
    const key = readKey(t, run);
    if (!key) continue;
    const start = Date.parse(t.createdAt);
    const end = Date.parse(t.finishedAt!);
    if (!(end >= start)) continue;
    if (t.outcome === "ok" && !t.error && !t.errorCode) successes.set(key, Math.max(start, successes.get(key) ?? 0));
    if (t.outcome === "error" && (successes.get(key) ?? 0) > end) recovered++;
  }
  return recovered;
}

function HandoffOrigin({ message, ex }: { message?: Message; ex?: Exchange }) {
  const time = message?.createdAt ?? ex?.createdAt;
  const summary = ex?.question ?? message?.text.replace(/^Överlämning från [^\n]+\nSammanfattning:\s*/i, "") ?? "";
  const subject = handoffPreview(summary.replace(/https?:\/\/\S+/gi, ""), 68);
  return (
    <span className="min-w-0 truncate text-text-2" data-testid="tool-group-origin">
      Överlämning{time && ` ${formatTime(time)}`}{subject && ` · ${subject}`}
    </span>
  );
}

// Connector and model errors can contain private payloads. Only show known
// explanations here, and prefer the run's diagnosis over an earlier failed step.
function failureReason(error: string | null | undefined, step?: ToolCall) {
  const reason = error?.replace(/^Nyhetsuppdraget blev inte klart\. /, "") ?? "";
  if (reason.startsWith("Skapa utkast – mandatet är inaktuellt.")) return "Kunde inte skapa utkast. Stringer kunde inte bekräfta uppdraget.";
  if (reason.startsWith("Sökning i Leif – verktygsanropet misslyckades.")) return "Sökningen misslyckades i Leif.";
  if (reason.startsWith("Ändringen är skickad men publicerad artikel har inte kunnat bekräftas.")) return "Ändringen skickades men kunde inte bekräftas.";
  if (reason.startsWith("Skapa utkast –")) return "Utkastet kunde inte skapas.";
  if (reason.startsWith("Publicering –")) return "Publiceringen kunde inte bekräftas.";
  if (/^Uppdraget avbröts efter \d+ steg/.test(reason)) return "Boten nådde gränsen för antal steg.";
  if (reason.startsWith("Modell") && reason.includes("(HTTP 429)")) return "Modellen tar tillfälligt inte emot fler anrop.";
  if (reason.startsWith("Sökningen misslyckades") || /^Sökningen misslyckades\.?$/.test(step?.error ?? "")) return "Sökningen misslyckades.";
  if (step?.errorCode === "connector_needs_auth") return "Kopplingen kräver ny inloggning.";
  if (step?.errorCode === "connector_timeout") return "Kopplingen svarade inte i tid.";
  if (step?.errorCode === "connector_connection_lost") return "Anslutningen bröts. Resultatet är okänt.";
  const label = step?.errorCode && TOOL_ERROR_LABELS[step.errorCode];
  return label && label.length < 100 ? label : null;
}

/**
 * Many tool rows in a row (a bot working through a long task) as one line: what it does right now and how
 * many steps so far. Opens to every row, as they were shown before.
 */
export function ToolGroup({ toolCalls, status, run, handoff }: {
  toolCalls: ToolCall[]; status?: RunStatus; run?: Run; handoff?: Message;
}) {
  const [open, setOpen] = useState(false);
  const latest = toolCalls.at(-1)!;
  const failures = toolCalls.filter((t) => t.outcome === "error" || t.outcome === "refused");
  const state = status ?? (toolCalls.some((t) => t.outcome === "running") ? "running" : "completed");
  const recovered = !open && failures.length && state === "completed" && run?.status === "completed" && !run.error
    ? recoveredReads(toolCalls, run) : 0;
  const errorCount = failures.length - recovered;
  const busy = state === "running";
  // Share the card's query even if the handoff arrived on an earlier page.
  const ex = useExchange(handoff?.exchangeId ?? (run?.trigger === "handoff" ? run.exchangeId : null)).data?.exchange;
  const partial = state === "failed" && ex?.publishedEdit;
  const delivery = state === "completed" && ex?.status === "completed" && ex.kind === "handoff" ? ex.statusMessage : null;
  const reason = state === "failed" && !partial && failureReason(run?.error, failures.at(-1));
  const what = displayToolName(latest.tool, latest.connectorId ? (latest.connectorName ?? "App") : null, undefined);
  return (
    <div className="pl-10" data-testid="tool-group" data-count={toolCalls.length} data-working={busy} data-status={state}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="group flex max-w-full flex-wrap items-center gap-x-2 gap-y-0.5 rounded-2xl border border-line bg-surface py-1 pr-3 pl-2 text-left text-[13px] text-text-2 transition-colors hover:bg-surface-2"
      >
        <ChevronRight className={`size-3 shrink-0 text-text-3 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
        {busy ? <Spinner className="size-3.5 shrink-0 text-accent" />
          : partial || delivery?.startsWith("Ej publicerad") ? <CircleAlert className="size-3.5 shrink-0 text-attention" aria-hidden />
          : state === "failed" ? <CircleAlert className="size-3.5 shrink-0 text-danger" aria-hidden />
          : state === "stopped" ? <Square className="size-3 shrink-0 text-text-3" aria-hidden />
          : state === "completed" ? <Check className="size-3.5 shrink-0 text-ok" aria-hidden />
          : <Clock className="size-3.5 shrink-0 text-attention" aria-hidden />}
        <span className="min-w-0 truncate">
          <span className="font-medium text-text">{partial === "blocked" ? "Ändring stoppad" : partial === "unconfirmed" ? "Ändring obekräftad" : delivery?.split(" · ")[0] || RUN_STATUS_LABELS[state]}</span>
          <span className="text-text-3">
            {" "}
            · {toolCalls.length} steg{errorCount > 0 ? ` · ${errorCount} fel` : ""}
            {busy ? ` · ${what}` : ""}
          </span>
        </span>
        {(handoff || run?.trigger === "handoff") && (
          <HandoffOrigin message={handoff} ex={ex} />
        )}
      </button>
      {reason && <p className="mt-1 ml-2 text-[13px] text-danger [overflow-wrap:anywhere]" data-testid="tool-group-error">{reason}</p>}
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
