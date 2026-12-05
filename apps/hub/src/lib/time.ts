export const STOCKHOLM = "Europe/Stockholm";

/** "lördag 5 december 2026 kl. 22:30" in Europe/Stockholm. */
export function formatStockholm(date: Date): string {
  const day = new Intl.DateTimeFormat("sv-SE", {
    timeZone: STOCKHOLM,
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(date);
  const time = new Intl.DateTimeFormat("sv-SE", {
    timeZone: STOCKHOLM,
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
  return `${day} kl. ${time}`;
}

/** "2026-12-05" in Europe/Stockholm. */
export function stockholmDate(date: Date): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: STOCKHOLM }).format(date);
}

export const iso = (d: Date) => d.toISOString();
export const isoOrNull = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
