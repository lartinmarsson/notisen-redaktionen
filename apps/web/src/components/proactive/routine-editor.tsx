"use client";

import type { ImprovementChange, ModelTier, Routine, RoutineDelivery, RoutineProposal, RoutineSchedule } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { formatAhead } from "@/lib/format";
import { DELIVERY_LABELS, TIER_LABELS } from "@/lib/labels";
import { upsertRoutine } from "@/lib/proactive-queries";
import { Button } from "../ui/button";
import { GroupField, useGroupOptions } from "../ui/group-field";
import { SkillSelect } from "../skills/skill-parts";
import { ErrorText, Field, Select, TextArea, TextInput } from "../ui/field";
import { describeDraft, ScheduleEditor, scheduleError } from "./schedule-editor";
import { ImportantCheckbox } from "../review/review-parts";
import { SlackChannelField, slackChannelError } from "../slack/slack-channel-field";
import { slackUsable, useSlackConnection } from "@/lib/slack-queries";
import { useBots } from "@/lib/queries";

export type RoutineDraft = {
  name: string;
  task: string;
  schedule: RoutineSchedule;
  delivery: RoutineDelivery;
  /** delivery "slack": the channel id. */
  slackChannelId: string | null;
  tier: ModelTier | null;
  /** The hub's description and next runs for `schedule` as it was proposed or saved. */
  description: string;
  nextRuns: string[];
  sourceText: string | null;
  group: string | null;
  skillId: string | null;
  /** L-02: every run gets the independent review. */
  important: boolean;
};

export function draftFromProposal(p: RoutineProposal, sourceText: string | null): RoutineDraft {
  return {
    name: p.name,
    task: p.task,
    schedule: p.schedule,
    delivery: "thread",
    slackChannelId: null,
    tier: null,
    description: p.description,
    nextRuns: p.nextRuns,
    sourceText,
    group: null,
    skillId: null,
    important: false,
  };
}

/** A draft the person schedules themselves (the hub could not read a time out of the text). */
export function manualDraft(name: string, task: string): RoutineDraft {
  const schedule: RoutineSchedule = { kind: "weekly", days: [1, 2, 3, 4, 5], times: ["08:00"] };
  return { name: name.slice(0, 100), task, schedule, delivery: "thread", slackChannelId: null, tier: null, description: describeDraft(schedule), nextRuns: [], sourceText: null, group: null, skillId: null, important: false };
}

export function draftFromRoutine(r: Routine): RoutineDraft {
  return {
    name: r.name,
    task: r.task,
    schedule: r.schedule,
    delivery: r.delivery,
    slackChannelId: r.slackChannelId,
    tier: r.tier,
    description: r.description,
    nextRuns: r.nextRuns,
    sourceText: r.sourceText,
    group: r.group,
    skillId: r.skillId,
    important: r.important,
  };
}

type Preview = { state: "ready" | "loading" | "invalid"; description: string; nextRuns: string[]; error: string | null };

/**
 * The hub's description and next five runs for the schedule as it is being edited
 * (POST /bots/:id/routines/preview), a moment after the last change. The saved or proposed
 * values are shown until the schedule changes.
 */
export function useSchedulePreview(botId: string, schedule: RoutineSchedule, initial: RoutineDraft): Preview {
  const key = JSON.stringify(schedule);
  const local = scheduleError(schedule);
  // The proposal or the saved routine already has the hub's answer for its own schedule.
  const known = sameSchedule(schedule, initial.schedule) && initial.nextRuns.length > 0;
  const [answer, setAnswer] = useState<{ key: string; description: string; nextRuns: string[]; error: string | null } | null>(null);
  useEffect(() => {
    if (local || known) return;
    let gone = false;
    const t = setTimeout(() => {
      api
        .previewRoutine(botId, schedule)
        .then((res) => !gone && setAnswer({ key, description: res.description, nextRuns: res.nextRuns.slice(0, 5), error: null }))
        .catch((err: unknown) => !gone && setAnswer({ key, description: describeDraft(schedule), nextRuns: [], error: errorMessage(err) }));
    }, 250);
    return () => {
      gone = true;
      clearTimeout(t);
    };
    // The key is the schedule's content; the object itself changes on every edit.
  }, [botId, key, local, known]);
  if (local) return { state: "invalid", description: describeDraft(schedule), nextRuns: [], error: local };
  if (known) return { state: "ready", description: initial.description, nextRuns: initial.nextRuns.slice(0, 5), error: null };
  if (answer?.key === key) {
    return answer.error
      ? { state: "invalid", description: answer.description, nextRuns: [], error: answer.error }
      : { state: "ready", description: answer.description, nextRuns: answer.nextRuns, error: null };
  }
  return { state: "loading", description: describeDraft(schedule), nextRuns: [], error: null };
}

const sameSchedule = (a: RoutineSchedule, b: RoutineSchedule) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The hub's proposal (or a saved routine) to adjust and confirm: name, task, schedule
 * (weekdays and times, a day of the month, or an interval), delivery and tier.
 */
/** "Ändra" on a bot's förbättringsförslag: the edited change is accepted, nothing else is saved here. */
export type RoutineProposalMode = { onAccept: (change: Extract<ImprovementChange, { kind: "routine" }>) => Promise<void> };

export function RoutineEditor({
  botId,
  initial,
  routineId,
  suggestionId,
  proposal,
  onDone,
  onCancel,
}: {
  botId: string;
  initial: RoutineDraft;
  /** Set when editing a saved routine (PATCH); otherwise a new one is created. */
  routineId?: string;
  /** "Gör till rutin": the suggestion is marked as made into a routine when saved. */
  suggestionId?: string;
  /**
   * A bot's förslag (L-08): only name, task and schedule can be part of it, so delivery, tier,
   * skill, group and review are not offered; saving accepts the förslag as edited.
   */
  proposal?: RoutineProposalMode;
  onDone: (routine: Routine) => void;
  onCancel: () => void;
}) {
  const qc = useQueryClient();
  const id = useId();
  const [name, setName] = useState(initial.name);
  const [task, setTask] = useState(initial.task);
  const [schedule, setSchedule] = useState<RoutineSchedule>(initial.schedule);
  const [delivery, setDelivery] = useState<RoutineDelivery>(initial.delivery);
  const [slackChannel, setSlackChannel] = useState(initial.slackChannelId ?? "");
  const [tier, setTier] = useState<ModelTier | null>(initial.tier);
  // Slack is offered once the bot has a Slack app; a routine that delivers there keeps the choice.
  const slack = useSlackConnection(botId, !proposal);
  const offerSlack = slackUsable(slack.data) || delivery === "slack";
  const botName = useBots().data?.find((b) => b.id === botId)?.name ?? "boten";
  const [group, setGroup] = useState(initial.group ?? "");
  const [skillId, setSkillId] = useState<string | null>(initial.skillId);
  const [important, setImportant] = useState(initial.important);
  const groups = useGroupOptions();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preview = useSchedulePreview(botId, schedule, initial);
  const invalid =
    scheduleError(schedule) ??
    (!name.trim()
      ? "Ge rutinen ett namn."
      : !task.trim()
        ? "Skriv vad boten ska göra."
        : !proposal && delivery === "slack"
          ? slackChannelError(slackChannel, true)
          : null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (invalid) return setError(invalid);
    setBusy(true);
    setError(null);
    try {
      if (proposal) {
        // The card closes the editor once the hub has accepted.
        await proposal.onAccept({ kind: "routine", name: name.trim(), task: task.trim(), schedule });
        return;
      }
      const body = {
        name: name.trim(),
        task: task.trim(),
        schedule,
        delivery,
        slackChannelId: delivery === "slack" ? slackChannel.trim() : null,
        tier,
        group: group.trim() || null,
        skillId,
        important,
      };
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
        <span className="text-[13.5px] font-medium">Schema</span>
        <ScheduleEditor value={schedule} onChange={setSchedule} idPrefix={id} />
        <div className="rounded-lg border border-line bg-surface-2 px-3 py-2 text-[13px]" data-testid="routine-when" data-state={preview.state}>
          <p className="font-medium" data-testid="routine-description">
            {preview.description}
          </p>
          {preview.state === "invalid" ? (
            <p className="text-text-3">{preview.error}</p>
          ) : preview.nextRuns.length > 0 ? (
            <ol className="text-text-3" data-testid="routine-next-runs" aria-label="Nästa körningar">
              {preview.nextRuns.map((r) => (
                <li key={r} className="tabular" data-testid="routine-next-run">
                  {formatAhead(r)}
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-text-3">{preview.state === "loading" ? "Räknar ut nästa körningar …" : "Inga kommande körningar."}</p>
          )}
        </div>
      </div>
      {!proposal && (
      <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Leverans" htmlFor={`${id}-delivery`} hint={
          delivery === "decision" ? "Boten skriver bara när du behöver fatta ett beslut. Godkännanden visas alltid."
            : delivery === "updates" ? "Boten sammanfattar nya händelser i chatten. Annars är det tyst. Godkännanden visas alltid."
            : delivery === "thread" ? "Varje körning visas i chatten. Välj ett tystare läge för löpande bevakning."
            : "Svaret visas i chatten och skickas även till vald plats."
        }>
          <Select id={`${id}-delivery`} value={delivery} onChange={(e) => setDelivery(e.target.value as RoutineDelivery)} data-testid="routine-delivery">
            {(Object.keys(DELIVERY_LABELS) as RoutineDelivery[]).filter((d) => d !== "slack" || offerSlack).map((d) => (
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
      {delivery === "slack" && <SlackChannelField id={`${id}-slack`} value={slackChannel} onChange={setSlackChannel} botName={botName} testId="routine-slack-channel" />}
      <SkillSelect id={`${id}-skill`} botId={botId} value={skillId} onChange={setSkillId} />
      <ImportantCheckbox id={`${id}-important`} checked={important} onChange={setImportant} what="rutinens" />
      <GroupField id={`${id}-group`} value={group} onChange={setGroup} options={groups} />
      </>
      )}
      <ErrorText error={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={busy} data-testid="routine-save">
          {proposal ? "Godta med ändringarna" : routineId ? "Spara ändringar" : "Spara rutinen"}
        </Button>
        <Button onClick={onCancel} disabled={busy}>
          Avbryt
        </Button>
      </div>
    </form>
  );
}
