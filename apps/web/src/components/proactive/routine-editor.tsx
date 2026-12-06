"use client";

import type { ModelTier, Routine, RoutineDelivery, RoutineProposal, RoutineSchedule } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { formatAhead } from "@/lib/format";
import { DELIVERY_LABELS, TIER_LABELS } from "@/lib/labels";
import { upsertRoutine } from "@/lib/proactive-queries";
import { Button } from "../ui/button";
import { ErrorText, Field, Select, TextArea, TextInput } from "../ui/field";
import { describeDraft, ScheduleEditor, scheduleError } from "./schedule-editor";

export type RoutineDraft = {
  name: string;
  task: string;
  schedule: RoutineSchedule;
  delivery: RoutineDelivery;
  tier: ModelTier | null;
  /** The hub's description and next runs for `schedule` as it was proposed or saved. */
  description: string;
  nextRuns: string[];
  sourceText: string | null;
};

export function draftFromProposal(p: RoutineProposal, sourceText: string | null): RoutineDraft {
  return {
    name: p.name,
    task: p.task,
    schedule: p.schedule,
    delivery: "thread",
    tier: null,
    description: p.description,
    nextRuns: p.nextRuns,
    sourceText,
  };
}

/** A draft the person schedules themselves (the hub could not read a time out of the text). */
export function manualDraft(name: string, task: string): RoutineDraft {
  const schedule: RoutineSchedule = { kind: "weekly", days: [1, 2, 3, 4, 5], times: ["08:00"] };
  return { name: name.slice(0, 100), task, schedule, delivery: "thread", tier: null, description: describeDraft(schedule), nextRuns: [], sourceText: null };
}

export function draftFromRoutine(r: Routine): RoutineDraft {
  return {
    name: r.name,
    task: r.task,
    schedule: r.schedule,
    delivery: r.delivery,
    tier: r.tier,
    description: r.description,
    nextRuns: r.nextRuns,
    sourceText: r.sourceText,
  };
}

const sameSchedule = (a: RoutineSchedule, b: RoutineSchedule) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The hub's proposal (or a saved routine) to adjust and confirm: name, task, schedule
 * (weekdays and times, a day of the month, or an interval), delivery and tier.
 */
export function RoutineEditor({
  botId,
  initial,
  routineId,
  suggestionId,
  onDone,
  onCancel,
}: {
  botId: string;
  initial: RoutineDraft;
  /** Set when editing a saved routine (PATCH); otherwise a new one is created. */
  routineId?: string;
  /** "Gör till rutin": the suggestion is marked as made into a routine when saved. */
  suggestionId?: string;
  onDone: (routine: Routine) => void;
  onCancel: () => void;
}) {
  const qc = useQueryClient();
  const id = useId();
  const [name, setName] = useState(initial.name);
  const [task, setTask] = useState(initial.task);
  const [schedule, setSchedule] = useState<RoutineSchedule>(initial.schedule);
  const [delivery, setDelivery] = useState<RoutineDelivery>(initial.delivery);
  const [tier, setTier] = useState<ModelTier | null>(initial.tier);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changed = !sameSchedule(schedule, initial.schedule);
  const invalid = scheduleError(schedule) ?? (!name.trim() ? "Ge rutinen ett namn." : !task.trim() ? "Skriv vad boten ska göra." : null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (invalid) return setError(invalid);
    setBusy(true);
    setError(null);
    try {
      const body = { name: name.trim(), task: task.trim(), schedule, delivery, tier };
      const res = routineId
        ? await api.updateRoutine(routineId, body)
        : await api.createRoutine(botId, {
            ...body,
            sourceText: initial.sourceText,
            ...(suggestionId ? { suggestionId } : {}),
          });
      upsertRoutine(qc, res.routine);
      onDone(res.routine);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void save(e)} className="flex flex-col gap-3.5" data-testid="routine-editor">
      <Field label="Namn" htmlFor={`${id}-name`}>
        <TextInput id={`${id}-name`} maxLength={100} value={name} onChange={(e) => setName(e.target.value)} data-testid="routine-name" />
      </Field>
      <Field label="Uppgift" htmlFor={`${id}-task`} hint="Det boten gör varje gång, med dina ord.">
        <TextArea id={`${id}-task`} rows={3} maxLength={4000} value={task} onChange={(e) => setTask(e.target.value)} data-testid="routine-task" />
      </Field>
      <div className="flex flex-col gap-1.5">
        <span className="text-[13px] font-medium">Schema</span>
        <ScheduleEditor value={schedule} onChange={setSchedule} idPrefix={id} />
        <div className="rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px]" data-testid="routine-when">
          <p className="font-medium" data-testid="routine-description">
            {changed ? describeDraft(schedule) : initial.description}
          </p>
          {changed || initial.nextRuns.length === 0 ? (
            <p className="text-text-3">Nästa körningar räknas ut när du sparar.</p>
          ) : (
            <p className="text-text-3" data-testid="routine-next-runs">
              Nästa körningar: {initial.nextRuns.map(formatAhead).join(" · ")}
            </p>
          )}
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Leverans" htmlFor={`${id}-delivery`} hint="Svaret hamnar alltid i tråden; här väljer du om det också ska ut.">
          <Select id={`${id}-delivery`} value={delivery} onChange={(e) => setDelivery(e.target.value as RoutineDelivery)} data-testid="routine-delivery">
            {(Object.keys(DELIVERY_LABELS) as RoutineDelivery[]).map((d) => (
              <option key={d} value={d}>
                {DELIVERY_LABELS[d]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Nivå" htmlFor={`${id}-tier`} hint="Standard om du inte väljer något annat.">
          <Select
            id={`${id}-tier`}
            value={tier ?? ""}
            onChange={(e) => setTier(e.target.value === "" ? null : (e.target.value as ModelTier))}
            data-testid="routine-tier"
          >
            <option value="">Standard (förval)</option>
            <option value="light">{TIER_LABELS.light}</option>
            <option value="heavy">{TIER_LABELS.heavy}</option>
          </Select>
        </Field>
      </div>
      <ErrorText error={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={busy} data-testid="routine-save">
          {routineId ? "Spara ändringar" : "Spara rutinen"}
        </Button>
        <Button onClick={onCancel} disabled={busy}>
          Avbryt
        </Button>
      </div>
    </form>
  );
}
