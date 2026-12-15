import type { RunTiming, ToolCall } from "@redaktionen/shared";

type Span = [number, number];
export function coveredMs(spans: Span[]): number {
  let total = 0;
  let end = -Infinity;
  for (const [a, b] of spans.filter(([a,b]) => Number.isFinite(a) && b >= a).sort((a, b) => a[0] - b[0])) {
    total += Math.max(0, b - Math.max(end, a));
    end = Math.max(end, b);
  }
  return total;
}

export function runMetrics(timings: RunTiming[], calls: ToolCall[]) {
  const groups = new Map<string, { spans: Span[]; count: number; errors: number }>();
  const add = (name: string, span: Span | null, error = false) => {
    const group = groups.get(name) ?? { spans: [], count: 0, errors: 0 };
    if (span) group.spans.push(span);
    group.count++;
    if (error) group.errors++;
    groups.set(name, group);
  };
  let inputWithCacheData = 0;
  let cached = 0;
  for (const t of timings) {
    const start = Date.parse(t.at);
    const kind = t.kind === "model" ? "Huvudmodell" : t.kind === "research" ? "Deluppgifter" :
      t.kind === "read" ? "Läsmodell" : "Övriga modellsteg";
    add(kind, [start, start + t.ms]);
    if (t.cachedIn !== null) {
      inputWithCacheData += t.tokensIn;
      cached += Math.min(t.tokensIn, t.cachedIn);
    }
  }
  for (const c of calls) {
    if (c.tool === "delegate_research") continue; // the wrapper around other tool and model calls
    const name = c.connectorId ? "Kopplingar" : c.tool === "web_search" ? "Webbsökning" :
      c.tool === "web_fetch" ? "Sidinläsning" : "Övriga verktyg";
    // Use measured execution time, not time spent waiting for approval.
    const end = c.finishedAt && Date.parse(c.finishedAt);
    add(name, end && c.durationMs !== null ? [end - c.durationMs, end] : null, c.outcome === "error");
  }
  const rows = [...groups].map(([label, g]) => ({ label, count: g.count, errors: g.errors, ms: coveredMs(g.spans) }))
    .sort((a, b) => b.ms - a.ms);
  return { rows, cached, inputWithCacheData };
}
