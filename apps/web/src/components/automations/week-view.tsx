"use client";

import type { Bot } from "@redaktionen/shared";
import { Popover } from "radix-ui";
import { type Automation, occurrences } from "@/lib/automations";
import { addDaysToKey, dayKeyOf, formatFull, formatTime, fromLocalInput, weekdayOfKey } from "@/lib/format";
import { WEEKDAYS } from "@/lib/labels";
import { BotAvatar } from "../ui/avatar";
import { Button } from "../ui/button";

/** Parts of the day, so an empty afternoon looks empty and a busy morning looks busy. */
const BANDS = [
  // Repeats across the day (several parts): one pill with the span, above the parts.
  { id: "spread", label: "Under dagen", until: 0 },
  { id: "morning", label: "Morgon", until: 10 },
  { id: "forenoon", label: "Förmiddag", until: 12 },
  { id: "afternoon", label: "Eftermiddag", until: 17 },
  { id: "evening", label: "Kväll", until: 24 },
] as const;
type BandId = (typeof BANDS)[number]["id"];

/** All runs of one automation in one day: one pill, in its part of the day or "Under dagen". */
type Pill = { key: string; a: Automation; times: Date[]; band: BandId; clash: string | null };

function colorOf(bot: Bot | undefined): string {
  return bot?.avatar.color ?? "#475569";
}

function hourOf(d: Date): number {
  return Number(formatTime(d.toISOString()).slice(0, 2));
}

function bandOf(d: Date): BandId {
  const h = hourOf(d);
  return BANDS.find((b) => b.id !== "spread" && h < b.until)!.id;
}

/** "07:30", or the span of several: "07–19" across hours, "08:00–08:30" within one. */
function spanText(times: Date[]): string {
  const first = formatTime(times[0]!.toISOString());
  if (times.length === 1) return first;
  const last = formatTime(times[times.length - 1]!.toISOString());
  return first.slice(0, 2) === last.slice(0, 2) ? `${first}–${last}` : `${first.slice(0, 2)}–${last.slice(0, 2)}`;
}

function PillBody({ p, bot }: { p: Pill; bot: Bot | undefined }) {
  return (
    <>
      <span className="flex items-center gap-1 text-[11px] text-text-3 tabular">
        {spanText(p.times)}
        {p.times.length > 1 && <span className="font-medium">×{p.times.length}</span>}
        {p.clash && (
          <span className="ml-auto size-1.5 rounded-full bg-text-3" title={p.clash} aria-label={p.clash} role="img" data-testid="week-clash" />
        )}
      </span>
      <span className="line-clamp-2 text-[12px] leading-snug font-medium text-text [overflow-wrap:anywhere]">{p.a.name}</span>
      <span className="sr-only">{bot?.name}</span>
    </>
  );
}

function PillButton({ p, bot, onOpen }: { p: Pill; bot: Bot | undefined; onOpen: (a: Automation) => void }) {
  const cls = "flex w-full min-w-0 flex-col gap-0.5 rounded-md border-l-[3px] px-1.5 py-1 text-left hover:brightness-95 focus-visible:outline-2 focus-visible:outline-accent";
  const style = { borderLeftColor: colorOf(bot), backgroundColor: `${colorOf(bot)}1a` };
  const label = `${p.a.name}, ${bot?.name ?? ""}, ${p.times.length > 1 ? `${p.times.length} gånger, ${spanText(p.times)}` : formatFull(p.times[0]!.toISOString())}`;
  if (p.times.length === 1) {
    return (
      <button type="button" onClick={() => onOpen(p.a)} className={cls} style={style} aria-label={label} title={p.clash ?? undefined} data-testid="week-pill" data-count={1}>
        <PillBody p={p} bot={bot} />
      </button>
    );
  }
  // Several runs: the times on opening, then the details.
  return (
    <Popover.Root>
      <Popover.Trigger className={cls} style={style} aria-label={label} title={p.clash ?? undefined} data-testid="week-pill" data-count={p.times.length}>
        <PillBody p={p} bot={bot} />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={4} className="z-50 w-56 rounded-lg border border-line bg-surface p-3 text-[13px] shadow-pop" data-testid="week-pill-times">
          <p className="font-medium">{p.a.name}</p>
          <p className="mt-0.5 text-[12px] text-text-3">{bot?.name}</p>
          <ul className="mt-2 flex flex-wrap gap-1.5 tabular">
            {p.times.map((t) => (
              <li key={t.getTime()} className="rounded bg-surface-2 px-1.5 py-0.5 text-[12px]">
                {formatTime(t.toISOString())}
              </li>
            ))}
          </ul>
          {p.clash && <p className="mt-2 text-[12px] text-text-3">{p.clash}</p>}
          <Popover.Close asChild>
            <Button size="sm" className="mt-3" onClick={() => onOpen(p.a)}>
              Visa detaljer
            </Button>
          </Popover.Close>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/**
 * The coming seven days by part of the day: each automation once per part, in its bot's colour,
 * with its time or the span and count of its runs. When one bot has two things at the same minute,
 * those pills get a quiet mark (a bot does one thing at a time; the other waits).
 */
export function WeekView({ items, bots, onOpen }: { items: Automation[]; bots: Bot[]; onOpen: (a: Automation) => void }) {
  const now = new Date();
  const today = dayKeyOf(now);
  const days = Array.from({ length: 7 }, (_, i) => addDaysToKey(today, i));
  const end = fromLocalInput(`${addDaysToKey(today, 7)}T00:00`);
  const to = end ? new Date(end) : new Date(now.getTime() + 7 * 86_400_000);

  // day → band → pills
  const grid = new Map<string, Map<BandId, Pill[]>>(days.map((d) => [d, new Map(BANDS.map((b) => [b.id, [] as Pill[]]))]));
  // bot + minute → automations then, to find clashes
  const atMinute = new Map<string, Set<string>>();
  for (const a of items) {
    const perDay = new Map<string, Date[]>();
    for (const r of occurrences(a, now, to)) {
      const k = dayKeyOf(r);
      perDay.set(k, [...(perDay.get(k) ?? []), r]);
      const m = `${a.botId}|${Math.floor(r.getTime() / 60_000)}`;
      atMinute.set(m, (atMinute.get(m) ?? new Set()).add(a.key));
    }
    for (const [k, times] of perDay) {
      const day = grid.get(k);
      if (!day) continue;
      const bands = new Set(times.map(bandOf));
      const band: BandId = bands.size > 1 ? "spread" : bandOf(times[0]!);
      day.get(band)!.push({ key: `${a.key}-${k}`, a, times, band, clash: null });
    }
  }
  for (const day of grid.values()) {
    for (const list of day.values()) {
      for (const p of list) {
        const clashAt = p.times.find((t) => (atMinute.get(`${p.a.botId}|${Math.floor(t.getTime() / 60_000)}`)?.size ?? 0) > 1);
        if (clashAt) {
          const bot = bots.find((b) => b.id === p.a.botId);
          p.clash = `${bot?.name ?? "Boten"} har flera saker kl. ${formatTime(clashAt.toISOString())}. Den gör en sak i taget, så resten väntar.`;
        }
        p.times.sort((x, y) => x.getTime() - y.getTime());
      }
      list.sort((x, y) => x.times[0]!.getTime() - y.times[0]!.getTime());
    }
  }
  const bands = BANDS.filter((b) => b.id !== "spread" || days.some((d) => grid.get(d)!.get("spread")!.length > 0));
  const usedBots = bots.filter((b) => items.some((a) => a.botId === b.id));
  const events = items.filter((a) => a.event && a.status === "active");

  return (
    <div className="flex flex-col gap-3" data-testid="week-view">
      {usedBots.length > 1 && (
        <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-text-2" aria-label="Botarnas färger" data-testid="week-legend">
          {usedBots.map((b) => (
            <li key={b.id} className="inline-flex items-center gap-1.5">
              <span className="size-2.5 rounded-sm" style={{ backgroundColor: colorOf(b) }} aria-hidden />
              <BotAvatar avatar={b.avatar} size={14} />
              {b.name}
            </li>
          ))}
        </ul>
      )}
      <div className="grid grid-cols-[minmax(92px,auto)_repeat(7,minmax(0,1fr))] overflow-hidden rounded-xl border border-line bg-surface">
        <div className="border-b border-line" />
        {days.map((d) => {
          const wd = WEEKDAYS[weekdayOfKey(d) - 1]!;
          const isToday = d === today;
          return (
            <div
              key={d}
              className={`border-b border-l border-line px-2 py-2 text-[12.5px] ${isToday ? "bg-accent-soft/60" : ""}`}
              data-testid="week-day"
              data-day={d}
              data-today={isToday || undefined}
            >
              <p className={`font-semibold ${isToday ? "text-accent-text" : ""}`}>{isToday ? "Idag" : wd.short}</p>
              <p className="text-[11.5px] text-text-3 tabular">
                {Number(d.slice(8))}/{Number(d.slice(5, 7))}
              </p>
            </div>
          );
        })}
        {bands.map((band, bi) => (
          <div key={band.id} className="contents" data-testid="week-band" data-band={band.id}>
            <div className={`py-2 pr-3 pl-2.5 text-[11.5px] font-medium whitespace-nowrap text-text-3 ${bi < bands.length - 1 ? "border-b border-line" : ""}`}>{band.label}</div>
            {days.map((d) => {
              const pills = grid.get(d)!.get(band.id)!;
              return (
                <div
                  key={d}
                  className={`flex min-h-12 min-w-0 flex-col gap-1 border-l border-line p-1 ${bi < bands.length - 1 ? "border-b" : ""} ${
                    d === today ? "bg-accent-soft/30" : ""
                  }`}
                  data-testid="week-cell"
                  data-day={d}
                  data-band={band.id}
                >
                  {pills.map((p) => (
                    <PillButton key={p.key} p={p} bot={bots.find((b) => b.id === p.a.botId)} onOpen={onOpen} />
                  ))}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      {items.some((a) => a.runTimesCapped) && (
        <p className="text-[12.5px] text-text-3" data-testid="week-capped">
          Några körs oftare än veckovyn kan visa: {items.filter((a) => a.runTimesCapped).map((a) => a.name).join(", ")}. Bara de första tiderna syns här.
        </p>
      )}
      {events.length > 0 && (
        <p className="text-[12.5px] text-text-3">
          Dessutom {events.length === 1 ? "en som startar" : `${events.length} som startar`} vid händelse: {events.map((e) => e.name).join(", ")}.
        </p>
      )}
    </div>
  );
}
