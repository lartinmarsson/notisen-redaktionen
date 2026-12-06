"use client";

import type { Bot, Run } from "@redaktionen/shared";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { errorMessage } from "@/lib/api";
import { formatDuration, formatTokens, formatUsd, formatWhen } from "@/lib/format";
import { ACTOR_LABELS, displayToolName, eventLabel, OUTCOME_LABELS, RUN_STATUS_LABELS } from "@/lib/labels";
import { useBotEvents, useConnectors, useRunDetail, useRuns } from "@/lib/queries";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";

function statusTone(s: Run["status"]) {
  if (s === "failed") return "danger" as const;
  if (s === "waiting_approval") return "attention" as const;
  if (s === "running" || s === "queued") return "accent" as const;
  return "neutral" as const;
}

function RunToolCalls({ runId }: { runId: string }) {
  const detail = useRunDetail(runId);
  const connectors = useConnectors();
  if (detail.isPending) return <Spinner className="size-3.5 text-text-3" label="Laddar" />;
  if (detail.error) return <p className="text-xs text-danger">{errorMessage(detail.error)}</p>;
  const { run, toolCalls } = detail.data;
  return (
    <div className="flex flex-col gap-1.5">
      {run.error && <p className="text-xs text-danger">{run.error}</p>}
      {toolCalls.length === 0 ? (
        <p className="text-xs text-text-3">Inga verktyg användes.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {toolCalls.map((t) => (
            <li key={t.id} className="flex flex-wrap items-baseline gap-x-2 text-xs">
              <span className="font-medium">
                {displayToolName(t.tool, t.connectorId ? (connectors.data?.find((c) => c.id === t.connectorId)?.name ?? "App") : null)}
              </span>
              <span className={t.outcome === "error" || t.outcome === "refused" ? "text-danger" : "text-text-2"}>
                {OUTCOME_LABELS[t.outcome]}
              </span>
              {t.durationMs !== null && <span className="tabular text-text-3">{formatDuration(t.durationMs)}</span>}
              {t.error && <span className="w-full text-text-3">{t.error}</span>}
            </li>
          ))}
        </ul>
      )}
      <p className="tabular text-xs text-text-3">{run.steps} steg</p>
    </div>
  );
}

function RunRow({ run }: { run: Run }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="py-2" data-testid="run-row" data-status={run.status}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-start gap-2 rounded-md text-left hover:bg-surface-2"
      >
        <ChevronRight className={`mt-1 size-3 shrink-0 text-text-3 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-[13px]">{formatWhen(run.createdAt)}</span>
            <Badge tone={statusTone(run.status)}>{RUN_STATUS_LABELS[run.status]}</Badge>
          </span>
          <span className="tabular mt-0.5 block text-xs text-text-3">
            {run.modelName ?? "Ingen modell"} · {formatTokens(run.tokensIn)} in / {formatTokens(run.tokensOut)} ut ·{" "}
            {run.costEstimated ? "≈ " : ""}
            {formatUsd(run.costUsd)}
            {run.costEstimated && <span title="Leverantören rapporterade inte förbrukningen"> (uppskattad)</span>}
          </span>
        </span>
      </button>
      {open && (
        <div className="mt-2 ml-5 rounded-md border border-line bg-surface-2 px-3 py-2">
          <RunToolCalls runId={run.id} />
        </div>
      )}
    </li>
  );
}

function EventLog({ bot }: { bot: Bot }) {
  const events = useBotEvents(bot.id);
  if (events.isPending) return <Spinner className="size-4 text-text-3" label="Laddar händelser" />;
  if (events.error) return <p role="alert" className="text-sm text-danger">{errorMessage(events.error)}</p>;
  const all = events.data.pages.flatMap((p) => p.events);
  return (
    <>
      {all.length === 0 ? (
        <p className="text-[13px] text-text-3">Inga händelser ännu.</p>
      ) : (
        <ol className="flex flex-col">
          {all.map((e) => (
            <li key={e.id} data-testid="event-row" className="flex items-baseline gap-3 border-b border-line py-1.5 text-[12.5px] last:border-0">
              <span className="tabular w-24 shrink-0 text-text-3">{formatWhen(e.createdAt)}</span>
              <span className="min-w-0 flex-1">{eventLabel(e.type)}</span>
              <span className="shrink-0 text-text-3">{ACTOR_LABELS[e.actorType]}</span>
            </li>
          ))}
        </ol>
      )}
      {events.hasNextPage && (
        <Button size="sm" className="mt-2" onClick={() => void events.fetchNextPage()} disabled={events.isFetchingNextPage}>
          Visa äldre händelser
        </Button>
      )}
    </>
  );
}

export function LogTab({ bot }: { bot: Bot }) {
  const runs = useRuns(bot.id);
  return (
    <div className="flex flex-col gap-6">
      <section>
        <h3 className="mb-1 text-[13px] font-semibold">Uppdrag</h3>
        {runs.isPending ? (
          <Spinner className="size-4 text-text-3" label="Laddar uppdrag" />
        ) : runs.error ? (
          <p role="alert" className="text-sm text-danger">{errorMessage(runs.error)}</p>
        ) : runs.data.length === 0 ? (
          <p className="text-[13px] text-text-3">Inga uppdrag ännu.</p>
        ) : (
          <ul className="divide-y divide-line" data-testid="runs">
            {runs.data.map((r) => (
              <RunRow key={r.id} run={r} />
            ))}
          </ul>
        )}
      </section>
      <section>
        <h3 className="mb-1 text-[13px] font-semibold">Händelselogg</h3>
        <EventLog bot={bot} />
      </section>
    </div>
  );
}
