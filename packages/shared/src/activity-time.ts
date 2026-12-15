/** Wall time of a union of half-open intervals. Clamp to the observed run, e.g. for cancelled cards. */
export function coveredMs(spans: readonly (readonly [number, number])[], from = -Infinity, to = Infinity): number {
  let total = 0;
  let end = from;
  const sorted = spans.filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b > a)
    .sort(([a], [b]) => a - b);
  for (const [a, b] of sorted) {
    if (a >= to) break;
    total += Math.max(0, Math.min(b, to) - Math.max(end, a));
    end = Math.max(end, b);
  }
  return total;
}
