"use client";

import { DEFAULT_PROACTIVE_BUDGET_USD, SUGGESTIONS_SHOWN_PER_DAY, type Bot, type RoutineSchedule, type ScanSettings, type SuggestionRule } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Pencil, Trash2, Zap } from "lucide-react";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { formatAhead, formatUsd, formatWhen, stockholmDay } from "@/lib/format";
import { PROACTIVE_SKIP_LABELS, RUN_STATUS_LABELS } from "@/lib/labels";
import {
  removeSuggestionRule,
  setScan,
  upsertSuggestionRule,
  useBotSuggestions,
  useScan,
  useScans,
  useSuggestionRules,
} from "@/lib/proactive-queries";
import { qk, refresh } from "@/lib/queries";
import { useSyncedDraft } from "../details/use-synced-draft";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ErrorText, Field, TextArea, TextInput } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { useToast } from "../ui/toast";
import { SectionHeading } from "./parts";
import { ScheduleEditor, scheduleError } from "./schedule-editor";
import { SuggestionCard } from "./suggestion-card";

function ScanHistory({ bot }: { bot: Bot }) {
  const scans = useScans(bot.id);
  if (scans.isPending) return <Spinner className="size-4 text-text-3" label="Laddar historik" />;
  if (scans.error) return <p className="text-xs text-danger">{errorMessage(scans.error)}</p>;
  if (scans.data.length === 0) return <p className="text-xs text-text-3">Ingen genomsökning har körts än.</p>;
  return (
    <ul className="flex flex-col divide-y divide-line" data-testid="scan-history">
      {scans.data.map((s) => (
        <li key={s.runId} className="flex flex-wrap items-center gap-x-2 py-1.5 text-[12.5px]" data-testid="scan-row" data-status={s.status}>
          <span className="tabular">{formatWhen(s.createdAt)}</span>
          <Badge tone={s.status === "failed" ? "danger" : s.status === "completed" ? "ok" : "accent"}>{RUN_STATUS_LABELS[s.status]}</Badge>
          {s.manual && <span className="text-text-3">Kör nu</span>}
          <span className="text-text-2" data-testid="scan-row-count">
            {s.suggestions === 1 ? "1 förslag" : `${s.suggestions} förslag`}
          </span>
          <span className="tabular text-text-3">{formatUsd(s.costUsd)}</span>
          {s.error && <span className="w-full text-danger">{s.error}</span>}
        </li>
      ))}
    </ul>
  );
}

function ScanSettingsForm({ bot, scan }: { bot: Bot; scan: ScanSettings }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [editingSchedule, setEditingSchedule] = useState(false);
  const [schedule, setSchedule] = useState<RoutineSchedule>(scan.schedule);
  const [budget, setBudget, budgetDirty] = useSyncedDraft(scan.dailyBudgetUsd === null ? "" : String(scan.dailyBudgetUsd));
  const [rule, setRule, ruleDirty] = useSyncedDraft(scan.urgentRule ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);

  const save = async (body: Parameters<typeof api.updateScan>[1]) => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.updateScan(bot.id, body);
      setScan(qc, res.scan);
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const runNow = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.runScan(bot.id);
      if (res.skipped) toast.info(`Genomsökningen startade inte. ${PROACTIVE_SKIP_LABELS[res.skipped]}`);
      else toast.info(`${bot.name} söker igenom sitt område.`);
      setHistoryOpen(true);
      void refresh(qc, { queryKey: qk.scans(bot.id) });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const share = scan.dailyBudgetUsd ? Math.min(1, scan.spentTodayUsd / scan.dailyBudgetUsd) : 0;
  return (
    <div className="flex flex-col gap-4" data-testid="scan-settings" data-enabled={scan.enabled}>
      <div className="flex items-start gap-3">
        <Switch
          checked={scan.enabled}
          onCheckedChange={(v) => void save({ enabled: v })}
          label="Genomsökning"
          disabled={busy}
          id={`scan-enabled-${bot.id}`}
        />
        <label htmlFor={`scan-enabled-${bot.id}`} className="text-[13px]">
          <span className="font-medium">Sök igenom området</span>
          <span className="block text-[12.5px] text-text-3">
            {bot.name} letar på schema efter sådant i sitt område som behöver göras, och lämnar förslag. Den får bara läsa, aldrig ändra
            något.
          </span>
        </label>
      </div>

      <div className="rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px]" data-testid="scan-when">
        <p className="font-medium">{scan.description}</p>
        <p className="text-text-3">
          {scan.enabled && scan.nextScanAt ? `Nästa: ${formatAhead(scan.nextScanAt)}` : scan.enabled ? "Ingen planerad" : "Avstängd"}
          {scan.lastScanAt && ` · senast ${formatWhen(scan.lastScanAt)}`}
        </p>
        {scan.pausedUntil && (
          <p className="text-attention" data-testid="scan-paused">
            Pausad tills {formatAhead(scan.pausedUntil)}: den proaktiva budgeten är slut för i dag.
          </p>
        )}
        {!editingSchedule && (
          <button
            type="button"
            className="mt-1 font-medium text-accent-text hover:underline"
            onClick={() => {
              setSchedule(scan.schedule);
              setEditingSchedule(true);
            }}
            data-testid="scan-schedule-edit"
          >
            Ändra schema
          </button>
        )}
      </div>
      {editingSchedule && (
        <div className="flex flex-col gap-2 rounded-lg border border-line p-3">
          <ScheduleEditor value={schedule} onChange={setSchedule} idPrefix={`scan-${bot.id}`} />
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="primary"
              disabled={busy || scheduleError(schedule) !== null}
              onClick={() => void save({ schedule }).then((ok) => ok && setEditingSchedule(false))}
              data-testid="scan-schedule-save"
            >
              Spara schema
            </Button>
            <Button size="sm" onClick={() => setEditingSchedule(false)}>
              Avbryt
            </Button>
          </div>
        </div>
      )}

      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const t = budget.trim().replace(",", ".");
          if (t === "") return void save({ dailyBudgetUsd: null });
          const n = Number(t);
          if (!Number.isFinite(n) || n <= 0) return setError("Ange ett belopp större än 0, eller lämna tomt för ingen egen gräns.");
          void save({ dailyBudgetUsd: n });
        }}
      >
        <Field
          label="Proaktiv budget per dag (USD)"
          htmlFor={`scan-budget-${bot.id}`}
          hint={`Genomsökningar och morgonbriefen kostar ur den här, utöver botens vanliga budget. Tomt = ingen egen gräns (förval ${formatUsd(DEFAULT_PROACTIVE_BUDGET_USD)}).`}
        >
          <div className="flex gap-2">
            <TextInput
              id={`scan-budget-${bot.id}`}
              inputMode="decimal"
              className="w-32"
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
              placeholder="Ingen gräns"
              data-testid="scan-budget"
            />
            <Button type="submit" disabled={!budgetDirty || busy}>
              Spara
            </Button>
          </div>
        </Field>
        <p className="tabular text-[12.5px] text-text-2" data-testid="scan-spent">
          I dag: {formatUsd(scan.spentTodayUsd)}
          {scan.dailyBudgetUsd !== null && ` av ${formatUsd(scan.dailyBudgetUsd)}`}
        </p>
        {scan.dailyBudgetUsd !== null && (
          <div className="h-1.5 overflow-hidden rounded-full bg-surface-3" aria-hidden>
            <div className={`h-full rounded-full ${share >= 1 ? "bg-danger" : "bg-accent"}`} style={{ width: `${share * 100}%` }} />
          </div>
        )}
      </form>

      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void save({ urgentRule: rule.trim() || null });
        }}
      >
        <Field
          label="Det här är brådskande"
          htmlFor={`scan-urgent-${bot.id}`}
          hint="Bara med en regel här får boten markera ett förslag som brådskande. Brådskande förslag når dig även utanför arbetstid."
        >
          <TextArea
            id={`scan-urgent-${bot.id}`}
            rows={2}
            maxLength={1000}
            value={rule}
            onChange={(e) => setRule(e.target.value)}
            placeholder="t.ex. allt som gäller en annonsör som hotar att säga upp avtalet"
            data-testid="scan-urgent-rule"
          />
        </Field>
        <Button type="submit" size="sm" className="self-start" disabled={!ruleDirty || busy} data-testid="scan-urgent-save">
          Spara regeln
        </Button>
      </form>

      <ErrorText error={error} />

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={busy} onClick={() => void runNow()} data-testid="scan-run-now">
          <Zap className="size-3.5" aria-hidden />
          Kör nu
        </Button>
        <button
          type="button"
          aria-expanded={historyOpen}
          onClick={() => setHistoryOpen(!historyOpen)}
          className="inline-flex items-center gap-1 rounded text-[12.5px] font-medium text-text-2 hover:text-text"
          data-testid="scan-history-toggle"
        >
          <ChevronRight className={`size-3 transition-transform ${historyOpen ? "rotate-90" : ""}`} aria-hidden />
          Historik
        </button>
      </div>
      {historyOpen && (
        <div className="rounded-lg border border-line bg-surface-2 px-3 py-1">
          <ScanHistory bot={bot} />
        </div>
      )}
    </div>
  );
}

function Scan({ bot }: { bot: Bot }) {
  const scan = useScan(bot.id);
  return (
    <section className="flex flex-col gap-3" data-testid="scan">
      <SectionHeading title="Genomsökning" />
      {scan.isPending ? (
        <Spinner className="size-4 text-text-3" label="Laddar" />
      ) : scan.error ? (
        <p role="alert" className="text-sm text-danger">
          {errorMessage(scan.error)}
        </p>
      ) : (
        <ScanSettingsForm bot={bot} scan={scan.data} />
      )}
    </section>
  );
}

function Suggestions({ bot }: { bot: Bot }) {
  const query = useBotSuggestions(bot.id);
  const [more, setMore] = useState(false);
  const all = query.data?.pages.flatMap((p) => p.suggestions) ?? [];
  const today = stockholmDay();
  // Today's top five; an answered one stays where it was (only an open one held outside
  // working hours waits in the list until it is delivered).
  const featured = all
    .filter((s) => s.featured && s.day === today && (s.delivered || s.status !== "open"))
    .slice(0, SUGGESTIONS_SHOWN_PER_DAY);
  const shown = new Set(featured.map((s) => s.id));
  const rest = all.filter((s) => !shown.has(s.id));
  return (
    <section className="flex flex-col gap-3" data-testid="bot-suggestions">
      <SectionHeading title="Förslag" text={`Högst ${SUGGESTIONS_SHOWN_PER_DAY} visas per dag i Väntar på dig; resten finns här.`} />
      {query.isPending ? (
        <Spinner className="size-4 text-text-3" label="Laddar förslag" />
      ) : query.error ? (
        <p role="alert" className="text-sm text-danger">
          {errorMessage(query.error)}
        </p>
      ) : all.length === 0 ? (
        <p className="text-[13px] text-text-3">Inga förslag än. De kommer när {bot.name} söker igenom sitt område.</p>
      ) : (
        <>
          <p className="text-[12px] font-semibold tracking-wide text-text-3 uppercase">I dag</p>
          {featured.length === 0 ? (
            <p className="text-[13px] text-text-3">Inga förslag har visats i dag.</p>
          ) : (
            <div className="flex flex-col gap-3" data-testid="suggestions-today">
              {featured.map((s) => (
                <SuggestionCard key={s.id} suggestion={s} />
              ))}
            </div>
          )}
          {rest.length > 0 && (
            <Button size="sm" variant="ghost" className="self-start" aria-expanded={more} onClick={() => setMore(!more)} data-testid="suggestions-more">
              <ChevronRight className={`size-3 transition-transform ${more ? "rotate-90" : ""}`} aria-hidden />
              {more ? "Färre" : `Fler (${rest.length}${query.hasNextPage ? "+" : ""})`}
            </Button>
          )}
          {more && (
            <div className="flex flex-col gap-3" data-testid="suggestions-rest">
              {rest.map((s) => (
                <SuggestionCard key={s.id} suggestion={s} />
              ))}
              {query.hasNextPage && (
                <Button size="sm" className="self-start" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
                  Visa äldre förslag
                </Button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

function RuleRow({ rule }: { rule: SuggestionRule }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(rule.text);
  const [busy, setBusy] = useState(false);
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
      <li className="flex flex-col gap-2 py-2" data-testid="suggestion-rule">
        <TextArea rows={2} maxLength={1000} aria-label="Regel" value={text} onChange={(e) => setText(e.target.value)} data-testid="suggestion-rule-input" />
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="primary"
            disabled={busy || !text.trim()}
            onClick={() =>
              void act(async () => {
                const res = await api.updateSuggestionRule(rule.id, text.trim());
                upsertSuggestionRule(qc, res.rule);
                setEditing(false);
              })
            }
            data-testid="suggestion-rule-save"
          >
            Spara
          </Button>
          <Button size="sm" onClick={() => setEditing(false)}>
            Avbryt
          </Button>
        </div>
      </li>
    );
  }
  return (
    <li className="flex items-start gap-2 py-2 text-[13px]" data-testid="suggestion-rule" data-rule-id={rule.id}>
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]" data-testid="suggestion-rule-text">
        {rule.text}
      </span>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          setText(rule.text);
          setEditing(true);
        }}
        aria-label={`Ändra regeln ${rule.text}`}
        data-testid="suggestion-rule-edit"
      >
        <Pencil className="size-3.5" aria-hidden />
      </Button>
      <Button
        size="sm"
        variant="ghost"
        className="text-danger hover:text-danger"
        disabled={busy}
        aria-label={`Ta bort regeln ${rule.text}`}
        onClick={() =>
          void act(async () => {
            await api.deleteSuggestionRule(rule.id);
            removeSuggestionRule(qc, rule.botId, rule.id);
          })
        }
        data-testid="suggestion-rule-delete"
      >
        <Trash2 className="size-3.5" aria-hidden />
      </Button>
    </li>
  );
}

function Rules({ bot }: { bot: Bot }) {
  const qc = useQueryClient();
  const rules = useSuggestionRules(bot.id);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.createSuggestionRule(bot.id, text.trim());
      upsertSuggestionRule(qc, res.rule);
      setText("");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="flex flex-col gap-2" data-testid="suggestion-rules">
      <SectionHeading title="Föreslå inte sånt här" text={`${bot.name} läser listan före varje genomsökning och lämnar inte sådana förslag.`} />
      {rules.isPending ? (
        <Spinner className="size-4 text-text-3" label="Laddar" />
      ) : rules.error ? (
        <p role="alert" className="text-sm text-danger">
          {errorMessage(rules.error)}
        </p>
      ) : rules.data.length === 0 ? (
        <p className="text-[13px] text-text-3">Listan är tom.</p>
      ) : (
        <ul className="divide-y divide-line" data-testid="suggestion-rule-list">
          {rules.data.map((r) => (
            <RuleRow key={r.id} rule={r} />
          ))}
        </ul>
      )}
      <form onSubmit={(e) => void add(e)} className="flex gap-2">
        <TextInput aria-label="Ny regel" value={text} maxLength={1000} onChange={(e) => setText(e.target.value)} placeholder="t.ex. inga förslag om sociala medier" data-testid="suggestion-rule-new" />
        <Button type="submit" disabled={busy || !text.trim()}>
          Lägg till
        </Button>
      </form>
      <ErrorText error={error} />
    </section>
  );
}

/** The bot's scan, its suggestions and the "föreslå inte sånt här" list. */
export function SuggestionsTab({ bot }: { bot: Bot }) {
  return (
    <div className="flex flex-col gap-7" data-testid="suggestions-tab">
      <Scan bot={bot} />
      <Suggestions bot={bot} />
      <Rules bot={bot} />
    </div>
  );
}
