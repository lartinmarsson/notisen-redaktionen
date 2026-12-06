"use client";

import type { Bot, Routine } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Pause, Pencil, Play, Trash2, Zap } from "lucide-react";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { excerpt, formatAhead, formatUsd, formatWhen } from "@/lib/format";
import {
  DELIVERY_LABELS,
  ROUTINE_RUN_TRIGGER_LABELS,
  SELF_CHECK_STATUS_LABELS,
  SKIP_REASON_LABELS,
  TIER_LABELS,
} from "@/lib/labels";
import { removeRoutine, upsertRoutine, upsertRoutineRun, useRoutineRuns, useRoutines } from "@/lib/proactive-queries";
import { useShell } from "../shell/shell-context";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ErrorText, TextArea } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { useToast } from "../ui/toast";
import { draftFromProposal, draftFromRoutine, type RoutineDraft, RoutineEditor } from "./routine-editor";
import { HistoryStatus, SectionHeading } from "./parts";

/** Plain text → the hub's proposal → adjust → confirm. */
function NewRoutine({ bot }: { bot: Bot }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<RoutineDraft | null>(null);
  const toast = useToast();

  const parse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.parseRoutine(bot.id, text.trim());
      setDraft(draftFromProposal(res.proposal, text.trim()));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (draft) {
    return (
      <section className="rounded-xl border border-accent/40 bg-surface p-3.5" data-testid="routine-proposal" aria-label="Förslag på rutin">
        <p className="mb-3 text-[13px] text-text-2">
          Så här tolkade Redaktionen det du skrev. Ändra det som inte stämmer och spara.
        </p>
        <RoutineEditor
          botId={bot.id}
          initial={draft}
          onCancel={() => setDraft(null)}
          onDone={(r) => {
            setDraft(null);
            setText("");
            toast.info(`Rutinen ”${r.name}” är sparad.`);
          }}
        />
      </section>
    );
  }

  return (
    <form onSubmit={(e) => void parse(e)} className="flex flex-col gap-2" data-testid="routine-new">
      <label htmlFor={`routine-text-${bot.id}`} className="text-[13px] font-medium">
        Ny rutin
      </label>
      <TextArea
        id={`routine-text-${bot.id}`}
        rows={2}
        maxLength={4000}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="varje fredag 15.00: sammanställ veckans annonsintäkter"
        data-testid="routine-text"
      />
      <p className="text-xs text-text-3">Skriv när och vad, med kolon emellan. Inget sparas förrän du har sett förslaget.</p>
      {error && (
        <div data-testid="routine-parse-error">
          <ErrorText error={error} />
        </div>
      )}
      <Button type="submit" className="self-start" disabled={busy || !text.trim()} data-testid="routine-parse">
        {busy ? "Tolkar …" : "Tolka"}
      </Button>
    </form>
  );
}

function RoutineHistory({ routine }: { routine: Routine }) {
  const runs = useRoutineRuns(routine.id);
  const shell = useShell();
  if (runs.isPending) return <Spinner className="size-4 text-text-3" label="Laddar historik" />;
  if (runs.error) return <p className="text-xs text-danger">{errorMessage(runs.error)}</p>;
  if (runs.data.length === 0) return <p className="text-xs text-text-3">Rutinen har inte körts än.</p>;
  return (
    <ul className="flex flex-col divide-y divide-line" data-testid="routine-history">
      {runs.data.map((r) => (
        <li key={r.id} className="flex flex-col gap-0.5 py-1.5 text-[12.5px]" data-testid="routine-run-row" data-status={r.status}>
          <span className="flex flex-wrap items-center gap-x-2">
            <span className="tabular">{formatWhen(r.startedAt ?? r.scheduledFor)}</span>
            <HistoryStatus status={r.status} />
            <span className="text-text-3">{ROUTINE_RUN_TRIGGER_LABELS[r.trigger]}</span>
            {r.costUsd > 0 && <span className="tabular text-text-3">{formatUsd(r.costUsd)}</span>}
            {r.runId && (
              <button
                type="button"
                className="ml-auto font-medium text-accent-text hover:underline"
                onClick={() => shell.openDetails("log", r.runId!)}
                data-testid="routine-run-open"
              >
                Visa uppdraget
              </button>
            )}
          </span>
          {r.skipReason && <span className="text-text-3">Hoppades över: {SKIP_REASON_LABELS[r.skipReason]}.</span>}
          {r.result && <span className="text-text-2" data-testid="routine-run-result">{excerpt(r.result, 200)}</span>}
          {r.error && <span className="text-danger">{r.error}</span>}
          {r.deliveryError && <span className="text-danger">{r.deliveryError}</span>}
          {r.checkStatus && <span className="text-text-3">{SELF_CHECK_STATUS_LABELS[r.checkStatus]}</span>}
        </li>
      ))}
    </ul>
  );
}

function RoutineRow({ routine }: { routine: Routine }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const paused = routine.status === "paused";

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  };

  if (editing) {
    return (
      <li className="py-3" data-testid="routine-row" data-routine-id={routine.id}>
        <RoutineEditor
          botId={routine.botId}
          routineId={routine.id}
          initial={draftFromRoutine(routine)}
          onCancel={() => setEditing(false)}
          onDone={() => setEditing(false)}
        />
      </li>
    );
  }

  return (
    <li className="flex flex-col gap-1.5 py-3" data-testid="routine-row" data-routine-id={routine.id} data-status={routine.status}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-[14px] font-semibold" data-testid="routine-row-name">
          {routine.name}
        </span>
        {paused ? (
          <Badge tone={routine.pausedReason === "failures" ? "danger" : "neutral"}>
            <span data-testid="routine-status">{routine.pausedReason === "failures" ? "Pausad efter tre fel" : "Pausad"}</span>
          </Badge>
        ) : (
          <Badge tone="ok">
            <span data-testid="routine-status">Aktiv</span>
          </Badge>
        )}
        {routine.proposedByBot && <Badge>Föreslagen av boten</Badge>}
      </div>
      <p className="text-[12.5px] text-text-2" data-testid="routine-row-description">
        {routine.description}
      </p>
      <p className="text-[12.5px] text-text-3">{excerpt(routine.task, 160)}</p>
      <p className="text-[12px] text-text-3">
        {routine.nextRunAt ? (
          <span data-testid="routine-next">Nästa: {formatAhead(routine.nextRunAt)}</span>
        ) : (
          <span>Ingen körning planerad medan den är pausad</span>
        )}
        {routine.lastRunAt && <> · Senast: {formatWhen(routine.lastRunAt)}</>}
        {" · "}
        {DELIVERY_LABELS[routine.delivery]}
        {routine.tier && <> · {TIER_LABELS[routine.tier]}</>}
      </p>
      {routine.consecutiveFailures > 0 && !paused && (
        <p className="text-[12px] text-attention">
          {routine.consecutiveFailures} misslyckade körningar i rad. Efter tre pausas rutinen.
        </p>
      )}
      {confirmDelete ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-[13px]">
          <span>Radera rutinen ”{routine.name}”? Historiken försvinner också.</span>
          <Button
            size="sm"
            variant="danger"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                await api.deleteRoutine(routine.id);
                removeRoutine(qc, routine.botId, routine.id);
              })
            }
            data-testid="routine-delete-confirm"
          >
            Radera
          </Button>
          <Button size="sm" onClick={() => setConfirmDelete(false)}>
            Avbryt
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-1">
          <Button
            size="sm"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                const res = await api.runRoutine(routine.id);
                upsertRoutineRun(qc, res.run);
                setOpen(true);
                if (res.run.status === "skipped" && res.run.skipReason) {
                  toast.info(`Körningen hoppades över: ${SKIP_REASON_LABELS[res.run.skipReason]}.`);
                }
              })
            }
            data-testid="routine-run-now"
          >
            <Zap className="size-3.5" aria-hidden />
            Kör nu
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                const res = paused ? await api.resumeRoutine(routine.id) : await api.pauseRoutine(routine.id);
                upsertRoutine(qc, res.routine);
              })
            }
            data-testid="routine-pause-toggle"
          >
            {paused ? <Play className="size-3.5" aria-hidden /> : <Pause className="size-3.5" aria-hidden />}
            {paused ? "Återuppta" : "Pausa"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setEditing(true)} data-testid="routine-edit">
            <Pencil className="size-3.5" aria-hidden />
            Ändra
          </Button>
          <Button size="sm" variant="ghost" className="text-danger hover:text-danger" onClick={() => setConfirmDelete(true)} data-testid="routine-delete">
            <Trash2 className="size-3.5" aria-hidden />
            Radera
          </Button>
        </div>
      )}
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="inline-flex items-center gap-1 self-start rounded text-[12.5px] font-medium text-text-2 hover:text-text"
        data-testid="routine-history-toggle"
      >
        <ChevronRight className={`size-3 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
        Historik
      </button>
      {open && (
        <div className="ml-4 rounded-lg border border-line bg-surface-2 px-3 py-1">
          <RoutineHistory routine={routine} />
        </div>
      )}
    </li>
  );
}

/** A bot's routines: tasks on a schedule (Europe/Stockholm). */
export function RoutinesTab({ bot }: { bot: Bot }) {
  const routines = useRoutines(bot.id);
  return (
    <div className="flex flex-col gap-5" data-testid="routines-tab">
      <SectionHeading
        title="Rutiner"
        text={`Uppgifter som ${bot.name} gör på ett schema, i svensk tid. Svaret kommer i tråden.`}
      />
      <NewRoutine bot={bot} />
      {routines.isPending ? (
        <Spinner className="size-4 text-text-3" label="Laddar rutiner" />
      ) : routines.error ? (
        <p role="alert" className="text-sm text-danger">
          {errorMessage(routines.error)}
        </p>
      ) : routines.data.length === 0 ? (
        <p className="text-[13px] text-text-3">{bot.name} har inga rutiner än.</p>
      ) : (
        <ul className="divide-y divide-line" data-testid="routine-list">
          {routines.data.map((r) => (
            <RoutineRow key={r.id} routine={r} />
          ))}
        </ul>
      )}
    </div>
  );
}
