import { expect, it, vi } from "vitest";
import { WebReads } from "../src/gateway/web-reads.js";

it("bounds a burst of page reads, preserves result order and returns every slot after errors", async () => {
  const reads = new WebReads();
  let active = 0, peak = 0;
  const started: number[] = [];
  const jobs = Array.from({ length: 1_000 }, (_, i) =>
    reads.fetch(new AbortController().signal, async () => {
      started.push(i);
      peak = Math.max(peak, ++active);
      await new Promise<void>(resolve => setImmediate(resolve));
      active--;
      if (i % 7 === 0) throw new Error("failed read");
      return i;
    }).catch(() => -1));
  const values = await Promise.all(jobs);
  expect(peak).toBe(4);
  expect(started).toEqual(jobs.map((_, i) => i));
  expect(values).toEqual(jobs.map((_, i) => i % 7 === 0 ? -1 : i));
  expect(active).toBe(0);
});

it("lets another run through, cancels queued reads and handles stop during slot handoff", async () => {
  const reads = new WebReads();
  const signal = new AbortController().signal;
  const stop = new AbortController();
  const blocked = vi.fn(async () => "should never start");
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const active = Array.from({ length: 4 }, () => reads.fetch(signal, () => hold));
  const queued = reads.fetch(stop.signal, blocked);
  expect(await new WebReads().fetch(signal, async () => "ready")).toBe("ready");
  stop.abort();
  await expect(queued).rejects.toMatchObject({ name: "AbortError" });
  const lateStop = new AbortController();
  const next = reads.fetch(lateStop.signal, blocked);
  release();
  queueMicrotask(() => lateStop.abort());
  await expect(next).rejects.toMatchObject({ name: "AbortError" });
  await Promise.all(active);
  expect(blocked).not.toHaveBeenCalled();
  const start = vi.fn(async () => "ok");
  const last = Array.from({ length: 4 }, () => reads.fetch(signal, start));
  expect(start).toHaveBeenCalledTimes(4);
  await Promise.all(last);
});
