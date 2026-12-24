import { describe, expect, it } from "vitest";
import { modelDelayPlan, ROUTINE_DELAY, temporaryModelError } from "../src/automation/routine-recovery.js";
import { ProviderError } from "../src/providers/types.js";

const minute = 60_000;
const day = 1440 * minute;
const anchor = new Date("2026-03-23T08:00:00Z");
const at = (minutes: number) => new Date(anchor.getTime() + minutes * minute);
const everyFive = { kind: "interval", minutes: 5 } as const;
const network = temporaryModelError(new ProviderError("network", "SECRET"))!;
const prior = { statusLine: ROUTINE_DELAY, error: "Fördröjd" };

describe("temporary model failures", () => {
  it.each([408, 429, 500, 502, 503, 504])("recognizes HTTP %i by type and status only", status => {
    const delay = temporaryModelError(new ProviderError("http", "SECRET", "", status, 43_000));
    expect(delay?.waitMs).toBe(43_000);
    expect(delay?.reason).toContain(String(status));
    expect(delay?.reason).not.toContain("SECRET");
  });

  it("allows network failures and stream interruption but keeps unclassified, invalid and auth failures visible", () => {
    expect(network.reason).not.toContain("SECRET");
    expect(temporaryModelError(new ProviderError("stream_cut", "SECRET", "partial"))).toBeDefined();
    for (const e of [
      new Error("HTTP 429"), { kind: "http", status: 429 }, new ProviderError("aborted", "HTTP 503"),
      new ProviderError("auth", "HTTP 429", "", 401), new ProviderError("bad_response", "HTTP 429"),
      new ProviderError("http", "HTTP 429", "", 403), new ProviderError("stream_error", "HTTP 503"),
      new ProviderError("http", "limit", "", 413),
    ]) expect(temporaryModelError(e)).toBeUndefined();
  });

  it("preserves scheduled slots, notifies once, backs off for sustained outages and resets on success", () => {
    const history: { statusLine: string; error: string | null }[] = [];
    let due = 5;
    for (const [i, minutes] of [5, 10, 20, 40, 60, 60, 60, 60, 60].entries()) {
      const current = at(due);
      const plan = modelDelayPlan(everyFive, anchor, current, new Date(current.getTime() + 1200),
        at(due + 5), network, history.slice(0, 4));
      expect(plan.alert).toBe(i === 2);
      expect(plan.note).toContain("Rutinen fortsätter automatiskt");
      expect(plan.nextRunAt).toEqual(at(due + minutes));
      history.unshift({ statusLine: ROUTINE_DELAY, error: plan.note });
      due += minutes;
    }
    history.unshift({ statusLine: "Klar", error: null });
    expect(modelDelayPlan(everyFive, anchor, at(due), at(due), at(due + 5), network, history))
      .toMatchObject({ alert: false, nextRunAt: at(due + 5) });
  });

  it("does not bring forward a weekly delivery or run between scheduled slots", () => {
    const next = new Date("2026-03-30T07:00:00Z"); // 09.00 Stockholm after the DST switch
    const plan = modelDelayPlan({ kind: "weekly", days: [1], times: ["09:00"] }, anchor, anchor,
      at(1), next, network, [prior, prior, prior]);
    expect(plan.nextRunAt).toEqual(next);
    expect(plan.alert).toBe(true);
    expect(plan.note).toContain("09:00");
    const retry = temporaryModelError(new ProviderError("http", "SECRET", "", 429, 31 * minute))!;
    const after = modelDelayPlan(everyFive, anchor, at(5), at(8), at(10), retry, []);
    expect(after.nextRunAt).toEqual(at(40));
    expect(after.alert).toBe(true);
    expect(after.note).not.toContain("SECRET");
  });

  it("skips missed slots and bounds malformed Retry-After values", () => {
    expect(modelDelayPlan(everyFive, anchor, at(5), at(30), at(10), network, [prior]).nextRunAt).toEqual(at(35));
    for (const invalid of [-1, Number.NaN, Number.POSITIVE_INFINITY])
      expect(temporaryModelError(new ProviderError("http", "", "", 429, invalid))?.waitMs).toBe(0);
    expect(temporaryModelError(new ProviderError("http", "", "", 429, 512 * day))?.waitMs).toBe(7 * day);
  });
});
