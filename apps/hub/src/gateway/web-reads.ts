import type { IncomingHttpHeaders } from "node:http";
import type { FetchedPage } from "./tools/web-fetch.js";

const PAGE_TTL_MS = 60_000;

/** Skip private, immediately stale and short-lived responses, including any redirect in the chain. */
export function reusableResponse(headers: IncomingHttpHeaders, now = Date.now()): boolean {
  const control = headers["cache-control"] ?? "";
  if (/no-store|no-cache|private/i.test(control) || /no-cache/i.test(headers.pragma ?? "")) return false;
  if (headers["set-cookie"] || headers.vary === "*") return false;
  if (/max-age\s*=/i.test(control)) {
    const lifetime = control.match(/(?:^|,)\s*max-age\s*=\s*"?(\d+)"?\s*(?:$|,)/i);
    if (!lifetime) return false;
    const age = Math.max(Number(headers.age ?? 0) * 1000, headers.date ? now - Date.parse(headers.date) : 0);
    return Number(lifetime[1]) * 1000 - age >= PAGE_TTL_MS;
  }
  return headers.expires === undefined || Date.parse(headers.expires) - now >= PAGE_TTL_MS;
}

/** One active run, including its research parts. Never shared across runs or saved on disk.
 * The gateway still checks every call. Only public web I/O is shared, never an approval or a model answer. */
export class WebReads {
  /** A scan can select the changed part inside an authorized read, without a second fetch. */
  constructor(readonly selectPart?: (page: FetchedPage, parts: readonly string[]) => number | undefined) {}

  readonly pages = new RecentReads<FetchedPage>(12, PAGE_TTL_MS, (p) =>
    p.reuse !== false && p.text.length + (p.menuLinks?.length ?? 0) + (p.title?.length ?? 0) +
      (p.contact?.length ?? 0) + (p.description?.length ?? 0) <= 256_000,
  );
  readonly searches = new RecentReads<string>(32, 30_000, (s) => s.length <= 24_000);
}

/** Coalesce identical requests even before the first one finishes. Failures are always retryable. */
export class RecentReads<T> {
  private readonly entries = new Map<string, { pending: Promise<T>; expires: number }>();

  constructor(
    private readonly limit: number,
    private readonly ttlMs: number,
    private readonly keep: (value: T) => boolean,
  ) {}

  get(key: string, refresh: boolean, read: () => Promise<T>): Promise<T> {
    const prev = this.entries.get(key);
    if (prev && !refresh && prev.expires > Date.now()) return prev.pending;
    this.entries.delete(key);
    if (this.entries.size >= this.limit) this.entries.delete(this.entries.keys().next().value!);
    const pending = read();
    const entry = { pending, expires: Date.now() + this.ttlMs };
    this.entries.set(key, entry);
    const discard = () => {
      if (this.entries.get(key) === entry) this.entries.delete(key);
    };
    void pending.then((v) => {
      if (!this.keep(v)) discard();
    }, discard);
    return pending;
  }
}
