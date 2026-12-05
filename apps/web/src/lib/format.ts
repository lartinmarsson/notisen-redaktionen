const TZ = "Europe/Stockholm";

const timeFmt = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
const dayFmt = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, day: "numeric", month: "short" });
const dayYearFmt = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, day: "numeric", month: "short", year: "numeric" });
const fullFmt = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, dateStyle: "long", timeStyle: "short" });
const dateKeyFmt = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });

function dateKey(d: Date): string {
  return dateKeyFmt.format(d);
}

/** "14:05" today, "igår 14:05", "3 dec. 14:05", "3 dec. 2025". */
export function formatWhen(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  const key = dateKey(d);
  if (key === dateKey(now)) return timeFmt.format(d);
  const yesterday = new Date(now.getTime() - 86_400_000);
  if (key === dateKey(yesterday)) return `igår ${timeFmt.format(d)}`;
  if (d.getFullYear() === now.getFullYear()) return `${dayFmt.format(d)} ${timeFmt.format(d)}`;
  return dayYearFmt.format(d);
}

export function formatTime(iso: string): string {
  return timeFmt.format(new Date(iso));
}

export function formatFull(iso: string): string {
  return fullFmt.format(new Date(iso));
}

/** Label for a day separator in the transcript: "Idag", "Igår", "3 december 2026". */
export function formatDay(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  const key = dateKey(d);
  if (key === dateKey(now)) return "Idag";
  if (key === dateKey(new Date(now.getTime() - 86_400_000))) return "Igår";
  return new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, day: "numeric", month: "long", year: "numeric" }).format(d);
}

export function sameDay(a: string, b: string): boolean {
  return dateKey(new Date(a)) === dateKey(new Date(b));
}

/** USD with enough precision for small model costs: "0,0042 $", "1,20 $". */
export function formatUsd(value: number): string {
  const digits = value === 0 ? 2 : value < 0.01 ? 4 : 2;
  return `${value.toLocaleString("sv-SE", { minimumFractionDigits: digits, maximumFractionDigits: digits })} $`;
}

export function formatTokens(n: number): string {
  return n.toLocaleString("sv-SE");
}

export function formatDuration(ms: number | null): string {
  if (ms === null) return "";
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toLocaleString("sv-SE", { maximumFractionDigits: 1 })} s`;
}

export function excerpt(text: string, max = 140): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}
