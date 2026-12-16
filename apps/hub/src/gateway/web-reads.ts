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

function reusablePage(p: FetchedPage): boolean {
  return p.reuse !== false && p.text.length + (p.menuLinks?.length ?? 0) + (p.title?.length ?? 0) +
    (p.contact?.length ?? 0) + (p.description?.length ?? 0) <= 256_000;
}

/** One active run, including its research parts. Never shared across runs or saved on disk.
 * The gateway still checks every call. Never share an approval, part summary or conversation. */
export class WebReads {
  /** A scan can select the changed part inside an authorized read, without a second fetch. */
  constructor(readonly selectPart?: (page: FetchedPage, parts: readonly string[]) => number | undefined) {}

  readonly pages = new RecentReads<FetchedPage>(12, PAGE_TTL_MS, reusablePage);
  readonly searches = new RecentReads<string>(32, 30_000, (s) => s.length <= 24_000);
  // Evidence belongs to this run alone. Retain only final public addresses,
  // including when the page itself must not be cached.
  private readonly watchable = new Set<string>();
  noteWatchable(page: FetchedPage): void {
    if (this.watchable.size >= 12 || page.truncated || !page.text.trim() || page.title?.startsWith("PDF,")) return;
    if (page.url.length <= 1000 && /^https:\/\/[^@/?#]+(?:\/[^?#]*)?$/.test(page.url)) this.watchable.add(page.url);
  }
  hasReadSource(url: string): boolean {
    return this.watchable.has(url);
  }
  private readonly readings = new WeakMap<FetchedPage, RecentReads<string | null>>();

  /** One short, isolated reading per exact question and enabled model. Refreshing or expiring
   * the page gives a new object; even a matching URL cannot reuse the previous reading. */
  readQuestion(page: FetchedPage, modelId: string, question: string, read: () => Promise<string | null>): Promise<string | null> {
    if (!reusablePage(page)) return read();
    let entries = this.readings.get(page);
    if (!entries) {
      entries = new RecentReads<string | null>(4, PAGE_TTL_MS, (s) => !!s && s.length <= 12_000);
      this.readings.set(page, entries);
    }
    return entries.get(modelId + "\0" + question, false, read);
  }
}

/** Coalesce identical requests. Only explicitly cacheable misses survive a rejection. */
export class RecentReads<T> {
  private readonly entries = new Map<string, { pending: Promise<T>; expires: number }>();

  constructor(
    private readonly limit: number,
    private readonly ttlMs: number,
    private readonly keep: (value: T) => boolean,
  ) {}

  get(key: string, refresh: boolean, read: () => Promise<T>, keepMiss?: (error: unknown) => boolean): Promise<T> {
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
    }, (error) => {
      if (!keepMiss?.(error)) discard();
    });
    return pending;
  }
}
