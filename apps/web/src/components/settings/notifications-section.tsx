"use client";

import type { NotificationKind, NotificationKindToggles, NotificationSettings, WorkHours } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Lock, Zap } from "lucide-react";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { formatAhead } from "@/lib/format";
import { NOTIFICATION_KIND_LABELS, WEEKDAYS } from "@/lib/labels";
import { setNotificationSettings, upsertBrief, useNotificationSettings } from "@/lib/proactive-queries";
import { Button } from "../ui/button";
import { ErrorText, Select } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { TimeInput } from "../ui/time-input";
import { useToast } from "../ui/toast";
import { PushSection } from "./push-section";

const KINDS = Object.keys(NOTIFICATION_KIND_LABELS) as NotificationKind[];

const KIND_HINTS: Record<NotificationKind, string> = {
  approval: "När en bot väntar på att du ska godkänna något.",
  connector_auth: "När en koppling behöver att du loggar in igen.",
  suggestion: "När en bot har ett nytt förslag. Brådskande förslag kommer även utanför arbetstid.",
  run_failed: "När ett uppdrag inte gick att slutföra.",
  routine_paused: "När en rutin har pausats efter tre fel i rad.",
  proactive_budget: "När en bots budget för eget initiativ är slut för dagen.",
  brief: "När morgonbriefen är klar.",
  browser_login: "När en bot behöver att du loggar in åt den i webbläsaren.",
  improvement: "När veckoreflektionen har lämnat förbättringsförslag.",
  trigger_paused: "När en bevakning eller webhook har pausats efter tre fel i rad, eller en mejl- eller filbevakning inte längre går att kontrollera eller fick hoppa över något.",
  bot_transferred: "När en admin har flyttat en bot till dig från en annan person.",
  budget_reached: "När en bots dagsbudget har tagit slut och boten har slutat arbeta för i dag.",
  budget_warning: "När en bot har använt 80 % av sin dagsbudget.",
  slack_external_bot: "När en bot från ett annat system försöker prata med en av dina botar i Slack (högst en gång om dagen per bot).",
};

function WorkHoursEditor({
  value,
  busy,
  onSave,
}: {
  value: WorkHours;
  busy: boolean;
  onSave: (w: WorkHours) => void;
}) {
  const [draft, setDraft] = useState<WorkHours>(value);
  const changed = JSON.stringify(draft) !== JSON.stringify(value);
  const invalid = draft.days.length === 0 ? "Välj minst en dag." : draft.from >= draft.to ? "Arbetstiden måste sluta efter att den börjar." : null;
  return (
    <div className="flex flex-col gap-2" data-testid="work-hours">
      <div className="flex flex-wrap gap-1" role="group" aria-label="Arbetsdagar">
        {WEEKDAYS.map((w) => {
          const on = draft.days.includes(w.day);
          return (
            <button
              key={w.day}
              type="button"
              aria-pressed={on}
              aria-label={w.long}
              onClick={() =>
                setDraft({ ...draft, days: on ? draft.days.filter((d) => d !== w.day) : [...draft.days, w.day].sort() })
              }
              className={`h-8 min-w-11 rounded-lg border px-2 text-[13px] font-medium ${
                on ? "border-accent bg-accent-soft text-accent-text" : "border-line-strong text-text-2 hover:bg-surface-2"
              }`}
              data-testid="work-day"
              data-day={w.day}
            >
              {w.short}
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-[13.5px]">
        <label htmlFor="work-from">Från</label>
        <TimeInput id="work-from" value={draft.from} onChange={(t) => setDraft((d) => ({ ...d, from: t }))} data-testid="work-from" />
        <label htmlFor="work-to">till</label>
        <TimeInput id="work-to" value={draft.to} onChange={(t) => setDraft((d) => ({ ...d, to: t }))} data-testid="work-to" />
        {changed && (
          <Button size="sm" variant="primary" disabled={busy || invalid !== null} onClick={() => onSave(draft)} data-testid="work-hours-save">
            Spara arbetstid
          </Button>
        )}
      </div>
      {changed && invalid && <ErrorText error={invalid} />}
    </div>
  );
}

type Override = "inherit" | "on" | "off";

function BotOverrides({
  settings,
  busy,
  onSave,
}: {
  settings: NotificationSettings;
  busy: boolean;
  onSave: (botId: string, kinds: NotificationKindToggles) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const optional = KINDS.filter((k) => !settings.mandatoryKinds.includes(k));
  return (
    <ul className="flex flex-col divide-y divide-line rounded-lg border border-line" data-testid="bot-notification-list">
      {settings.bots.map((b) => {
        const count = Object.keys(b.kinds).length;
        const isOpen = open === b.botId;
        return (
          <li key={b.botId} className="px-3 py-2" data-testid="bot-notification" data-bot-id={b.botId}>
            <button
              type="button"
              aria-expanded={isOpen}
              onClick={() => setOpen(isOpen ? null : b.botId)}
              className="flex w-full items-center gap-2 text-left text-[14px]"
              data-testid="bot-notification-toggle"
            >
              <ChevronRight className={`size-3.5 transition-transform ${isOpen ? "rotate-90" : ""}`} aria-hidden />
              <span className="font-medium">{b.botName}</span>
              <span className="text-[12.5px] text-text-3">
                {count === 0 ? "Som för alla bots" : `${count} ${count === 1 ? "egen inställning" : "egna inställningar"}`}
              </span>
            </button>
            {isOpen && (
              <div className="mt-2 ml-5 flex flex-col gap-1.5">
                {optional.map((k) => {
                  const v: Override = b.kinds[k] === undefined ? "inherit" : b.kinds[k] ? "on" : "off";
                  return (
                    <label key={k} className="flex flex-wrap items-center justify-between gap-2 text-[13.5px]">
                      <span>{NOTIFICATION_KIND_LABELS[k]}</span>
                      <Select
                        className="w-44"
                        value={v}
                        disabled={busy}
                        onChange={(e) => {
                          const next: NotificationKindToggles = { ...b.kinds };
                          const choice = e.target.value as Override;
                          if (choice === "inherit") delete next[k];
                          else next[k] = choice === "on";
                          onSave(b.botId, next);
                        }}
                        data-testid="bot-notification-kind"
                        data-kind={k}
                      >
                        <option value="inherit">Som för alla ({settings.kinds[k] ? "på" : "av"})</option>
                        <option value="on">På för {b.botName}</option>
                        <option value="off">Av för {b.botName}</option>
                      </Select>
                    </label>
                  );
                })}
                <p className="text-xs text-text-3">Godkännanden och fel kommer alltid, från alla bots.</p>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Notifications (N-01, N-02), working hours (P-10) and the morning brief (P-08). */
export function NotificationsSection() {
  const qc = useQueryClient();
  const toast = useToast();
  const settings = useNotificationSettings();
  const [busy, setBusy] = useState(false);
  const [briefBusy, setBriefBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (fn: () => Promise<{ settings: NotificationSettings }>) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fn();
      setNotificationSettings(qc, res.settings);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const runBrief = async () => {
    setBriefBusy(true);
    try {
      const res = await api.runBrief();
      upsertBrief(qc, res.brief);
      toast.info(
        res.brief.status === "writing"
          ? "Morgonbriefen skrivs nu. Den kommer i huvudbotens tråd."
          : res.brief.botId
            ? "Morgonbriefen är klar. Den finns i huvudbotens tråd."
            : "Morgonbriefen är klar. Du hittar den bland notiserna.",
      );
    } catch (err) {
      toast.error(err);
    } finally {
      setBriefBusy(false);
    }
  };

  if (settings.isPending) return <Spinner className="size-4 text-text-3" label="Laddar inställningar" />;
  if (settings.error)
    return (
      <p role="alert" className="text-sm text-danger">
        {errorMessage(settings.error)}
      </p>
    );
  const s = settings.data;

  return (
    <div className="flex max-w-2xl flex-col gap-7" data-testid="notifications-section">
      <PushSection />

      <section className="flex flex-col gap-2">
        <h3 className="text-[14.5px] font-semibold">Arbetstid</h3>
        <p className="text-[13.5px] text-text-2">
          Utanför arbetstid sparas notiserna tills du börjar, utom brådskande förslag. Svensk tid.
        </p>
        <WorkHoursEditor
          key={JSON.stringify(s.workHours)}
          value={s.workHours}
          busy={busy}
          onSave={(w) => void save(() => api.updateNotificationSettings({ workHours: w }))}
        />
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="text-[14.5px] font-semibold">Vad du får notiser om</h3>
        <ul className="flex flex-col divide-y divide-line rounded-lg border border-line" data-testid="notification-kinds">
          {KINDS.map((k) => {
            const locked = s.mandatoryKinds.includes(k);
            return (
              <li key={k} className="flex items-start justify-between gap-3 px-3 py-2.5" data-testid="notification-kind" data-kind={k} data-locked={locked || undefined}>
                <div className="flex flex-col">
                  <span className="flex items-center gap-1.5 text-[14px] font-medium">
                    {NOTIFICATION_KIND_LABELS[k]}
                    {locked && <Lock className="size-3 text-text-3" aria-hidden />}
                  </span>
                  <span className="text-[13px] text-text-3">
                    {KIND_HINTS[k]}
                    {locked && " Går inte att stänga av."}
                  </span>
                </div>
                <Switch
                  id={`notification-kind-${k}`}
                  label={NOTIFICATION_KIND_LABELS[k]}
                  checked={locked || s.kinds[k]}
                  disabled={locked || busy}
                  onCheckedChange={(v) => void save(() => api.updateNotificationSettings({ kinds: { [k]: v } }))}
                />
              </li>
            );
          })}
        </ul>
      </section>

      {s.bots.length > 0 && (
        <section className="flex flex-col gap-2">
          <h3 className="text-[14.5px] font-semibold">Per bot</h3>
          <p className="text-[13.5px] text-text-2">Stäng av eller slå på en sorts notis för en enskild bot.</p>
          <BotOverrides settings={s} busy={busy} onSave={(botId, kinds) => void save(() => api.botNotificationSettings(botId, { kinds }))} />
        </section>
      )}

      <section className="flex flex-col gap-2" data-testid="brief-settings">
        <h3 className="text-[14.5px] font-semibold">Morgonbrief</h3>
        <p className="text-[13.5px] text-text-2">
          En sammanfattning på arbetsdagar av vad dina bots har gjort och vad som väntar. Huvudboten skriver den i sin tråd.
        </p>
        <div className="flex flex-wrap items-center gap-3 text-[13.5px]">
          <Switch
            id="brief-enabled"
            label="Morgonbrief"
            checked={s.brief.enabled}
            disabled={busy}
            onCheckedChange={(v) => void save(() => api.updateNotificationSettings({ brief: { enabled: v } }))}
          />
          <label htmlFor="brief-time">Klockan</label>
          <TimeInput
            id="brief-time"
            value={s.brief.time}
            disabled={busy || !s.brief.enabled}
            onCommit={(t) => {
              if (t !== s.brief.time) void save(() => api.updateNotificationSettings({ brief: { time: t } }));
            }}
            data-testid="brief-time"
          />
          <Button size="sm" disabled={briefBusy} onClick={() => void runBrief()} data-testid="brief-run-now">
            <Zap className="size-3.5" aria-hidden />
            Kör brief nu
          </Button>
        </div>
        <p className="text-[13px] text-text-3" data-testid="brief-next">
          {s.brief.enabled && s.brief.nextBriefAt ? `Nästa: ${formatAhead(s.brief.nextBriefAt)}` : "Avstängd."}
        </p>
      </section>
      <ErrorText error={error} />
    </div>
  );
}
