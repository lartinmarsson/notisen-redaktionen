"use client";

import type { Bot, BotMetrics, MetricFigures } from "@redaktionen/shared";
import { Gauge } from "lucide-react";
import { useState } from "react";
import { errorMessage } from "@/lib/api";
import { formatElapsed, formatTokens, formatUsd } from "@/lib/format";
import { useMetrics } from "@/lib/improvement-queries";
import { Segmented } from "../ui/segmented";
import { SideSheet } from "../ui/side-sheet";
import { Spinner } from "../ui/spinner";

/**
 * Mätetal (L-07): how the bot is doing, as a few numbers. The strip shows three for the last 7 days:
 * answers that needed no correction (quality), förslag accepted (whether its own ideas help) and cost
 * per task (what it costs). "Visa mer" opens 7/30/90 days with the parts and thin bars per week.
 */

const pct = (share: number | null) => (share === null ? "–" : `${Math.round(share * 100)} %`);

type Figure = { key: string; label: string; value: string; detail: string; title: string };

function figures(m: MetricFigures): Figure[] {
  return [
    {
      key: "runs",
      label: "Utan rättning",
      value: pct(m.runs.share),
      detail: m.runs.counted === 0 ? "Inga uppdrag" : `${m.runs.withoutCorrection} av ${m.runs.counted} uppdrag`,
      title: "Andel svar utan tumme ner, rättning eller anmärkning. Siffran visar hur svaren granskades. Verktygsstopp och misslyckade uppdrag visas separat.",
    },
    {
      key: "suggestions",
      label: "Förslag godtagna",
      value: pct(m.suggestions.share),
      detail: m.suggestions.decided === 0 ? "Inga besvarade" : `${m.suggestions.accepted} av ${m.suggestions.decided} besvarade`,
      title: "Förslag från boten som du har besvarat, och hur många av dem du godtog.",
    },
    {
      key: "cost",
      label: "Per uppdrag",
      value: m.cost.perRunUsd === null ? "–" : formatUsd(m.cost.perRunUsd),
      detail: `${formatUsd(m.cost.totalUsd)} totalt`,
      title: "Allt boten kört under perioden, delat med antalet körningar.",
    },
  ];
}

function FigureGrid({ m, testId }: { m: MetricFigures; testId: string }) {
  return (
    <>
    <dl className="grid grid-cols-3 divide-x divide-line rounded-lg border border-line" data-testid={testId}>
      {figures(m).map((f) => (
        <div key={f.key} className="flex min-w-0 flex-col gap-0.5 px-3 py-2" title={f.title} data-testid="metric" data-metric={f.key}>
          <dt className="truncate text-[12px] text-text-3">{f.label}</dt>
          <dd className="tabular text-[17px] leading-tight font-semibold" data-testid="metric-value">
            {f.value}
          </dd>
          <dd className="tabular truncate text-[12px] text-text-3" data-testid="metric-detail">
            {f.detail}
          </dd>
        </div>
      ))}
    </dl>
    {(!!m.runs.failed || !!m.runs.withRefusal) && (
      <p className="text-xs text-text-2" title="Ett uppdrag kan ha ett nekat steg och ändå slutföras. Varje uppdrag räknas högst en gång per grupp.">
        {m.runs.failed ?? 0} misslyckade uppdrag · {m.runs.withRefusal ?? 0} med nekat steg
      </p>
    )}
    </>
  );
}

/** Översikt: the strip for the last 7 days, and "Visa mer". */
export function MetricsStrip({ bot }: { bot: Bot }) {
  const metrics = useMetrics(bot.id, 7);
  const [open, setOpen] = useState(false);
  return (
    <section className="flex flex-col gap-1.5" data-testid="overview-metrics">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-[12.5px] font-semibold tracking-wide text-text-3 uppercase">Senaste 7 dagarna</h3>
        <button type="button" className="text-[13px] font-medium text-accent-text hover:underline" onClick={() => setOpen(true)} data-testid="metrics-more">
          Visa mer
        </button>
      </div>
      {metrics.isPending ? (
        <p className="text-[13.5px] text-text-3">Laddar …</p>
      ) : metrics.error ? (
        <p role="alert" className="text-[13.5px] text-danger">
          {errorMessage(metrics.error)}
        </p>
      ) : (
        <FigureGrid m={metrics.data} testId="metrics-strip" />
      )}
      <SideSheet open={open} onOpenChange={setOpen} title="Mätetal" subtitle={bot.name} icon={<Gauge className="size-4 text-text-2" aria-hidden />} testId="metrics-sheet">
        {open && <MetricsDetail bot={bot} />}
      </SideSheet>
    </section>
  );
}

const PERIODS = [
  { value: "7", label: "7 dagar" },
  { value: "30", label: "30 dagar" },
  { value: "90", label: "90 dagar" },
] as const;

function MetricsDetail({ bot }: { bot: Bot }) {
  const [days, setDays] = useState<7 | 30 | 90>(7);
  const metrics = useMetrics(bot.id, days);
  return (
    <div className="flex flex-col gap-5">
      <Segmented
        label="Period"
        value={String(days) as "7" | "30" | "90"}
        options={[...PERIODS]}
        onChange={(v) => setDays(Number(v) as 7 | 30 | 90)}
        testId="metrics-period"
        className="self-start"
      />
      {metrics.isPending ? (
        <Spinner className="size-4 text-text-3" label="Laddar" />
      ) : metrics.error ? (
        <p role="alert" className="text-[13.5px] text-danger">
          {errorMessage(metrics.error)}
        </p>
      ) : (
        <MetricsBody m={metrics.data} />
      )}
    </div>
  );
}

function MetricsBody({ m }: { m: BotMetrics }) {
  const r = m.runs;
  const parts = [
    { label: "Tumme ner", n: r.thumbsDown },
    { label: "Rättade vid självgranskning", n: r.selfCheckCorrected },
    { label: "Anmärkningar vid granskning", n: r.reviewRemarks },
    { label: "Stoppade av dig", n: r.stoppedByOwner },
  ];
  const maxCost = Math.max(0, ...m.weeks.map((w) => w.cost.totalUsd));
  return (
    <div className="flex flex-col gap-5" data-testid="metrics-body" data-days={m.days}>
      <FigureGrid m={m} testId="metrics-figures" />
      {m.performance && <PerformanceSummary p={m.performance} />}
      <section className="flex flex-col gap-1.5">
        <h4 className="text-[13.5px] font-semibold">Det som räknades som rättning</h4>
        <ul className="grid grid-cols-2 gap-x-4 gap-y-1 text-[13.5px]" data-testid="metrics-parts">
          {parts.map((p) => (
            <li key={p.label} className="flex justify-between gap-2">
              <span className="text-text-2">{p.label}</span>
              <span className="tabular font-medium">{p.n}</span>
            </li>
          ))}
        </ul>
      </section>
      {m.weeks.length > 0 && (
        <section className="flex flex-col gap-1.5">
          <h4 className="text-[13.5px] font-semibold">Per vecka</h4>
          <table className="w-full text-[13px]" data-testid="metrics-weeks">
            <thead>
              <tr className="text-left text-[12px] text-text-3">
                <th className="py-1 font-medium">Vecka från</th>
                <th className="py-1 font-medium">Utan rättning</th>
                <th className="py-1 font-medium">Kostnad</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {m.weeks.map((w) => (
                <tr key={w.weekStart} data-testid="metrics-week">
                  <td className="tabular py-1.5 pr-2 whitespace-nowrap">{w.weekStart}</td>
                  <td className="py-1.5 pr-3">
                    <Bar share={w.runs.share} text={w.runs.counted ? `${pct(w.runs.share)} av ${w.runs.counted}` : "–"} />
                  </td>
                  <td className="py-1.5">
                    <Bar share={maxCost > 0 ? w.cost.totalUsd / maxCost : 0} text={formatUsd(w.cost.totalUsd)} muted />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      <p className="text-xs text-text-3">Räknar botens egna uppdrag som blev klara eller stoppades av dig. Genomsökningar, veckoreflektioner och morgonbriefer räknas bara i kostnaden.</p>
    </div>
  );
}

function PerformanceSummary({ p }: { p: NonNullable<BotMetrics["performance"]> }) {
  const share = p.totalMs > 0 ? Math.round(100 * p.approvalMs / p.totalMs) : 0;
  return (
    <section className="space-y-3 rounded-xl border border-line p-3.5 text-[13px]" data-testid="bot-performance">
      <h4 className="font-semibold">Prestanda · {p.completed} slutförda uppdrag</h4>
      <dl className="grid grid-cols-2 gap-3">
        <div><dt className="text-text-2">Mediantid</dt><dd className="tabular font-medium">{formatElapsed(p.medianMs)}</dd></div>
        <div><dt className="text-text-2">90 % klara inom</dt><dd className="tabular font-medium">{formatElapsed(p.p90Ms)}</dd></div>
        <div><dt className="text-text-2">Väntan på beslut</dt><dd className="tabular font-medium">{formatElapsed(p.approvalMs)} · {share} %</dd></div>
        <div><dt className="text-text-2">Tokens per uppdrag</dt>
          <dd className="tabular font-medium">{formatTokens(Math.round((p.tokensIn + p.tokensOut) / p.completed))}</dd></div>
      </dl>
      <p className="text-xs text-text-3">Tiderna inkluderar väntan på {p.approvals} beslut. Tokens avser indata och svar, inklusive återanvänd indata.</p>
    </section>
  );
}

/** A thin bar with its number: no chart library. */
function Bar({ share, text, muted = false }: { share: number | null; text: string; muted?: boolean }) {
  return (
    <span className="flex items-center gap-2">
      <span className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-surface-3" aria-hidden>
        <span className={`block h-full rounded-full ${muted ? "bg-text-3/60" : "bg-accent"}`} style={{ width: `${Math.round((share ?? 0) * 100)}%` }} />
      </span>
      <span className="tabular text-text-2">{text}</span>
    </span>
  );
}
