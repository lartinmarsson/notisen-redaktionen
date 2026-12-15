import { coveredMs, type RunDetailResponse, type RunTiming, type ToolCall } from "@redaktionen/shared";

type Span = [number, number];
export { coveredMs };

function peak(spans: Span[]): number {
  // Ends sort before starts. Two adjacent calls do not overlap.
  const events = spans.flatMap(([a, b]) => b > a ? [[a, 1], [b, -1]] as Span[] : []);
  events.sort(([at, d], [other, delta]) => at - other || d - delta);
  let live = 0, max = 0;
  for (const [, delta] of events) max = Math.max(max, live += delta);
  return max;
}

export function elapsedTimes({ run, approvalTimes }: RunDetailResponse, now: number) {
  if (!run.startedAt) return null;
  const start = Date.parse(run.startedAt);
  const end = run.endedAt ? Date.parse(run.endedAt) : now;
  const total = Math.max(0, end - start);
  const waiting = approvalTimes && coveredMs(approvalTimes.map((w): Span => [
    Date.parse(w.createdAt), w.decidedAt ? Date.parse(w.decidedAt) : end,
  ]), start, end);
  return { total, waiting, active: waiting == null ? null : total - waiting };
}

export function runMetrics(timings: RunTiming[], calls: ToolCall[]) {
  const groups = new Map<string, { spans: Span[]; count: number; errors: number; refused: number }>();
  const add = (name: string, span: Span | null, outcome?: ToolCall["outcome"]) => {
    const group = groups.get(name) ?? { spans: [], count: 0, errors: 0, refused: 0 };
    if (span) group.spans.push(span);
    group.count++;
    if (outcome === "error") group.errors++;
    if (outcome === "refused" || outcome === "denied") group.refused++;
    groups.set(name, group);
  };
  const delegates = calls.filter((c) => c.tool === "delegate_research").sort((a,b) => a.createdAt.localeCompare(b.createdAt));
  const parts = new Map<string, { start: number; end: number; calls: number; model: string | null }>();
  let inputWithCacheData = 0, cached = 0, readInput = 0, aiCalls = 0;
  for (const t of timings) {
    // Background memory extraction can run minutes after an answer.
    if (t.kind === "memory") continue;
    aiCalls++;
    const start = Date.parse(t.at);
    const kind = t.kind === "model" ? "Huvudmodell" : t.kind === "research" ? "Deluppgifter" :
      t.kind === "read" ? "Läsmodell" : "Övriga modellsteg";
    add(kind, [start, start + t.ms]);
    if (t.kind === "research" && t.part) {
      // Part numbers restart at 1 for every delegation.
      const round = delegates.findLastIndex((d) => Date.parse(d.createdAt) <= start);
      const key = delegates.length > 1 && round >= 0 ? "Omgång " + (round + 1) + " · del " + t.part : "Del " + t.part;
      const p = parts.get(key) ?? { start, end: start, calls: 0, model: t.model };
      p.start = Math.min(start, p.start);
      p.end = Math.max(start + t.ms, p.end);
      p.calls++;
      if (p.model !== t.model) p.model = null;
      parts.set(key, p);
    }
    if (t.cachedIn != null) {
      inputWithCacheData += t.tokensIn;
      const reused = Math.max(0, Math.min(t.tokensIn, t.cachedIn));
      cached += reused;
      if (t.kind === "read") readInput += t.tokensIn - reused;
    }
  }
  const web: Span[] = [];
  let webOk = 0, webErrors = 0, refused = 0;
  for (const c of calls) {
    if (c.tool === "delegate_research") continue;
    const search = c.tool === "web_search";
    const fetch = c.tool === "web_fetch";
    const name = c.connectorId ? "Kopplingar" : search ? "Webbsökning" : fetch ? "Sidinläsning" : "Övriga verktyg";
    // createdAt includes approval wait. Only compare actual, finished executions.
    const end = c.finishedAt && Date.parse(c.finishedAt);
    const span: Span | null = end && c.durationMs != null ? [end - c.durationMs, end] : null;
    add(name, span, c.outcome);
    if (!c.connectorId && (search || fetch)) {
      if (span) web.push(span);
      if (c.outcome === "ok") webOk++;
      if (c.outcome === "error") webErrors++;
      if (c.outcome === "refused" || c.outcome === "denied") refused++;
    }
  }
  const rows = [...groups].map(([label, g]) => ({
    label, count: g.count, errors: g.errors, refused: g.refused, ms: coveredMs(g.spans),
  })).sort((a, b) => b.ms - a.ms);
  const research = [...parts].map(([label, p]) => ({ label, calls: p.calls, ms: p.end - p.start, model: p.model }))
    .sort((a, b) => b.ms - a.ms);
  return { rows, cached, inputWithCacheData, readInput, aiCalls, webOk, webErrors, refused, peak: peak(web), research };
}
