"use client";

import type { Bot, ImprovementProposal, Reflection } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Play } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { formatDay, formatFull, formatRelative, formatUsd } from "@/lib/format";
import { setReflectionSettings, upsertReflection, useImprovements, useReflections, useReflectionSettings } from "@/lib/improvement-queries";
import { IMPROVEMENT_STATUS_LABELS, PROACTIVE_SKIP_LABELS, WEEKDAYS } from "@/lib/labels";
import { Button } from "../ui/button";
import { ErrorText, Select } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { TimeInput } from "../ui/time-input";
import { useOpenRun } from "../details/use-open-run";
import { ImprovementCard, kindLabel } from "./improvement-card";

/** The summary line under Inställningar → Veckoreflektion. */
export function useReflectionSummary(bot: Bot): string {
  const settings = useReflectionSettings(bot.id);
  if (!settings.data) return "…";
  const s = settings.data;
  if (!s.enabled) return "Av";
  return s.nextReflectionAt ? `${s.description} · nästa ${formatRelative(s.nextReflectionAt)}` : s.description;
}

const STATUS_TEXT: Record<Reflection["status"], string> = {
  running: "Pågår",
  done: "Klar",
  failed: "Misslyckades",
  stopped: "Stoppad",
  empty: "Inget att gå igenom",
  skipped: "Hoppades över",
};

/**
 * Inställningar → Veckoreflektion (L-04): once a week the bot goes through its week and leaves
 * förslag, which are decided in Väntar på dig. On/off, when, "Kör nu" and the history.
 */
export function ReflectionSettingsSection({ bot }: { bot: Bot }) {
  const qc = useQueryClient();
  const settings = useReflectionSettings(bot.id);
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  if (settings.isPending) return <Spinner className="size-4 text-text-3" label="Laddar" />;
  if (settings.error) return <ErrorText error={errorMessage(settings.error)} />;
  const s = settings.data;

  const save = async (body: Parameters<typeof api.updateReflection>[1]) => {
    setBusy(true);
    setError(null);
    try {
      setReflectionSettings(qc, (await api.updateReflection(bot.id, body)).settings);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const runNow = async () => {
    setRunning(true);
    setError(null);
    setNote(null);
    try {
      const { reflection } = await api.runReflection(bot.id);
      upsertReflection(qc, reflection);
      if (reflection.status === "skipped") setNote(`Startade inte. ${reflection.skipReason ? PROACTIVE_SKIP_LABELS[reflection.skipReason] : ""}`.trim());
      else if (reflection.status === "empty") setNote(reflection.summary ?? "Det fanns inget att gå igenom den här veckan.");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="flex flex-col gap-4" data-testid="reflection-settings" data-enabled={s.enabled}>
      <div className="flex items-start gap-3">
        <p className="min-w-0 flex-1 text-[13px] text-text-2">
          En gång i veckan går {bot.name} igenom veckans uppdrag och lämnar förslag. Inget ändras förrän du godtar ett förslag.
        </p>
        <Switch label={`Veckoreflektion för ${bot.name}`} checked={s.enabled} disabled={busy} onCheckedChange={(v) => void save({ enabled: v })} />
      </div>
      {s.enabled && (
        <div className="flex flex-wrap items-center gap-2 text-[13.5px]">
          <label htmlFor={`reflection-day-${bot.id}`} className="text-text-2">
            Varje
          </label>
          <Select
            id={`reflection-day-${bot.id}`}
            className="h-8 w-auto [field-sizing:content] pr-7"
            value={String(s.day)}
            disabled={busy}
            onChange={(e) => void save({ day: Number(e.target.value) })}
            data-testid="reflection-day"
          >
            {WEEKDAYS.map((d) => (
              <option key={d.day} value={d.day}>
                {d.long}
              </option>
            ))}
          </Select>
          <label htmlFor={`reflection-time-${bot.id}`} className="text-text-2">
            kl.
          </label>
          <TimeInput
            id={`reflection-time-${bot.id}`}
            className="h-8"
            value={s.time}
            disabled={busy}
            onCommit={(t) => t !== s.time && void save({ time: t })}
            data-testid="reflection-time"
          />
          {s.nextReflectionAt && (
            <span className="text-[12.5px] text-text-3" title={formatFull(s.nextReflectionAt)} data-testid="reflection-next">
              Nästa {formatRelative(s.nextReflectionAt)}
            </span>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={running} onClick={() => void runNow()} data-testid="reflection-run">
          {running ? <Spinner className="size-3" /> : <Play className="size-3" aria-hidden />}
          Kör nu
        </Button>
        <span className="text-[12.5px] text-text-3">Går igenom de senaste sju dagarna.</span>
      </div>
      {note && (
        <p role="status" className="text-[13px] text-text-2" data-testid="reflection-note">
          {note}
        </p>
      )}
      <ErrorText error={error} />
      <ReflectionHistory bot={bot} />
    </div>
  );
}

function ReflectionHistory({ bot }: { bot: Bot }) {
  const reflections = useReflections(bot.id);
  const [open, setOpen] = useState<string | null>(null);
  if (reflections.isPending) return <Spinner className="size-4 text-text-3" label="Laddar historik" />;
  if (reflections.error) return <ErrorText error={errorMessage(reflections.error)} />;
  return (
    <div className="flex flex-col gap-1.5">
      <h4 className="text-[13.5px] font-semibold">Historik</h4>
      {reflections.data.length === 0 ? (
        <p className="text-[13px] text-text-3" data-testid="reflection-history-empty">
          Ingen veckoreflektion än.
        </p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line" data-testid="reflection-history">
          {reflections.data.map((r) => (
            <ReflectionRow key={r.id} bot={bot} reflection={r} open={open === r.id} onToggle={() => setOpen(open === r.id ? null : r.id)} />
          ))}
        </ul>
      )}
    </div>
  );
}

function ReflectionRow({ bot, reflection: r, open, onToggle }: { bot: Bot; reflection: Reflection; open: boolean; onToggle: () => void }) {
  const short = r.status === "running" ? "Går igenom veckan …" : r.summary ? r.summary.split("\n")[0]! : STATUS_TEXT[r.status];
  return (
    <li data-testid="reflection-row" data-status={r.status} data-reflection-id={r.id}>
      <button type="button" aria-expanded={open} onClick={onToggle} className="flex w-full items-start gap-2.5 px-3 py-2 text-left hover:bg-surface-2" data-testid="reflection-row-toggle">
        <ChevronRight className={`mt-1 size-3 shrink-0 text-text-3 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 text-[13.5px]">
            <span className="font-medium" title={formatFull(r.createdAt)}>
              {formatDay(r.createdAt)}
            </span>
            {r.status === "running" && <Spinner className="size-3 text-text-3" />}
            <span className="text-text-3" data-testid="reflection-count">
              {r.proposalCount === 0 ? "inga förslag" : `${r.proposalCount} förslag`}
            </span>
            {r.manual && <span className="text-[12.5px] text-text-3">Kört för hand</span>}
          </span>
          {/* Opened, the summary is below in full; only a status other than Klar is said here. */}
          {(!open || r.status !== "done") && (
            <span className={`block text-[13px] text-text-2 ${open ? "" : "truncate"}`} data-testid="reflection-summary">
              {open ? STATUS_TEXT[r.status] : short}
            </span>
          )}
        </span>
      </button>
      {open && <ReflectionDetail bot={bot} reflection={r} />}
    </li>
  );
}

/** One förslag of the reflection: a line that opens to its card (where an accepted one can be undone). */
function ProposalRow({ proposal: p }: { proposal: ImprovementProposal }) {
  const [open, setOpen] = useState(false);
  return (
    <li data-testid="reflection-proposal" data-status={p.status} data-kind={p.kind}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-baseline gap-2 rounded px-1 text-left hover:bg-surface-2" data-testid="reflection-proposal-toggle">
        <ChevronRight className={`size-3 shrink-0 self-center text-text-3 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
        <span className="shrink-0 text-[12.5px] text-text-3">{kindLabel(p)}</span>
        <span className="min-w-0 flex-1 truncate">{p.title}</span>
        <span className="shrink-0 text-[12.5px] text-text-3">{IMPROVEMENT_STATUS_LABELS[p.status]}</span>
      </button>
      {open && (
        <div className="mt-1.5 mb-1">
          <ImprovementCard proposal={p} />
        </div>
      )}
    </li>
  );
}

function ReflectionDetail({ bot, reflection: r }: { bot: Bot; reflection: Reflection }) {
  const improvements = useImprovements(bot.id);
  const openRun = useOpenRun(bot.id);
  const mine = (improvements.data ?? []).filter((p) => p.reflectionId === r.id);
  return (
    <div className="flex flex-col gap-2 px-3 pb-3 pl-8 text-[13.5px]" data-testid="reflection-detail">
      {r.summary && <p className="whitespace-pre-wrap text-text [overflow-wrap:anywhere]">{r.summary}</p>}
      {r.status === "skipped" && r.skipReason && <p className="text-text-3">{PROACTIVE_SKIP_LABELS[r.skipReason]}</p>}
      {mine.length > 0 && (
        <ul className="flex flex-col gap-1" data-testid="reflection-proposals">
          {mine.map((p) => (
            <ProposalRow key={p.id} proposal={p} />
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-3 text-[13px]">
        {mine.some((p) => p.status === "open") && (
          <Link href={`/vantar?bot=${encodeURIComponent(bot.id)}`} className="font-medium text-accent-text hover:underline" data-testid="reflection-to-inbox">
            Besvara i Väntar på dig
          </Link>
        )}
        {r.runId && (
          <button type="button" className="font-medium text-accent-text hover:underline" onClick={() => openRun(r.runId!)}>
            Visa uppdraget
          </button>
        )}
        {r.costUsd > 0 && <span className="tabular text-text-3">{formatUsd(r.costUsd)}</span>}
      </div>
    </div>
  );
}
