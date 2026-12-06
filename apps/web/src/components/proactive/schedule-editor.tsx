"use client";

import { ROUTINE_MIN_INTERVAL_MINUTES, type RoutineSchedule } from "@redaktionen/shared";
import { Plus, X } from "lucide-react";
import { WEEKDAYS } from "@/lib/labels";
import { Button, IconButton } from "../ui/button";
import { Segmented } from "../ui/segmented";
import { TextInput } from "../ui/field";

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** What is wrong with a schedule, in Swedish; null when the hub will accept it. */
export function scheduleError(s: RoutineSchedule): string | null {
  if (s.kind === "interval") {
    if (!Number.isInteger(s.minutes) || s.minutes < ROUTINE_MIN_INTERVAL_MINUTES)
      return `Kortaste intervallet är ${ROUTINE_MIN_INTERVAL_MINUTES} minuter.`;
    if (s.minutes > 7 * 24 * 60) return "Längsta intervallet är en vecka.";
    return null;
  }
  if (s.kind === "weekly" && s.days.length === 0) return "Välj minst en veckodag.";
  if (s.kind === "monthly" && (!Number.isInteger(s.day) || s.day < 1 || s.day > 31)) return "Dagen ska vara mellan 1 och 31.";
  if (s.times.length === 0) return "Lägg till minst en tid.";
  if (s.times.some((t) => !TIME.test(t))) return "Skriv tiderna som TT:MM.";
  return null;
}

/** A plain-Swedish summary of a schedule as edited (the hub's own description is shown once saved). */
function listSv(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} och ${items.at(-1)}`;
}

/** The schedule in words, as the hub says it (shown until the hub has the edited schedule). */
export function describeDraft(s: RoutineSchedule): string {
  if (s.kind === "interval") {
    if (s.minutes % 60 === 0) {
      const h = s.minutes / 60;
      return h === 1 ? "Varje timme" : `Var ${h}:e timme`;
    }
    return s.minutes === 15 ? "Varje kvart" : `Var ${s.minutes}:e minut`;
  }
  const times = listSv([...s.times].sort().map((t) => `kl. ${t.replace(":", ".")}`));
  if (s.kind === "monthly") {
    const suffix = [1, 2, 21, 22, 31].includes(s.day) ? "a" : "e";
    return `Den ${s.day}:${suffix} varje månad ${times}${s.day > 28 ? " (sista dagen i kortare månader)" : ""}`;
  }
  const days = [...new Set(s.days)].sort();
  const name = (d: number) => WEEKDAYS.find((w) => w.day === d)?.long ?? "";
  let when: string;
  if (days.length === 7) when = "Varje dag";
  else if (days.join() === "1,2,3,4,5") when = "Vardagar";
  else if (days.join() === "6,7") when = "Helger";
  else if (days.length === 1) when = `Varje ${name(days[0]!)}`;
  else when = listSv(days.map((d) => `${name(d)}ar`)).replace(/^./, (c) => c.toUpperCase());
  return `${when} ${times}`;
}

function TimesEditor({ times, onChange, idPrefix }: { times: string[]; onChange: (t: string[]) => void; idPrefix: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[12.5px] text-text-3" id={`${idPrefix}-times`}>
        Tider (svensk tid)
      </span>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-labelledby={`${idPrefix}-times`}>
        {times.map((t, i) => (
          <span key={i} className="inline-flex items-center gap-0.5">
            <TextInput
              type="time"
              aria-label={`Tid ${i + 1}`}
              className="w-[132px]"
              value={t}
              onChange={(e) => onChange(times.map((x, j) => (j === i ? e.target.value : x)))}
              data-testid="schedule-time"
            />
            {times.length > 1 && (
              <IconButton size="sm" label={`Ta bort tid ${i + 1}`} onClick={() => onChange(times.filter((_, j) => j !== i))}>
                <X className="size-3.5" aria-hidden />
              </IconButton>
            )}
          </span>
        ))}
        {times.length < 24 && (
          <Button size="sm" variant="ghost" onClick={() => onChange([...times, "12:00"])} data-testid="schedule-add-time">
            <Plus className="size-3.5" aria-hidden />
            Lägg till tid
          </Button>
        )}
      </div>
    </div>
  );
}

/** Edits a schedule: weekdays and times, a day of the month and times, or an interval (≥ 15 min). */
export function ScheduleEditor({
  value,
  onChange,
  idPrefix,
}: {
  value: RoutineSchedule;
  onChange: (s: RoutineSchedule) => void;
  idPrefix: string;
}) {
  const times = value.kind === "interval" ? ["08:00"] : value.times;
  const setKind = (kind: RoutineSchedule["kind"]) => {
    if (kind === "weekly") onChange({ kind, days: [1, 2, 3, 4, 5], times });
    else if (kind === "monthly") onChange({ kind, day: 1, times });
    else onChange({ kind, minutes: 60 });
  };
  const error = scheduleError(value);
  return (
    <div className="flex flex-col gap-2.5" data-testid="schedule-editor" data-kind={value.kind}>
      <Segmented
        label="Sort av schema"
        value={value.kind}
        onChange={setKind}
        options={[
          { value: "weekly", label: "Veckodagar" },
          { value: "monthly", label: "Dag i månaden" },
          { value: "interval", label: "Intervall" },
        ]}
        testId="schedule-kind"
      />
      {value.kind === "weekly" && (
        <>
          <div className="flex flex-wrap gap-1" role="group" aria-label="Veckodagar">
            {WEEKDAYS.map((w) => {
              const on = value.days.includes(w.day);
              return (
                <button
                  key={w.day}
                  type="button"
                  aria-pressed={on}
                  aria-label={w.long}
                  onClick={() =>
                    onChange({ ...value, days: on ? value.days.filter((d) => d !== w.day) : [...value.days, w.day].sort() })
                  }
                  className={`h-8 min-w-11 rounded-lg border px-2 text-[12.5px] font-medium ${
                    on ? "border-accent bg-accent-soft text-accent-text" : "border-line-strong text-text-2 hover:bg-surface-2"
                  }`}
                  data-testid="schedule-day"
                  data-day={w.day}
                >
                  {w.short}
                </button>
              );
            })}
          </div>
          <TimesEditor times={value.times} onChange={(t) => onChange({ ...value, times: t })} idPrefix={idPrefix} />
        </>
      )}
      {value.kind === "monthly" && (
        <>
          <label className="flex items-center gap-2 text-[13px]" htmlFor={`${idPrefix}-day`}>
            Dag i månaden
            <TextInput
              id={`${idPrefix}-day`}
              type="number"
              min={1}
              max={31}
              className="w-20"
              value={Number.isFinite(value.day) ? value.day : ""}
              onChange={(e) => onChange({ ...value, day: Number.parseInt(e.target.value, 10) })}
              data-testid="schedule-month-day"
            />
          </label>
          <p className="text-xs text-text-3">En dag som månaden saknar (t.ex. den 31:a) blir månadens sista dag.</p>
          <TimesEditor times={value.times} onChange={(t) => onChange({ ...value, times: t })} idPrefix={idPrefix} />
        </>
      )}
      {value.kind === "interval" && (
        <label className="flex items-center gap-2 text-[13px]" htmlFor={`${idPrefix}-minutes`}>
          Var
          <TextInput
            id={`${idPrefix}-minutes`}
            type="number"
            min={ROUTINE_MIN_INTERVAL_MINUTES}
            step={5}
            className="w-24"
            value={Number.isFinite(value.minutes) ? value.minutes : ""}
            onChange={(e) => onChange({ ...value, minutes: Number.parseInt(e.target.value, 10) })}
            data-testid="schedule-minutes"
          />
          minut
          <span className="text-xs text-text-3">(minst {ROUTINE_MIN_INTERVAL_MINUTES})</span>
        </label>
      )}
      {error && (
        <p role="alert" className="text-xs text-danger" data-testid="schedule-error">
          {error}
        </p>
      )}
    </div>
  );
}
