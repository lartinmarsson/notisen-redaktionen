"use client";

import type { Run, RunTiming, ToolCall } from "@redaktionen/shared";
import { ArrowUpRight, Ban, Check, CircleAlert, Clock, Cpu, Flag, Info, RefreshCw, ShieldAlert, ShieldCheck, Wrench } from "lucide-react";
import Link from "next/link";
import { ApiError, errorMessage } from "@/lib/api";
import { formatDuration, formatFull, formatTime, formatTokens, formatUsd } from "@/lib/format";
import { displayToolName, OUTCOME_LABELS, RUN_STATUS_LABELS, RUN_TRIGGER_LABELS, SELF_CHECK_STATUS_LABELS, TOOL_ERROR_LABELS } from "@/lib/labels";
import { useRunDetail } from "@/lib/queries";
import { runMetrics } from "@/lib/run-metrics";
import { useState } from "react";
import { RunFacts, skillText, tierModelText, TOOL_SEARCH_TEXT } from "../proactive/run-info";
import { SideSheet } from "../ui/side-sheet";
import { Spinner } from "../ui/spinner";
import { RunSteps, type StepItem } from "./run-steps";
import { toolPreview } from "./tool-row";

const TIMING_LABELS: Record<RunTiming["kind"], string> = {
  classify: "Bedömde vilken nivå uppgiften behöver",
  ack: "Skrev en kort kvittens",
  model: "Modellen svarade",
  check: "Självgranskning",
  review: "Oberoende granskning",
  goal: "Kontrollerade att målet nåtts",
  memory: "Gick igenom vad som ska minnas",
  read: "Läste in underlag",
  research: "Research",
};

/** Wall-clock time of the run, from start to end (null while it runs or for runs that never started). */
function runDuration(run: Run): number | null {
  if (!run.startedAt || !run.endedAt) return null;
  return Math.max(0, new Date(run.endedAt).getTime() - new Date(run.startedAt).getTime());
}

/** "reserv", "självgranskad", "rättad": the run's marks, as the old line under the answer showed them. */
function Marks({ run }: { run: Run }) {
  const check = run.selfCheck;
  if (!run.fallbackFromModelName && !check && !run.important) return null;
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]" data-testid="run-info-marks">
      {run.fallbackFromModelName && (
        <span className="inline-flex items-center gap-1 text-attention" title="Reservmodellen tog över">
          <RefreshCw className="size-3.5" aria-hidden />
          reserv
        </span>
      )}
      {check && (
        <span
          className={`inline-flex items-center gap-1 ${check.status === "passed" ? "text-ok" : "text-attention"}`}
          title={SELF_CHECK_STATUS_LABELS[check.status]}
        >
          {check.status === "passed" ? <ShieldCheck className="size-3.5" aria-hidden /> : <ShieldAlert className="size-3.5" aria-hidden />}
          {check.status === "passed" ? "självgranskad" : check.status === "corrected" ? "rättad" : "ej självgranskad"}
        </span>
      )}
      {run.important && (
        <span className="inline-flex items-center gap-1 text-text-2">
          <Flag className="size-3.5" aria-hidden />
          viktigt
        </span>
      )}
    </span>
  );
}

function Stat({ label, value, testId }: { label: string; value: React.ReactNode; testId?: string }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-xl bg-surface-2 px-3 py-2.5">
      <span className="text-[12.5px] text-text-3">{label}</span>
      <span className="tabular text-[14.5px] font-semibold" data-testid={testId}>
        {value}
      </span>
    </div>
  );
}

type LogEntry = {
  key: string;
  at: string;
  icon: React.ReactNode;
  title: React.ReactNode;
  detail?: React.ReactNode;
  tone?: "danger" | "attention";
  kind: string;
};

function approvalText(t: ToolCall): string | null {
  if (!t.approvalId) return null;
  if (t.outcome === "pending_approval") return "Väntar på ditt godkännande";
  if (t.outcome === "denied") return "Du nekade";
  if (t.outcome === "running" || t.outcome === "ok" || t.outcome === "error") return "Godkänd";
  return null;
}

function toolEntry(t: ToolCall): LogEntry {
  const failed = t.outcome === "error" || t.outcome === "refused";
  const name = displayToolName(t.tool, t.connectorId ? (t.connectorName ?? "App") : null);
  const args = toolPreview(t);
  const approval = approvalText(t);
  const error = failed && t.error ? ((t.errorCode && TOOL_ERROR_LABELS[t.errorCode]) ?? t.error) : null;
  return {
    key: `t-${t.id}`,
    at: t.createdAt,
    kind: t.exchangeId ? "exchange" : "tool",
    tone: failed ? "danger" : undefined,
    icon:
      t.outcome === "ok" ? (
        <Check className="size-3.5 text-ok" aria-hidden />
      ) : failed ? (
        <CircleAlert className="size-3.5 text-danger" aria-hidden />
      ) : t.outcome === "denied" || t.outcome === "aborted" ? (
        <Ban className="size-3.5 text-text-3" aria-hidden />
      ) : (
        <Wrench className="size-3.5 text-text-3" aria-hidden />
      ),
    title: (
      <>
        <span className="font-medium">{name}</span>
        <span className={failed ? "text-danger" : "text-text-2"}> · {OUTCOME_LABELS[t.outcome]}</span>
        {t.durationMs !== null && <span className="tabular text-text-3"> · {formatDuration(t.durationMs)}</span>}
      </>
    ),
    detail: (
      <>
        {args && <span className="block truncate text-text-3">{args}</span>}
        {approval && (
          <span className="flex items-center gap-1 text-text-2" data-testid="run-log-approval">
            <ShieldCheck className="size-3" aria-hidden />
            {approval}
          </span>
        )}
        {error && <span className="block text-danger [overflow-wrap:anywhere]">Fel: {error}</span>}
        {t.exchangeId && (
          <Link href={`/fraga/${t.exchangeId}`} className="inline-flex items-center gap-0.5 font-medium text-accent-text hover:underline">
            {t.tool === "hand_off" ? "Öppna överlämningen" : "Öppna frågan"}
            <ArrowUpRight className="size-3" aria-hidden />
          </Link>
        )}
      </>
    ),
  };
}

function timingEntry(t: RunTiming, i: number): LogEntry {
  const tools = (t.kind === "model" || t.kind === "research") && t.toolCalls > 0 ? ` och bad om ${t.toolCalls === 1 ? "ett verktyg" : `${t.toolCalls} verktyg`}` : "";
  return {
    key: `m-${i}`,
    at: t.at,
    kind: "model",
    icon: <Cpu className="size-3.5 text-text-3" aria-hidden />,
    title: (
      <>
        <span className="font-medium">{TIMING_LABELS[t.kind]}{t.part ? ` · del ${t.part}` : ""}</span>
        {tools}
        <span className="tabular text-text-3"> · {formatDuration(Math.round(t.ms))}</span>
      </>
    ),
    detail: (
      <span className="tabular block text-text-3">
        {[t.model, `${formatTokens(t.tokensIn)} in / ${formatTokens(t.tokensOut)} ut`, t.ttftMs !== null ? `första ordet efter ${formatDuration(Math.round(t.ttftMs))}` : null]
          .filter(Boolean)
          .join(" · ")}
      </span>
    ),
  };
}

/** Everything the run did, in order: the start, each model call, each tool call with its approval, the end. */
function RunLog({ run }: { run: Run }) {
  const [limit, setLimit] = useState(60);
  const detail = useRunDetail(run.id);
  if (detail.isPending) return <Spinner className="size-4 text-text-3" label="Laddar loggen" />;
  if (detail.error) {
    // Runs hold tool arguments: owner-only (U-04). Someone else's bot's run is a 404.
    const notOwn = detail.error instanceof ApiError && detail.error.status === 404;
    return (
      <p role={notOwn ? undefined : "alert"} className={`text-[13.5px] ${notOwn ? "text-text-3" : "text-danger"}`} data-testid="run-log-error">
        {notOwn ? "Loggen syns bara för botens ägare." : errorMessage(detail.error)}
      </p>
    );
  }
  const r = detail.data.run;
  const entries: LogEntry[] = [
    {
      key: "start",
      at: r.startedAt ?? r.createdAt,
      kind: "start",
      icon: <Clock className="size-3.5 text-text-3" aria-hidden />,
      title: <span className="font-medium">Startade</span>,
      detail: <span className="text-text-3">{RUN_TRIGGER_LABELS[r.trigger]}</span>,
    },
    ...(r.timings ?? []).map(timingEntry),
    ...detail.data.toolCalls.map(toolEntry),
  ];
  if (r.fallbackFromModelName) {
    // Not timed on its own: listed after the start, where it happened (the first model call).
    entries.push({
      key: "fallback",
      at: r.startedAt ?? r.createdAt,
      kind: "fallback",
      tone: "attention",
      icon: <RefreshCw className="size-3.5 text-attention" aria-hidden />,
      title: <span className="font-medium">Bytte till reservmodellen</span>,
      detail: (
        <span className="text-text-2">
          {r.fallbackFromModelName} svarade inte, så {r.modelName ?? "reservmodellen"} tog över.
        </span>
      ),
    });
  }
  if (r.endedAt) {
    const failed = r.status === "failed";
    entries.push({
      key: "end",
      at: r.endedAt,
      kind: "end",
      tone: failed ? "danger" : undefined,
      icon: failed ? <CircleAlert className="size-3.5 text-danger" aria-hidden /> : <Check className="size-3.5 text-ok" aria-hidden />,
      title: <span className="font-medium">{RUN_STATUS_LABELS[r.status]}</span>,
      detail: r.error ? <span className="text-danger">Fel: {r.error}</span> : undefined,
    });
  }
  // Stable: same time keeps the order above (start, model calls, tools, end).
  const sorted = entries.map((e, i) => ({ e, i })).sort((a, b) => (a.e.at === b.e.at ? a.i - b.i : a.e.at < b.e.at ? -1 : 1));
  const metrics = runMetrics(r.timings ?? [], detail.data.toolCalls);
  const maximum = Math.max(1, ...metrics.rows.map((row) => row.ms));
  return (
    <>
    {metrics.rows.length > 1 && <div className="space-y-2 rounded-xl border border-line p-3 text-[13px]" data-testid="run-metrics">
      <h4 className="font-medium">Var gick tiden?</h4>
      {metrics.rows.map((row) => <div key={row.label}>
        <div className="mb-1 flex flex-wrap items-baseline gap-1">
          <span>{row.label}</span><span className="tabular text-text-3">· {row.count} anrop</span>
          {row.errors > 0 && <span className="text-attention">· {row.errors} fel</span>}
          <span className="tabular ml-auto font-medium">{formatDuration(row.ms)}</span>
        </div>
        <div className="h-1 overflow-hidden rounded-full bg-surface-2">
          <div className="h-full rounded-full bg-accent" style={{ width: `${100 * row.ms / maximum}%` }} />
        </div>
      </div>)}
      {metrics.inputWithCacheData > 0 && <p className="tabular text-text-2">
        {Math.round(100 * metrics.cached / metrics.inputWithCacheData)} % återanvända indatatokens där modellen redovisar cache.
      </p>}
      <p className="text-[12px] text-text-3">Samtidiga anrop räknas en gång per rad. Rader kan överlappa, till exempel när en modell läser en sida.</p>
    </div>}
    <ol className="relative flex flex-col" data-testid="run-log">
      {sorted.slice(0, limit).map(({ e }, i) => (
        <li key={e.key} className="relative flex gap-3 pb-3 last:pb-0" data-testid="run-log-row" data-kind={e.kind}>
          {i < sorted.length - 1 && <span className="absolute top-6 bottom-0 left-[11px] w-px bg-line" aria-hidden />}
          <span className="relative flex size-6 shrink-0 items-center justify-center rounded-full bg-surface-2">{e.icon}</span>
          <div className="min-w-0 flex-1 pt-0.5 text-[13.5px]">
            <p className="flex flex-wrap items-baseline gap-x-2">
              <span className="min-w-0 flex-1">{e.title}</span>
              <time className="tabular shrink-0 text-[12.5px] text-text-3" dateTime={e.at} title={formatFull(e.at)}>
                {formatTime(e.at)}
              </time>
            </p>
            {e.detail && <div className="mt-0.5 flex flex-col gap-0.5 text-[13px]">{e.detail}</div>}
          </div>
        </li>
      ))}
    </ol>
    {limit < sorted.length && <button className="self-start rounded-lg bg-surface-2 px-3 py-2 text-sm hover:bg-surface-3" type="button"
      onClick={() => setLimit((n) => n + 60)}>Visa fler händelser ({sorted.length - limit} kvar)</button>}
    </>
  );
}

/**
 * "Visa info" in an answer's "…": what produced it (tier and why, model, tools, self-check), how long it took and
 * what it cost, and a log of everything the bot did on the way. The facts come with the thread; the log is the
 * run's own (GET /runs/:id, owner-only).
 */
export function RunInfoSheet({
  run,
  botName,
  steps,
  open,
  onOpenChange,
}: {
  run: Run;
  botName: string;
  /** The run's tool rows, questions to other bots and decided cards, as the chat used to show them. */
  steps?: StepItem[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const text = [tierModelText(run), skillText(run)].filter(Boolean).join(" · ");
  const took = runDuration(run);
  return (
    <SideSheet
      open={open}
      onOpenChange={onOpenChange}
      title="Om svaret"
      subtitle={`${botName} · ${formatFull(run.createdAt)}`}
      icon={<Info className="size-4 text-text-2" aria-hidden />}
      testId="run-info-sheet"
    >
      <div className="flex flex-col gap-6" data-testid="run-info" data-run-id={run.id} data-tier={run.answerTier ?? run.tier ?? undefined}>
        <section className="flex flex-col gap-2">
          <p className="text-[15px] font-semibold" data-testid="run-info-text">
            {text || "Ingen modell"}
            {run.toolLoading === "search" && <span data-testid="run-info-tool-search"> · {TOOL_SEARCH_TEXT}</span>}
          </p>
          <Marks run={run} />
        </section>
        <section className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Stat label="Tid" value={took === null ? "–" : formatDuration(took)} testId="run-info-duration" />
          <Stat label="Steg" value={run.steps} />
          <Stat label="Tokens in / ut" value={`${formatTokens(run.tokensIn)} / ${formatTokens(run.tokensOut)}`} />
          <Stat
            label={run.costEstimated ? "Kostnad (uppskattad)" : "Kostnad"}
            value={`${run.costEstimated ? "≈ " : ""}${formatUsd(run.costUsd)}`}
            testId="run-info-cost"
          />
        </section>
        <section className="flex flex-col gap-2">
          <h3 className="text-[13.5px] font-semibold">Så valdes modellen</h3>
          <div className="rounded-xl border border-line px-3.5 py-3">
            <RunFacts run={run} />
          </div>
        </section>
        {steps && steps.length > 0 && (
          <section className="flex flex-col gap-3" data-testid="run-info-steps">
            <h3 className="text-[13.5px] font-semibold">Steg på vägen</h3>
            <RunSteps items={steps} />
          </section>
        )}
        <section className="flex flex-col gap-3">
          <h3 className="text-[13.5px] font-semibold">Vad boten gjorde</h3>
          <RunLog run={run} />
        </section>
      </div>
    </SideSheet>
  );
}
