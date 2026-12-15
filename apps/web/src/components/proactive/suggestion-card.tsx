"use client";

import type { Suggestion } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, CalendarClock, Check, Clock, ExternalLink, Lightbulb, X } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { api, ApiError, errorMessage } from "@/lib/api";
import { formatAhead, formatWhen, fromLocalInput, toLocalInput } from "@/lib/format";
import { SUGGESTION_STATUS_LABELS } from "@/lib/labels";
import { upsertSuggestion, upsertSuggestionRule } from "@/lib/proactive-queries";
import { TaintedBadge } from "../board/board-parts";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { useToast } from "../ui/toast";
import { ErrorText, Select, TextArea, TextInput } from "../ui/field";
import { TimeInput } from "../ui/time-input";
import { draftFromProposal, manualDraft, type RoutineDraft, RoutineEditor } from "./routine-editor";

/** Only web links are links; anything else is shown as text (never fetched or embedded). */
function safeUrl(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

export function Block({ label, children, testId }: { label: string; children: React.ReactNode; testId?: string }) {
  return (
    <div>
      <p className="mb-0.5 text-[12px] font-semibold tracking-wide text-text-3 uppercase">{label}</p>
      <div className="text-[14px] leading-relaxed [overflow-wrap:anywhere]" data-testid={testId}>
        {children}
      </div>
    </div>
  );
}

type Panel = "dismiss" | "snooze" | "routine" | null;

export function SnoozePanel({ onSnooze, busy, testId = "suggestion-snooze" }: { onSnooze: (until: string | undefined) => void; busy: boolean; testId?: string }) {
  const [custom, setCustom] = useState(() => toLocalInput(new Date(Date.now() + 3 * 3600_000)));
  const [error, setError] = useState<string | null>(null);
  const inHours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface-2 p-3" data-testid={testId}>
      <p className="text-[13px] font-medium">Påminn mig</p>
      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" disabled={busy} onClick={() => onSnooze(inHours(1))} data-testid="snooze-hour">
          Om en timme
        </Button>
        <Button size="sm" disabled={busy} onClick={() => onSnooze(undefined)} data-testid="snooze-morning">
          Nästa arbetsmorgon
        </Button>
        <Button size="sm" disabled={busy} onClick={() => onSnooze(inHours(24 * 7))} data-testid="snooze-week">
          Om en vecka
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {/* Date and a 24-hour time field: datetime-local shows AM/PM in English browsers. */}
        <TextInput
          type="date"
          aria-label="Egen dag"
          className="w-auto"
          value={custom.slice(0, 10)}
          onChange={(e) => setCustom(`${e.target.value}T${custom.slice(11)}`)}
          data-testid="snooze-custom-date"
        />
        <TimeInput
          aria-label="Egen tid"
          value={custom.slice(11)}
          onChange={(t) => setCustom((c) => `${c.slice(0, 10)}T${t}`)}
          data-testid="snooze-custom-time"
        />
        <Button
          size="sm"
          disabled={busy}
          onClick={() => {
            const iso = fromLocalInput(custom);
            if (!iso || iso <= new Date().toISOString()) return setError("Välj en tid som inte har passerat.");
            setError(null);
            onSnooze(iso);
          }}
          data-testid="snooze-custom-save"
        >
          Påminn då
        </Button>
      </div>
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    </div>
  );
}

function DismissPanel({ suggestion, onDismiss, busy }: { suggestion: Suggestion; onDismiss: (neverAgain: boolean, rule: string) => void; busy: boolean }) {
  const [neverAgain, setNeverAgain] = useState(false);
  const [rule, setRule] = useState("");
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface-2 p-3" data-testid="suggestion-dismiss">
      <label className="flex items-center gap-2 text-[13.5px]">
        <input type="checkbox" checked={neverAgain} onChange={(e) => setNeverAgain(e.target.checked)} data-testid="dismiss-never-again" />
        Föreslå inte sånt här igen
      </label>
      {neverAgain && (
        <div className="flex flex-col gap-1">
          <label htmlFor={`rule-${suggestion.id}`} className="text-[12.5px] text-text-3">
            Med egna ord (valfritt) – annars används förslagets rubrik
          </label>
          <TextArea
            id={`rule-${suggestion.id}`}
            rows={2}
            maxLength={1000}
            value={rule}
            onChange={(e) => setRule(e.target.value)}
            placeholder={suggestion.title}
            data-testid="dismiss-rule"
          />
        </div>
      )}
      <Button size="sm" variant="secondary" className="self-start" disabled={busy} onClick={() => onDismiss(neverAgain, rule.trim())} data-testid="dismiss-confirm">
        Avfärda
      </Button>
    </div>
  );
}

/**
 * A suggestion from a bot's scan: what, why, the sources as plain links (never fetched or
 * embedded) and the suggested action. Godta / Avfärda / Senare / Gör till rutin.
 */
export function SuggestionCard({ suggestion, context }: { suggestion: Suggestion; context?: React.ReactNode }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [panel, setPanel] = useState<Panel>(null);
  const [tier, setTier] = useState<"standard" | "heavy">("standard");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [routineDraft, setRoutineDraft] = useState<RoutineDraft | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [routineNote, setRoutineNote] = useState<string | null>(null);
  const answerable = suggestion.status === "open" || suggestion.status === "snoozed";

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const accept = () =>
    act(async () => {
      const res = await api.acceptSuggestion(suggestion.id, { tier });
      upsertSuggestion(qc, res.suggestion);
      setPanel(null);
    });
  const dismiss = (neverAgain: boolean, rule: string) =>
    act(async () => {
      const res = await api.dismissSuggestion(suggestion.id, neverAgain ? { neverAgain: true, ...(rule ? { rule } : {}) } : {});
      upsertSuggestion(qc, res.suggestion);
      if (res.rule) {
        upsertSuggestionRule(qc, res.rule);
        setDone(`Avfärdat. ${suggestion.botName} föreslår inte sånt här igen: ”${res.rule.text}”.`);
      }
      setPanel(null);
    });
  const snooze = (until: string | undefined) =>
    act(async () => {
      const res = await api.snoozeSuggestion(suggestion.id, until);
      upsertSuggestion(qc, res.suggestion);
      setPanel(null);
    });
  const toRoutine = () =>
    act(async () => {
      try {
        const res = await api.suggestionRoutine(suggestion.id);
        upsertSuggestion(qc, res.suggestion);
        setRoutineDraft(draftFromProposal(res.proposal, null));
        setRoutineNote(null);
      } catch (err) {
        // No time in the action: the person picks the schedule (the hub's explanation is shown).
        if (!(err instanceof ApiError && err.code === "suggestion_no_schedule")) throw err;
        setRoutineDraft(manualDraft(suggestion.title, suggestion.action));
        setRoutineNote("Förslaget säger inget om när det ska göras. Välj schemat här nedan.");
      }
      setPanel("routine");
    });

  const sources = suggestion.sources;
  if (suggestion.sourceProposal) {
    return (
      <section className="flex min-w-0 flex-col gap-2.5 rounded-2xl rounded-tl-md border border-line bg-surface px-4 py-3"
        data-testid="suggestion-card" data-suggestion-id={suggestion.id} data-status={suggestion.status} aria-label={`Källförslag från ${suggestion.botName}`}>
        {context}
        <div className="flex items-center justify-between gap-2 text-[12.5px] text-text-3">
          <span>{suggestion.botName}</span>
          <span>{formatWhen(suggestion.createdAt)}</span>
        </div>
        <p className="text-[15px] leading-relaxed" data-testid="suggestion-title">{suggestion.title}</p>
        <p className="text-[14px] leading-relaxed text-text-2 [overflow-wrap:anywhere]" data-testid="suggestion-why">{suggestion.why}</p>
        <ul className="space-y-1 text-[13.5px]" data-testid="suggestion-sources">
          {sources.map((source) => {
            const href = safeUrl(source.url);
            return <li key={source.url} className="[overflow-wrap:anywhere]">
              {href ? <a href={href} target="_blank" rel="noopener noreferrer nofollow" referrerPolicy="no-referrer"
                className="text-accent-text underline underline-offset-2" data-testid="suggestion-source-link">{href}</a> : source.title}
            </li>;
          })}
        </ul>
        {answerable ? (
          <div className="flex flex-wrap gap-2" data-testid="suggestion-actions">
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void accept()} data-testid="suggestion-accept">
              Ja, lägg till {sources.length === 1 ? "källan" : `alla ${sources.length}`}
            </Button>
            <Button size="sm" disabled={busy} onClick={() => void dismiss(false, "")} data-testid="suggestion-dismiss-open">Nej tack</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setPanel(panel === "snooze" ? null : "snooze")}
              aria-expanded={panel === "snooze"} data-testid="suggestion-snooze-open">Senare</Button>
          </div>
        ) : (
          <p role="status" className="text-[13px] text-text-2">
            {suggestion.status === "accepted" ? "Tillagt i bevakningen från nästa kontroll." : "Avfärdat."}
          </p>
        )}
        {answerable && panel === "snooze" && <SnoozePanel onSnooze={(u) => void snooze(u)} busy={busy} />}
        {suggestion.status === "snoozed" && suggestion.snoozedUntil && <p className="text-[13px] text-text-3">Tillbaka {formatAhead(suggestion.snoozedUntil)}</p>}
        <ErrorText error={error} />
      </section>
    );
  }
  return (
    <section
      className={`overflow-hidden rounded-xl border bg-surface ${answerable && suggestion.status === "open" ? "border-accent/40" : "border-line"}`}
      data-testid="suggestion-card"
      data-suggestion-id={suggestion.id}
      data-status={suggestion.status}
      aria-label={`Förslag: ${suggestion.title}`}
    >
      {context}
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 bg-surface-2 px-4 py-2 text-[13px] text-text-3">
        <Lightbulb className="size-4 shrink-0 text-accent-text" aria-hidden />
        <span className="font-medium text-text-2">Förslag från {suggestion.botName}</span>
        {suggestion.urgent && (
          <Badge tone="danger">
            <span data-testid="suggestion-urgent" title={suggestion.urgentReason ?? undefined}>
              Brådskande
            </span>
          </Badge>
        )}
        <TaintedBadge />
        {suggestion.status !== "open" && (
          <Badge>
            <span data-testid="suggestion-status">{SUGGESTION_STATUS_LABELS[suggestion.status]}</span>
          </Badge>
        )}
        <span className="ml-auto">{formatWhen(suggestion.createdAt)}</span>
      </header>
      <div className="flex flex-col gap-2.5 px-4 py-3">
        <h3 className="text-[15px] leading-snug font-semibold" data-testid="suggestion-title">
          {suggestion.title}
        </h3>
        <Block label="Varför" testId="suggestion-why">
          {suggestion.why}
          {suggestion.urgent && suggestion.urgentReason && (
            <span className="mt-0.5 block text-[13px] text-danger">Brådskande enligt din regel: {suggestion.urgentReason}</span>
          )}
        </Block>
        {sources.length > 0 && (
          <Block label="Källor">
            <ul className="flex flex-col gap-0.5" data-testid="suggestion-sources">
              {sources.map((s, i) => {
                const href = safeUrl(s.url);
                return (
                  <li key={i} className="flex min-w-0 items-center gap-1 text-[13.5px]">
                    {href ? (
                      <a
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer nofollow"
                        referrerPolicy="no-referrer"
                        className="inline-flex min-w-0 items-center gap-1 text-accent-text hover:underline"
                        data-testid="suggestion-source-link"
                      >
                        <span className="truncate">{s.title}</span>
                        <ExternalLink className="size-3 shrink-0" aria-hidden />
                      </a>
                    ) : (
                      <span className="text-text-2">{s.title}</span>
                    )}
                  </li>
                );
              })}
            </ul>
            <p className="mt-0.5 text-[12px] text-text-3">Länkarna öppnas hos källan. Stringer hämtar eller bäddar aldrig in dem.</p>
          </Block>
        )}
        <Block label="Föreslagen åtgärd" testId="suggestion-action">
          {suggestion.action}
        </Block>
        {suggestion.boardPostId && (
          <Link
            href={`/anslagstavla/${suggestion.boardPostId}`}
            className="inline-flex items-center gap-0.5 self-start text-[13px] font-medium text-accent-text hover:underline"
          >
            Inlägget på anslagstavlan
            <ArrowUpRight className="size-3" aria-hidden />
          </Link>
        )}

        {suggestion.status === "snoozed" && suggestion.snoozedUntil && (
          <p className="flex items-center gap-1 text-[13px] text-text-3" data-testid="suggestion-snoozed">
            <Clock className="size-3.5" aria-hidden />
            Tillbaka {formatAhead(suggestion.snoozedUntil)}
          </p>
        )}
        {suggestion.status === "accepted" && (
          <p className="flex flex-wrap items-center gap-x-2 text-[13px] text-ok" data-testid="suggestion-accepted">
            <Check className="size-3.5" aria-hidden />
            Godtaget – {suggestion.botName} arbetar med det i sin tråd.
            <Link href={`/bot/${suggestion.botId}`} className="font-medium text-accent-text hover:underline">
              Till tråden
            </Link>
          </p>
        )}
        {suggestion.status === "routine" && (
          <p className="flex items-center gap-1 text-[13px] text-ok">
            <CalendarClock className="size-3.5" aria-hidden />
            Blev en rutin.
          </p>
        )}
        {done && (
          <p role="status" className="text-[13px] text-text-2" data-testid="suggestion-done">
            {done}
          </p>
        )}

        <ErrorText error={error} />

        {panel === "routine" && routineDraft ? (
          <div className="rounded-lg border border-accent/40 p-3" data-testid="suggestion-routine">
            {routineNote ? (
              <p className="mb-2 text-[13px] text-text-2" data-testid="suggestion-routine-note">
                {routineNote}
              </p>
            ) : (
              <p className="mb-2 text-[13px] text-text-2">Ett förslag på rutin utifrån åtgärden. Ändra och spara.</p>
            )}
            <RoutineEditor
              botId={suggestion.botId}
              initial={routineDraft}
              suggestionId={suggestion.id}
              onCancel={() => {
                setPanel(null);
                setRoutineDraft(null);
              }}
              onDone={(r) => {
                setPanel(null);
                setRoutineDraft(null);
                setDone(`Rutinen ”${r.name}” är sparad (${r.description}).`);
                toast.info(`Rutinen ”${r.name}” är sparad hos ${suggestion.botName}.`);
              }}
            />
          </div>
        ) : (
          answerable && (
            <>
              <div className="flex flex-wrap items-center gap-2" data-testid="suggestion-actions">
                <span className="inline-flex items-center gap-1">
                  <Button variant="primary" size="sm" disabled={busy} onClick={() => void accept()} data-testid="suggestion-accept">
                    <Check className="size-3.5" aria-hidden />
                    Godta
                  </Button>
                  <Select
                    aria-label="Nivå när boten gör det"
                    className="h-7 w-auto py-0 text-[13px]"
                    value={tier}
                    onChange={(e) => setTier(e.target.value === "heavy" ? "heavy" : "standard")}
                    data-testid="suggestion-tier"
                  >
                    <option value="standard">Standard</option>
                    <option value="heavy">Tung</option>
                  </Select>
                </span>
                <Button size="sm" disabled={busy} aria-expanded={panel === "dismiss"} onClick={() => setPanel(panel === "dismiss" ? null : "dismiss")} data-testid="suggestion-dismiss-open">
                  <X className="size-3.5" aria-hidden />
                  Avfärda
                </Button>
                <Button size="sm" disabled={busy} aria-expanded={panel === "snooze"} onClick={() => setPanel(panel === "snooze" ? null : "snooze")} data-testid="suggestion-snooze-open">
                  <Clock className="size-3.5" aria-hidden />
                  Senare
                </Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void toRoutine()} data-testid="suggestion-routine-open">
                  <CalendarClock className="size-3.5" aria-hidden />
                  Gör till rutin
                </Button>
              </div>
              {panel === "dismiss" && <DismissPanel suggestion={suggestion} onDismiss={(n, r) => void dismiss(n, r)} busy={busy} />}
              {panel === "snooze" && <SnoozePanel onSnooze={(u) => void snooze(u)} busy={busy} />}
            </>
          )
        )}
      </div>
    </section>
  );
}
