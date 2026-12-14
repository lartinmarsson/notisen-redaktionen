"use client";

import type { Bot, Exchange, ExchangeKind, Run } from "@redaktionen/shared";
import { ArrowUpRight, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { errorMessage } from "@/lib/api";
import { excerpt, formatDuration, formatTokens, formatUsd, formatWhen } from "@/lib/format";
import { ACTOR_LABELS, displayToolName, activityLabel, OUTCOME_LABELS, partyName, RUN_STATUS_LABELS, RUN_TRIGGER_LABELS } from "@/lib/labels";
import { useBotEvents, useBotExchanges, useMeId, useRunDetail, useRuns } from "@/lib/queries";
import { SlackRunPlace } from "../slack/slack-parts";
import { ExchangeStatusText } from "../exchanges/exchange-parts";
import { RunFacts, tierModelText, TOOL_SEARCH_TEXT } from "../proactive/run-info";
import { ImportantMark, ReviewLine } from "../review/review-parts";
import { CodeRun } from "../chat/code-run";
import { useSaveAsSkill } from "../skills/skill-parts";
import { useShell } from "../shell/shell-context";
import { Segmented } from "../ui/segmented";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";

function statusTone(run: Run) {
  const s = run.status;
  if (s === "failed") return "danger" as const;
  if (s === "waiting_approval") return run.waitingForExchangeId ? ("accent" as const) : ("attention" as const);
  if (s === "running" || s === "queued") return "accent" as const;
  return "neutral" as const;
}

function SaveAsSkillButton({ botId, runId }: { botId: string; runId: string }) {
  const save = useSaveAsSkill();
  return (
    <Button size="sm" className="self-start" disabled={save.busy} onClick={() => save.start(botId, runId)} data-testid="run-save-skill">
      Spara som färdighet
    </Button>
  );
}

function RunToolCalls({ runId }: { runId: string }) {
  const detail = useRunDetail(runId);
  if (detail.isPending) return <Spinner className="size-3.5 text-text-3" label="Laddar" />;
  if (detail.error) return <p className="text-xs text-danger">{errorMessage(detail.error)}</p>;
  const { run, toolCalls } = detail.data;
  return (
    <div className="flex flex-col gap-1.5">
      {run.error && <p className="text-xs text-danger">{run.error}</p>}
      <RunFacts run={run} withoutReview />
      {toolCalls.length === 0 ? (
        <p className="text-xs text-text-3">Inga verktyg användes.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {toolCalls.map((t) => (
            <li key={t.id} className="flex flex-wrap items-baseline gap-x-2 text-xs">
              <span className="font-medium">
                {displayToolName(t.tool, t.connectorId ? (t.connectorName ?? "App") : null)}
              </span>
              <span className={t.outcome === "error" || t.outcome === "refused" ? "text-danger" : "text-text-2"}>
                {OUTCOME_LABELS[t.outcome]}
              </span>
              {t.durationMs !== null && <span className="tabular text-text-3">{formatDuration(t.durationMs)}</span>}
              {t.tool === "run_code" ? (
                <div className="mt-1 w-full rounded-md border border-line bg-surface px-2.5 py-2">
                  <CodeRun toolCall={t} />
                </div>
              ) : (
                t.error && <span className="w-full text-text-3">{t.error}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="tabular text-xs text-text-3">{run.steps} steg</p>
      {run.status === "completed" && run.trigger !== "scan" && <SaveAsSkillButton botId={run.botId} runId={run.id} />}
      {run.exchangeId && (
        <Link href={`/fraga/${run.exchangeId}`} className="inline-flex items-center gap-0.5 text-xs font-medium text-accent-text hover:underline">
          Öppna frågan uppdraget svarade på
          <ArrowUpRight className="size-3" aria-hidden />
        </Link>
      )}
    </div>
  );
}

function RunRow({ run, focused = false }: { run: Run; focused?: boolean }) {
  const [open, setOpen] = useState(focused);
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (focused) {
      setOpen(true);
      ref.current?.scrollIntoView({ block: "nearest" });
    }
  }, [focused]);
  return (
    <li ref={ref} className={`py-2 ${focused ? "rounded-md bg-accent-soft/40" : ""}`} data-testid="run-row" data-run-id={run.id} data-status={run.status} data-focused={focused || undefined}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-start gap-2 rounded-md text-left hover:bg-surface-2"
      >
        <ChevronRight className={`mt-1 size-3 shrink-0 text-text-3 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-[13.5px]">{formatWhen(run.createdAt)}</span>
            <Badge tone={statusTone(run)}>
              {run.waitingForExchangeId ? (run.statusLine ?? "Väntar på en annan bot") : RUN_STATUS_LABELS[run.status]}
            </Badge>
            {run.trigger === "slack" ? (
              <Badge>
                <SlackRunPlace run={run} />
              </Badge>
            ) : (
              run.trigger !== "message" && <Badge>{RUN_TRIGGER_LABELS[run.trigger]}</Badge>
            )}
            {run.manual && run.trigger !== "message" && (
              <span className="text-[12.5px] text-text-3" data-testid="run-row-manual">
                Kört för hand
              </span>
            )}
            {run.important && <ImportantMark title="Svaret granskas av en annan modell" />}
            {run.skillName && (
              <Badge>
                <span data-testid="run-row-skill">
                  {run.skillName}
                  {run.skillVersion ? ` v${run.skillVersion}` : ""}
                </span>
              </Badge>
            )}
          </span>
          <span className="tabular mt-0.5 block text-xs text-text-3">
            {tierModelText(run) ?? "Ingen modell"}
            {run.fallbackFromModelName ? " (reserv)" : ""}
            {run.toolLoading === "search" ? ` · ${TOOL_SEARCH_TEXT}` : ""} · {formatTokens(run.tokensIn)} in / {formatTokens(run.tokensOut)} ut ·{" "}
            {run.costEstimated ? "≈ " : ""}
            {formatUsd(run.costUsd)}
            {run.costEstimated && <span title="Leverantören rapporterade inte förbrukningen"> (uppskattad)</span>}
          </span>
        </span>
      </button>
      {run.review && (
        <div className="ml-5">
          <ReviewLine run={run} />
        </div>
      )}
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
        <p className="text-[13.5px] text-text-3">Inga händelser ännu.</p>
      ) : (
        <ol className="flex flex-col">
          {all.map((e) => (
            <li key={e.id} data-testid="event-row" className="flex items-baseline gap-3 border-b border-line py-1.5 text-[13px] last:border-0">
              <span className="tabular w-24 shrink-0 text-text-3">{formatWhen(e.createdAt)}</span>
              <span className="min-w-0 flex-1" data-testid="event-label" data-type={e.type}>
                {activityLabel(e)}
              </span>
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

/** Questions and hand-overs between this bot and others (GET /bots/:id/exchanges), kept apart. */
function Exchanges({ bot }: { bot: Bot }) {
  const [kind, setKind] = useState<ExchangeKind>("ask");
  const [direction, setDirection] = useState<"outgoing" | "incoming">("outgoing");
  const meId = useMeId();
  const query = useBotExchanges(bot.id, direction, kind);
  const list = query.data?.pages.flatMap((p) => p.exchanges) ?? [];
  const handoff = kind === "handoff";
  const title = (x: Exchange) =>
    handoff
      ? direction === "outgoing"
        ? `Lämnade över till ${partyName(x.target, meId)}`
        : `Överlämning från ${partyName(x.asker, meId)}`
      : direction === "outgoing"
        ? `Frågade ${partyName(x.target, meId)}`
        : `Fråga från ${partyName(x.asker, meId)}`;
  const empty = handoff
    ? direction === "outgoing"
      ? `${bot.name} har inte lämnat över något till en annan bot än.`
      : `Ingen bot har lämnat över något till ${bot.name} än.`
    : direction === "outgoing"
      ? `${bot.name} har inte frågat någon annan bot än.`
      : `Ingen bot har frågat ${bot.name} än.`;
  return (
    <section>
      <h3 className="mb-2 text-[13.5px] font-semibold">Mellan bots</h3>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <Segmented
          label="Typ"
          value={kind}
          onChange={setKind}
          options={[
            { value: "ask", label: "Frågor" },
            { value: "handoff", label: "Överlämningar" },
          ]}
          testId="exchange-kind"
        />
        <Segmented
          label="Riktning"
          value={direction}
          onChange={setDirection}
          options={[
            { value: "outgoing", label: handoff ? "Lämnade över" : "Frågade andra" },
            { value: "incoming", label: handoff ? "Tog emot" : "Fick frågor" },
          ]}
          testId="exchange-direction"
        />
      </div>
      {query.isPending ? (
        <Spinner className="size-4 text-text-3" label={handoff ? "Laddar överlämningar" : "Laddar frågor"} />
      ) : query.error ? (
        <p role="alert" className="text-sm text-danger">{errorMessage(query.error)}</p>
      ) : list.length === 0 ? (
        <p className="text-[13.5px] text-text-3">{empty}</p>
      ) : (
        <ul className="divide-y divide-line" data-testid="exchange-log">
          {list.map((x) => (
            <li key={x.id} data-testid="exchange-log-row" data-direction={direction} data-kind={x.kind} data-status={x.status}>
              <Link href={`/fraga/${x.id}`} className="flex flex-col gap-0.5 rounded-md py-2 hover:bg-surface-2">
                <span className="flex flex-wrap items-center gap-x-2 text-[13.5px]">
                  <span className="font-medium">{title(x)}</span>
                  <ExchangeStatusText status={x.status} kind={x.kind} delivery={x.handoffDelivery} className="text-xs" />
                  <span className="ml-auto text-xs text-text-3">{formatWhen(x.createdAt)}</span>
                </span>
                <span className="truncate text-xs text-text-3">{excerpt(x.question, 120)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {query.hasNextPage && (
        <Button size="sm" className="mt-2" onClick={() => void query.fetchNextPage()} disabled={query.isFetchingNextPage}>
          {handoff ? "Visa äldre överlämningar" : "Visa äldre frågor"}
        </Button>
      )}
    </section>
  );
}

/** A run linked from a routine's or trigger's history that is not among the latest runs. */
function FocusedRun({ runId }: { runId: string }) {
  const detail = useRunDetail(runId);
  if (detail.isPending) return <Spinner className="size-4 text-text-3" label="Laddar uppdraget" />;
  if (detail.error) return <p role="alert" className="text-sm text-danger">{errorMessage(detail.error)}</p>;
  return (
    <ul className="rounded-md border border-line" data-testid="focused-run">
      <RunRow run={detail.data.run} focused />
    </ul>
  );
}

export function LogTab({ bot }: { bot: Bot }) {
  const runs = useRuns(bot.id);
  const { focusRunId } = useShell();
  const listed = focusRunId !== null && (runs.data ?? []).some((r) => r.id === focusRunId);
  return (
    <div className="flex flex-col gap-6">
      {focusRunId && runs.isSuccess && !listed && <FocusedRun runId={focusRunId} />}
      <section>
        <h3 className="mb-1 text-[13.5px] font-semibold">Uppdrag</h3>
        {runs.isPending ? (
          <Spinner className="size-4 text-text-3" label="Laddar uppdrag" />
        ) : runs.error ? (
          <p role="alert" className="text-sm text-danger">{errorMessage(runs.error)}</p>
        ) : runs.data.length === 0 ? (
          <p className="text-[13.5px] text-text-3">Inga uppdrag ännu.</p>
        ) : (
          <ul className="divide-y divide-line" data-testid="runs">
            {runs.data.map((r) => (
              <RunRow key={r.id} run={r} focused={r.id === focusRunId} />
            ))}
          </ul>
        )}
      </section>
      <Exchanges bot={bot} />
      <section>
        <h3 className="mb-1 text-[13.5px] font-semibold">Händelselogg</h3>
        <EventLog bot={bot} />
      </section>
    </div>
  );
}
