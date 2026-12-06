"use client";

import type { Bot, Routine } from "@redaktionen/shared";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { excerpt, formatUsd, formatWhen } from "@/lib/format";
import {
  ROUTINE_RUN_TRIGGER_LABELS,
  SELF_CHECK_STATUS_LABELS,
  SKIP_REASON_LABELS,
} from "@/lib/labels";
import { useRoutineRuns } from "@/lib/proactive-queries";
import { useOpenRun } from "../details/use-open-run";
import { Button } from "../ui/button";
import { ErrorText, TextArea } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { useToast } from "../ui/toast";
import { draftFromProposal, type RoutineDraft, RoutineEditor } from "./routine-editor";
import { HistoryStatus } from "./parts";

/** Plain text → the hub's proposal → adjust → confirm. */
export function NewRoutine({ bot, onDone }: { bot: Bot; onDone?: () => void }) {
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
            onDone?.();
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

export function RoutineHistory({ routine }: { routine: Routine }) {
  const runs = useRoutineRuns(routine.id);
  const openRun = useOpenRun(routine.botId);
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
                onClick={() => openRun(r.runId!)}
                data-testid="routine-run-open"
              >
                Visa uppdraget
              </button>
            )}
          </span>
          {r.skipReason && <span className="text-text-3">Hoppades över: {SKIP_REASON_LABELS[r.skipReason]}.</span>}
          {r.result && <span className="text-text-2" data-testid="routine-run-result">{excerpt(r.result, 200)}</span>}
          {r.error && (
            <span className="text-danger" data-testid={r.error === r.deliveryError ? "delivery-error" : undefined}>
              {r.deliveryError === r.error ? "Kom inte fram till Slack: " : ""}
              {r.error}
            </span>
          )}
          {r.deliveryError && r.deliveryError !== r.error && (
            <span className="text-danger" data-testid="delivery-error">
              {r.deliveryError}
            </span>
          )}
          {r.checkStatus && <span className="text-text-3">{SELF_CHECK_STATUS_LABELS[r.checkStatus]}</span>}
        </li>
      ))}
    </ul>
  );
}


