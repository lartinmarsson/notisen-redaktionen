import { AppError } from "./errors.js";

/**
 * M7: a fixed-window counter per key (an IP address, a webhook id), in memory. The hub is one process,
 * so this is enough to blunt brute force and floods on public endpoints; it is not shared between
 * instances and resets on restart. Old windows are swept as they are passed.
 */
export class RateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();
  private lastSweep = 0;

  constructor(
    private readonly limit: number,
    private readonly windowMs = 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  /** Counts one hit; false when the key is over its limit for the current window. */
  hit(key: string): boolean {
    const t = this.now();
    if (t - this.lastSweep > this.windowMs) {
      for (const [k, w] of this.windows) if (t - w.start >= this.windowMs) this.windows.delete(k);
      this.lastSweep = t;
    }
    const w = this.windows.get(key);
    if (!w || t - w.start >= this.windowMs) {
      this.windows.set(key, { start: t, count: 1 });
      return true;
    }
    w.count += 1;
    return w.count <= this.limit;
  }

  /** Throws 429 rate_limited (Swedish message) when over the limit. */
  check(key: string, message = "För många försök. Vänta en minut och försök igen."): void {
    if (!this.hit(key)) throw new AppError(429, "rate_limited", message);
  }
}
