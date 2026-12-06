"use client";

import type { Bot } from "@redaktionen/shared";
import { type Automation, occurrences } from "@/lib/automations";
import { addDaysToKey, dayKeyOf, formatFull, formatTime, fromLocalInput, weekdayOfKey } from "@/lib/format";
import { WEEKDAYS } from "@/lib/labels";

/** More runs than this in one hour, across automations, marks the hour as crowded. */
const CROWDED = 3;
/** More runs than this of one automation in a day show as one pill ("12 gånger"). */
const MANY = 4;

type Pill = { key: string; a: Automation; at: Date; count: number };

function colorOf(bot: Bot | undefined): string {
  return bot?.avatar.color ?? "#475569";
}

/**
 * The coming seven days: each run a small pill in its bot's colour at its time. Hours with
 * many runs at once are marked, so an overloaded time shows.
 */
export function WeekView({ items, bots, onOpen }: { items: Automation[]; bots: Bot[]; onOpen: (a: Automation) => void }) {
  const now = new Date();
  const today = dayKeyOf(now);
  const days = Array.from({ length: 7 }, (_, i) => addDaysToKey(today, i));
  const end = fromLocalInput(`${addDaysToKey(today, 7)}T00:00`);
  const to = end ? new Date(end) : new Date(now.getTime() + 7 * 86_400_000);
  const perDay = new Map<string, Pill[]>(days.map((d) => [d, []]));
  for (const a of items) {
    const runs = occurrences(a, now, to);
    const byDay = new Map<string, Date[]>();
    for (const r of runs) {
      const k = dayKeyOf(r);
      byDay.set(k, [...(byDay.get(k) ?? []), r]);
    }
    for (const [k, list] of byDay) {
      const pills = perDay.get(k);
      if (!pills) continue;
      if (list.length > MANY) pills.push({ key: `${a.key}-${k}`, a, at: list[0]!, count: list.length });
      else for (const r of list) pills.push({ key: `${a.key}-${r.getTime()}`, a, at: r, count: 1 });
    }
  }
  const events = items.filter((a) => a.event && a.status === "active");

  return (
    <div className="flex flex-col gap-3" data-testid="week-view">
      <div className="grid grid-cols-7 gap-1.5">
        {days.map((d) => {
          const pills = (perDay.get(d) ?? []).sort((x, y) => x.at.getTime() - y.at.getTime());
          const hours = new Map<string, number>();
          for (const p of pills) {
            const h = formatTime(p.at.toISOString()).slice(0, 2);
            hours.set(h, (hours.get(h) ?? 0) + p.count);
          }
          const crowded = [...hours].filter(([, n]) => n >= CROWDED).map(([h]) => h);
          const wd = WEEKDAYS[weekdayOfKey(d) - 1]!;
          return (
            <section key={d} className="flex min-w-0 flex-col gap-1 rounded-lg border border-line bg-surface p-1.5" data-testid="week-day" data-day={d}>
              <header className="px-0.5 pb-1">
                <p className={`text-[12px] font-semibold ${d === today ? "text-accent-text" : ""}`}>
                  {d === today ? "Idag" : wd.short} <span className="font-normal text-text-3">{Number(d.slice(8))}/{Number(d.slice(5, 7))}</span>
                </p>
                {crowded.length > 0 && (
                  <p className="text-[11px] font-medium text-attention" data-testid="week-crowded">
                    Många kl. {crowded.join(", ")}
                  </p>
                )}
              </header>
              {pills.length === 0 && <p className="px-0.5 text-[11px] text-text-3">Inget</p>}
              {pills.map((p) => {
                const hour = formatTime(p.at.toISOString()).slice(0, 2);
                const bot = bots.find((b) => b.id === p.a.botId);
                return (
                  <button
                    key={p.key}
                    type="button"
                    onClick={() => onOpen(p.a)}
                    title={`${p.a.name} · ${bot?.name ?? ""} · ${p.count > 1 ? `${p.count} gånger, första ` : ""}${formatFull(p.at.toISOString())}`}
                    className={`flex min-w-0 items-center gap-1 rounded-md border-l-[3px] px-1.5 py-1 text-left text-[11.5px] leading-tight hover:brightness-95 ${
                      crowded.includes(hour) ? "ring-1 ring-attention/60" : ""
                    }`}
                    style={{ borderLeftColor: colorOf(bot), backgroundColor: `${colorOf(bot)}1f` }}
                    data-testid="week-pill"
                  >
                    <span className="tabular shrink-0 font-medium">{p.count > 1 ? `${p.count}×` : formatTime(p.at.toISOString())}</span>
                    <span className="min-w-0 truncate">{p.a.name}</span>
                  </button>
                );
              })}
            </section>
          );
        })}
      </div>
      {events.length > 0 && (
        <p className="text-[12.5px] text-text-3">
          Dessutom {events.length === 1 ? "en som startar" : `${events.length} som startar`} vid händelse: {events.map((e) => e.name).join(", ")}.
        </p>
      )}
    </div>
  );
}
