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

/** Human clock for long-running work. Keep sub-second precision for short tasks. */
export function formatElapsed(ms: number): string {
  if (ms < 59_950) return formatDuration(Math.round(ms));
  const sec = Math.round(ms / 1000);
  const hours = Math.floor(sec / 3600);
  const minutes = Math.floor(sec / 60) % 60;
  return [hours ? hours + " tim" : "", minutes ? minutes + " min" : "", sec % 60 ? sec % 60 + " s" : ""].filter(Boolean).join(" ");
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

const nextRunFmt = new Intl.DateTimeFormat("sv-SE", {
  timeZone: TZ,
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

const aheadYearFmt = new Intl.DateTimeFormat("sv-SE", {
  timeZone: TZ,
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** A time ahead, with the weekday: "fre 12 dec. 15:00" (Swedish time); the year when it is not this one. */
export function formatAhead(iso: string): string {
  const d = new Date(iso);
  const year = (x: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, year: "numeric" }).format(x);
  return year(d) === year(new Date()) ? nextRunFmt.format(d) : aheadYearFmt.format(d);
}

/** "2026-12-06T09:30" in Swedish time, for a datetime-local input. */
export function toLocalInput(d: Date): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("sv-SE", {
      timeZone: TZ,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(d)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/**
 * A datetime-local value read as Swedish time → ISO (UTC). The offset is found by formatting
 * the guess in Stockholm and correcting by the difference (summer and winter time).
 */
export function fromLocalInput(value: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!m) return null;
  const wanted = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!);
  let guess = wanted;
  for (let i = 0; i < 2; i++) {
    const shown = toLocalInput(new Date(guess));
    const s = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(shown)!;
    const shownUtc = Date.UTC(+s[1]!, +s[2]! - 1, +s[3]!, +s[4]!, +s[5]!);
    guess += wanted - shownUtc;
  }
  return new Date(guess).toISOString();
}

/** Today's date in Swedish time, "2026-12-06" (as Suggestion.day). */
export function stockholmDay(now: Date = new Date()): string {
  return dateKey(now);
}

/** "om 2 tim", "om 15 min", "om 3 dagar", "för 5 min sedan": lists show this, the exact time on hover. */
export function formatRelative(iso: string, now: Date = new Date()): string {
  const diff = new Date(iso).getTime() - now.getTime();
  const ahead = diff >= 0;
  const min = Math.round(Math.abs(diff) / 60_000);
  let text: string;
  if (min < 1) return ahead ? "nu" : "nyss";
  if (min < 60) text = `${min} min`;
  else if (min < 60 * 24) text = `${Math.round(min / 60)} tim`;
  else {
    const days = Math.round(min / (60 * 24));
    text = days === 1 ? "1 dag" : `${days} dagar`;
  }
  return ahead ? `om ${text}` : `för ${text} sedan`;
}

/** The Stockholm day key ("2026-12-06") of a time. */
export function dayKeyOf(d: Date): string {
  return dateKey(d);
}

/** ISO weekday (1 = måndag) of a Stockholm day key. */
export function weekdayOfKey(key: string): number {
  const [y, m, d] = key.split("-").map(Number) as [number, number, number];
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return wd === 0 ? 7 : wd;
}

/** The Stockholm day key `n` days after `key`. */
export function addDaysToKey(key: string, n: number): string {
  const [y, m, d] = key.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Swedish genitive: "Fredriks", but "Jonas", "Max" (a name ending in s, x or z takes no extra s). */
export function genitive(name: string): string {
  return /[sxz]$/i.test(name) ? name : `${name}s`;
}
