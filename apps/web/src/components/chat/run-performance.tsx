"use client";

import type { RunDetailResponse } from "@redaktionen/shared";
import { useEffect, useMemo, useState } from "react";
import { formatElapsed, formatTokens } from "@/lib/format";
import { elapsedTimes, runMetrics } from "@/lib/run-metrics";

function Bar({ amount, max }: { amount: number; max: number }) {
  return (
    <div aria-hidden className="h-1 overflow-hidden rounded-full bg-surface-3">
      <div className="h-full rounded-full bg-accent" style={{ width: (100 * amount / Math.max(max, 1)) + "%" }} />
    </div>
  );
}

function Times({ data }: { data: RunDetailResponse }) {
  const running = !!data.run.startedAt && !data.run.endedAt;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [running]);
  const time = elapsedTimes(data, now);
  if (!time || time.waiting == null || time.active == null) return null;
  const percent = time.total ? Math.round(time.waiting * 100 / time.total) : 0;
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">{running ? "Tid hittills" : "Tidsfördelning"}</h3>
        <span className="tabular font-medium">{formatElapsed(time.total)}</span>
      </div>
      <div className="flex h-2 overflow-hidden rounded-full bg-accent" aria-hidden>
        <span className="ml-auto bg-attention" style={{ width: percent + "%" }} />
      </div>
      <dl className="flex flex-wrap justify-between gap-2 text-[12.5px]">
        <div><dt className="text-text-2">Övrig tid</dt>
          <dd className="tabular font-semibold" data-testid="run-active-time">{formatElapsed(time.active)}</dd></div>
        <div><dt className="text-text-2">Väntan på beslut</dt>
          <dd className="tabular font-semibold" data-testid="run-wait">{formatElapsed(time.waiting)} · {percent} %</dd></div>
      </dl>
      {data.approvalTimes?.length ? <p className="text-xs text-text-3">
        {data.approvalTimes.length === 1 ? "1 förfrågan" : data.approvalTimes.length + " förfrågningar"} om godkännande.
        {data.run.status === "waiting_approval" && !data.run.waitingForExchangeId && " Väntar på ett beslut nu."}
      </p> : null}
    </div>
  );
}

export function RunPerformance({ data }: { data: RunDetailResponse }) {
  const { run, toolCalls } = data;
  const m = useMemo(() => runMetrics(run.timings ?? [], toolCalls), [run.timings, toolCalls]);
  const totalFresh = m.inputWithCacheData - m.cached;
  const web = m.webOk + m.webErrors + m.refused;
  const longest = m.research[0];
  return (
    <section className="space-y-3 rounded-xl border border-line p-3.5 text-[13px]" data-testid="run-performance">
      <Times data={data} />
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-text-2">
        {m.aiCalls > 0 && <span>{m.aiCalls} AI-anrop</span>}
        {web > 0 && <span>{m.webOk} lyckade webbanrop</span>}
        {m.peak > 1 && <span>Upp till {m.peak} samtidigt</span>}
        {m.webErrors > 0 && <span className="text-attention">{m.webErrors} webbfel</span>}
        {m.refused > 0 && <span>{m.refused} nekade webbanrop</span>}
      </div>
      {longest && (
        <div className="space-y-2 border-t border-line pt-3" data-testid="research-parts">
          <h4 className="font-medium">Research i parallella delar</h4>
          {m.research.map((p) => <div key={p.label}>
            <div className="mb-1 flex flex-wrap items-baseline gap-1">
              <span>{p.label}</span>
              <span className="text-text-3">· {p.calls} AI-anrop{p.model ? " · " + p.model : ""}</span>
              <span className="tabular ml-auto font-medium">{formatElapsed(p.ms)}</span>
            </div>
            <Bar amount={p.ms} max={longest.ms} />
          </div>)}
          <p className="text-xs text-text-3">Från första till senast avslutade AI-anrop i varje del, inklusive tiden mellan anropen.</p>
        </div>
      )}
      {m.inputWithCacheData > 0 && (
        <div className="space-y-1 border-t border-line pt-3 text-text-2" data-testid="run-tokens">
          <p><strong className="text-text">{Math.round(100 * m.cached / m.inputWithCacheData)} %</strong> återanvända indatatokens där modellen redovisar cache.</p>
          <p className="tabular text-xs">{formatTokens(m.cached)} återanvända · {formatTokens(totalFresh)} nya</p>
          {m.readInput > 0 && <p>Läsmodellen stod för {Math.round(100 * m.readInput / totalFresh)} % av de nya indatatokensen.</p>}
        </div>
      )}
      {m.rows.length > 0 && <details className="border-t border-line pt-2" data-testid="run-metrics">
        <summary className="cursor-pointer py-1 font-medium">Tid per modell och verktygstyp</summary>
        <div className="space-y-2 pt-2">
          {m.rows.map((row) => <div key={row.label}>
            <div className="mb-1 flex flex-wrap items-baseline gap-1">
              <span>{row.label}</span><span className="tabular text-text-3">· {row.count} anrop</span>
              {row.errors > 0 && <span className="text-attention">· {row.errors} fel</span>}
              {row.refused > 0 && <span>· {row.refused} nekade</span>}
              <span className="tabular ml-auto font-medium">{formatElapsed(row.ms)}</span>
            </div>
            <Bar amount={row.ms} max={m.rows[0]!.ms} />
          </div>)}
          <p className="text-xs text-text-3">Samtidiga anrop räknas en gång per rad. Tiderna kan överlappa mellan rader. Bakgrundsminne ingår inte.</p>
        </div>
      </details>}
    </section>
  );
}
