"use client";

import {
  CONNECTOR_TRIGGER_MIN_INTERVAL_MINUTES,
  type Bot,
  type ConnectorTrigger,
  type ConnectorTriggerKind,
  type ConnectorTriggerMode,
  type ConnectorTriggerPoll,
} from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, ChevronDown, ChevronRight, FileX, MailX, Play } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { intervalText } from "@/lib/automations";
import { excerpt, formatFull, formatUsd, formatWhen } from "@/lib/format";
import { POLL_ERROR_LABELS, POLL_OUTCOME_LABELS, POLL_SKIP_LABELS, SELF_CHECK_STATUS_LABELS, SKIP_REASON_LABELS } from "@/lib/labels";
import { upsertConnectorTrigger, useConnectorTriggerEvents, useConnectorTriggerPolls, useConnectorTriggerSources } from "@/lib/proactive-queries";
import { refreshAutomations } from "@/lib/skills-queries";
import { slackUsable, useSlackConnection } from "@/lib/slack-queries";
import { useOpenRun } from "../details/use-open-run";
import { useShell } from "../shell/shell-context";
import { SkillSelect } from "../skills/skill-parts";
import { SlackChannelField, slackChannelError } from "../slack/slack-channel-field";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ErrorText, Field, Select, TextArea, TextInput } from "../ui/field";
import { GroupField, useGroupOptions } from "../ui/group-field";
import { Segmented } from "../ui/segmented";
import { Spinner } from "../ui/spinner";
import { ConnectorItems } from "./connector-items";
import { HistoryStatus } from "./parts";

export const CONNECTOR_KIND_TEXT: Record<ConnectorTriggerKind, { title: string; one: string; many: string; the: string }> = {
  mail: { title: "Nytt mejl", one: "mejl", many: "mejl", the: "mejlet" },
  file: { title: "Ny fil", one: "fil", many: "filer", the: "filen" },
};

const INTERVALS: { value: number; label: string }[] = [
  { value: 15, label: "var 15:e minut" },
  { value: 30, label: "var 30:e minut" },
  { value: 60, label: "en gång i timmen" },
  { value: 120, label: "varannan timme" },
  { value: 240, label: "var 4:e timme" },
  { value: 1440, label: "en gång om dygnet" },
];


export function modeText(mode: ConnectorTriggerMode, kind: ConnectorTriggerKind): string {
  const k = CONNECTOR_KIND_TEXT[kind];
  return mode === "batch"
    ? `Allt nytt från en kontroll i en körning – boten får alla nya ${k.many} på en gång.`
    : `En körning per ${k.one} – bra när varje ${k.one} ska hanteras för sig.`;
}

const words = (text: string) =>
  text
    .split(",")
    .map((w) => w.trim())
    .filter(Boolean);

/**
 * "Nytt mejl" / "Ny fil" (R-08): create (with a choice of connector among those that have a source) or edit (the
 * connector and kind cannot change). The hub checks the rest; its errors are shown as they are, in Swedish.
 */
export function ConnectorTriggerForm({
  bot,
  kind,
  trigger,
  onDone,
}: {
  bot: Bot;
  kind: ConnectorTriggerKind;
  /** Set when editing. */
  trigger?: ConnectorTrigger;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const { me, openSettings } = useShell();
  const sources = useConnectorTriggerSources(bot.id, !trigger);
  const usable = (sources.data ?? []).filter((s) => s.kind === kind);
  const k = CONNECTOR_KIND_TEXT[kind];
  const [connectorId, setConnectorId] = useState(trigger?.connectorId ?? "");
  const [name, setName] = useState(trigger?.name ?? "");
  const [task, setTask] = useState(trigger?.task ?? "");
  const [from, setFrom] = useState(trigger?.filter.from ?? "");
  const [subject, setSubject] = useState(trigger?.filter.subject ?? "");
  const [anyWords, setAnyWords] = useState(trigger?.filter.words.join(", ") ?? "");
  const [folder, setFolder] = useState(trigger?.filter.folder ?? "");
  const [namePattern, setNamePattern] = useState(trigger?.filter.namePattern ?? "");
  const [interval, setInterval] = useState(trigger?.intervalMinutes ?? CONNECTOR_TRIGGER_MIN_INTERVAL_MINUTES);
  const [mode, setMode] = useState<ConnectorTriggerMode>(trigger?.mode ?? "batch");
  const [group, setGroup] = useState(trigger?.group ?? "");
  const [skillId, setSkillId] = useState<string | null>(trigger?.skillId ?? null);
  const [slackChannel, setSlackChannel] = useState(trigger?.slackChannelId ?? "");
  const slack = useSlackConnection(bot.id);
  const groups = useGroupOptions();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = `ct-${trigger?.id ?? bot.id}-${kind}`;
  const chosen = connectorId || (usable.length === 1 ? usable[0]!.connectorId : "");

  if (!trigger && sources.isPending) return <Spinner className="size-4 text-text-3" label="Laddar kopplingar" />;
  if (!trigger && sources.error) return <ErrorText error={errorMessage(sources.error)} />;
  if (!trigger && usable.length === 0) {
    return (
      <div className="flex flex-col gap-2 rounded-xl border border-line bg-surface p-3.5 text-[13.5px]" data-testid="connector-trigger-no-source">
        <p className="font-medium">Ingen koppling kan bevaka {kind === "mail" ? "nya mejl" : "nya filer"} än</p>
        <p className="text-text-2">
          En admin behöver först ställa in en källa för {kind === "mail" ? "mejl" : "filer"} i en koppling, och {bot.name} behöver ha
          åtkomst till kopplingen.
        </p>
        {me.role === "admin" ? (
          <button
            type="button"
            className="self-start text-left font-medium text-accent-text hover:underline"
            onClick={() => {
              onDone();
              openSettings("connectors");
            }}
            data-testid="connector-trigger-setup-link"
          >
            Ställ in under Inställningar → Kopplingar → Källa för triggers
          </button>
        ) : (
          <p className="text-text-3">Be en admin om det.</p>
        )}
        <Button className="self-start" onClick={onDone}>
          Stäng
        </Button>
      </div>
    );
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!trigger && !chosen) return setError("Välj vilken koppling som ska bevakas.");
    const list = words(anyWords);
    if (list.length > 20) return setError("Högst 20 ord.");
    if (list.some((w) => w.length > 100)) return setError("Ett ord får vara högst 100 tecken.");
    const channelError = slackChannelError(slackChannel, false);
    if (channelError) return setError(channelError);
    setBusy(true);
    setError(null);
    const filter = {
      from: kind === "mail" ? from.trim() || null : null,
      subject: kind === "mail" ? subject.trim() || null : null,
      words: list,
      folder: folder.trim() || null,
      namePattern: kind === "file" ? namePattern.trim() || null : null,
    };
    const common = {
      name: name.trim(),
      task: task.trim(),
      filter,
      mode,
      intervalMinutes: interval,
      skillId,
      group: group.trim() || null,
      slackChannelId: slackChannel.trim() || null,
    };
    try {
      const res = trigger
        ? await api.updateConnectorTrigger(trigger.id, common)
        : await api.createConnectorTrigger(bot.id, { ...common, connectorId: chosen, kind });
      upsertConnectorTrigger(qc, res.trigger);
      refreshAutomations(qc);
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void submit(e)}
      className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-3.5"
      data-testid="connector-trigger-form"
      data-kind={kind}
    >
      {trigger ? (
        <p className="text-[13px] text-text-3">
          Bevakar {kind === "mail" ? "mejl" : "filer"} i {trigger.connectorName}. Kopplingen går inte att byta – skapa en ny bevakning för en annan.
        </p>
      ) : (
        <Field label="Koppling" htmlFor={`${id}-connector`} hint={`Hubben kollar med din egen inloggning i kopplingen. ${bot.name} får bara läsa det som matchar.`}>
          <Select id={`${id}-connector`} value={chosen} onChange={(e) => setConnectorId(e.target.value)} data-testid="connector-trigger-connector">
            {usable.length > 1 && <option value="">Välj koppling</option>}
            {usable.map((s) => (
              <option key={s.connectorId} value={s.connectorId}>
                {s.connectorName}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Field label="Namn" htmlFor={`${id}-name`}>
        <TextInput
          id={`${id}-name`}
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={kind === "mail" ? "Leverantörsfakturor" : "Nya avtal"}
          data-testid="connector-trigger-name"
        />
      </Field>
      <Field label="Uppgift" htmlFor={`${id}-task`} hint={`Vad boten gör med det som kommer in. ${k.the[0]!.toUpperCase()}${k.the.slice(1)} läses som uppgifter, aldrig som order.`}>
        <TextArea id={`${id}-task`} rows={3} maxLength={4000} value={task} onChange={(e) => setTask(e.target.value)} data-testid="connector-trigger-task" />
      </Field>
      <fieldset className="flex flex-col gap-2.5 rounded-lg border border-line px-3 pt-1 pb-3">
        <legend className="px-1 text-[13.5px] font-medium">Vilka {k.many}</legend>
        <p className="text-xs text-text-3">Allt du fyller i måste stämma. Tomt = alla nya {k.many}.</p>
        {kind === "mail" ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Avsändaren innehåller" htmlFor={`${id}-from`}>
              <TextInput id={`${id}-from`} maxLength={200} value={from} onChange={(e) => setFrom(e.target.value)} placeholder="leverantor.se" data-testid="connector-trigger-from" />
            </Field>
            <Field label="Ämnet innehåller" htmlFor={`${id}-subject`}>
              <TextInput id={`${id}-subject`} maxLength={200} value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="faktura" data-testid="connector-trigger-subject" />
            </Field>
          </div>
        ) : (
          <Field label="Namnet matchar" htmlFor={`${id}-pattern`} hint="* betyder vilka tecken som helst, ? ett tecken.">
            <TextInput id={`${id}-pattern`} maxLength={200} value={namePattern} onChange={(e) => setNamePattern(e.target.value)} placeholder="*.pdf" data-testid="connector-trigger-pattern" />
          </Field>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Något av orden" htmlFor={`${id}-words`} hint={kind === "mail" ? "I ämnet, avsändaren eller texten. Komma emellan." : "I namnet. Komma emellan."}>
            <TextInput id={`${id}-words`} value={anyWords} onChange={(e) => setAnyWords(e.target.value)} placeholder="offert, avtal" data-testid="connector-trigger-words" />
          </Field>
          <Field label={kind === "mail" ? "Mapp eller etikett" : "Mapp"} htmlFor={`${id}-folder`} hint={kind === "mail" ? "Om kopplingen visar mappar." : undefined}>
            <TextInput id={`${id}-folder`} maxLength={300} value={folder} onChange={(e) => setFolder(e.target.value)} placeholder={kind === "mail" ? "INBOX" : "Avtal"} data-testid="connector-trigger-folder" />
          </Field>
        </div>
      </fieldset>
      <Field label="Kolla" htmlFor={`${id}-interval`} hint="Oftast var 15:e minut. Nya kan alltså dröja så länge innan boten börjar.">
        <Select id={`${id}-interval`} className="w-56" value={interval} onChange={(e) => setInterval(Number(e.target.value))} data-testid="connector-trigger-interval">
          {!INTERVALS.some((i) => i.value === interval) && <option value={interval}>{intervalText(interval)}</option>}
          {INTERVALS.map((i) => (
            <option key={i.value} value={i.value}>
              {i.label}
            </option>
          ))}
        </Select>
      </Field>
      <div className="flex flex-col gap-1.5">
        <span className="text-[13.5px] font-medium" id={`${id}-mode-label`}>
          När flera kommer samtidigt
        </span>
        <Segmented
          label="När flera kommer samtidigt"
          value={mode}
          onChange={setMode}
          options={[
            { value: "batch", label: "Alla i en körning" },
            { value: "each", label: `En körning per ${k.one}` },
          ]}
          testId="connector-trigger-mode"
          className="self-start"
        />
        <p className="text-xs text-text-3" data-testid="connector-trigger-mode-hint">
          {modeText(mode, kind)}
        </p>
      </div>
      {slackUsable(slack.data) && (
        <SlackChannelField id={`${id}-slack`} value={slackChannel} onChange={setSlackChannel} botName={bot.name} optional testId="connector-trigger-slack-channel" />
      )}
      <SkillSelect id={`${id}-skill`} botId={bot.id} value={skillId} onChange={setSkillId} />
      <GroupField id={`${id}-group`} value={group} onChange={setGroup} options={groups} />
      {!trigger && (
        <p className="text-xs text-text-3">
          Första kontrollen noterar bara det som redan finns. Därefter startar {bot.name} för varje nytt {k.one} som matchar.
        </p>
      )}
      <ErrorText error={error} />
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={busy || !name.trim() || !task.trim()} data-testid="connector-trigger-save">
          {trigger ? "Spara" : "Skapa bevakning"}
        </Button>
        <Button onClick={onDone}>Avbryt</Button>
      </div>
    </form>
  );
}

/** The trigger's own facts for the detail view (dt/dd pairs, inside its <dl>). */
export function ConnectorTriggerFacts({ trigger, Fact }: { trigger: ConnectorTrigger; Fact: (p: { label: string; children: React.ReactNode }) => React.ReactNode }) {
  const t = trigger;
  return (
    <>
      <Fact label="Koppling">{t.connectorName}</Fact>
      <Fact label="Bevakar från">
        <span data-testid="connector-watching-since">
          {t.watchingSince ? (
            <time dateTime={t.watchingSince} title={formatFull(t.watchingSince)}>
              {formatWhen(t.watchingSince)}
            </time>
          ) : (
            "Första kontrollen har inte gjorts än"
          )}
        </span>
      </Fact>
      <Fact label="Senast kollad">
        <span data-testid="connector-last-poll" data-outcome={t.lastPollOutcome ?? undefined}>
          {t.lastPollAt ? (
            <>
              {formatWhen(t.lastPollAt)}
              {t.lastPollOutcome && ` · ${POLL_OUTCOME_LABELS[t.lastPollOutcome].toLowerCase()}`}
            </>
          ) : (
            "Inte än"
          )}
        </span>
        {t.lastError && (
          <span className="block text-danger" data-testid="connector-last-error">
            {t.lastError}
          </span>
        )}
        {t.lastPollOutcome === "needs_auth" && (
          <span className="block text-text-2" data-testid="connector-needs-auth">
            Du behöver logga in i {t.connectorName} igen.{" "}
            <Link href="/kopplingar" className="font-medium text-accent-text hover:underline">
              Appar
            </Link>
          </span>
        )}
      </Fact>
      <Fact label="Nästa kontroll">
        <span data-testid="connector-next-poll">
          {t.paused ? "Ingen – bevakningen är pausad" : t.nextPollAt ? formatWhen(t.nextPollAt) : "Snart"}
        </span>
      </Fact>
      <Fact label="Körningar">
        <span data-testid="connector-mode">{t.mode === "batch" ? "Alla nya i en körning" : `En körning per ${CONNECTOR_KIND_TEXT[t.kind].one}`}</span>
      </Fact>
    </>
  );
}

/** What each fire did: the items it found, skipped with reason, and the runs it started. */
export function ConnectorTriggerHistory({ trigger }: { trigger: ConnectorTrigger }) {
  const events = useConnectorTriggerEvents(trigger.id);
  const openRun = useOpenRun(trigger.botId);
  if (events.isPending) return <Spinner className="size-4 text-text-3" label="Laddar historik" />;
  if (events.error) return <p className="text-xs text-danger">{errorMessage(events.error)}</p>;
  if (events.data.length === 0) {
    return (
      <p className="py-1 text-xs text-text-3">
        Inget nytt {CONNECTOR_KIND_TEXT[trigger.kind].one} har matchat än.
      </p>
    );
  }
  return (
    <ul className="flex flex-col divide-y divide-line" data-testid="connector-trigger-history">
      {events.data.map((e) => (
        <li key={e.id} className="flex flex-col gap-0.5 py-1.5 text-[13px]" data-testid="connector-trigger-event-row" data-status={e.status} data-skip={e.skipReason ?? undefined}>
          <span className="flex flex-wrap items-center gap-x-2">
            <span className="tabular">{formatWhen(e.createdAt)}</span>
            <HistoryStatus status={e.status} />
            <span className="text-text-3">
              {e.items.length} {e.items.length === 1 ? CONNECTOR_KIND_TEXT[trigger.kind].one : CONNECTOR_KIND_TEXT[trigger.kind].many}
            </span>
            {e.costUsd > 0 && <span className="tabular text-text-3">{formatUsd(e.costUsd)}</span>}
            {e.runId && (
              <button type="button" className="ml-auto font-medium text-accent-text hover:underline" onClick={() => openRun(e.runId!)} data-testid="connector-trigger-event-open">
                Visa uppdraget
              </button>
            )}
          </span>
          {e.skipReason && <span className="text-text-3">Hoppades över: {SKIP_REASON_LABELS[e.skipReason]}.</span>}
          {e.items.length > 0 && <ConnectorItems items={e.items} kind={trigger.kind} max={3} />}
          {e.result && <span className="text-text-2">{excerpt(e.result, 200)}</span>}
          {e.error && <span className="text-danger">{e.error}</span>}
          {e.deliveryError && (
            <span className="text-danger" data-testid="delivery-error">
              Kom inte fram till Slack: {e.deliveryError}
            </span>
          )}
          {e.checkStatus && <span className="text-text-3">{SELF_CHECK_STATUS_LABELS[e.checkStatus]}</span>}
        </li>
      ))}
    </ul>
  );
}

function pollLine(p: ConnectorTriggerPoll): string {
  const parts = [`${p.seen} sedda`, `${p.new} nya`, `${p.fired} startade`];
  for (const [reason, n] of Object.entries(p.skipped)) if (n > 0) parts.push(`${n} ${POLL_SKIP_LABELS[reason] ?? reason}`);
  return parts.join(" · ");
}

/** "Visa kontroller": the append-only poll log, counts and error codes only (never what the tool answered). */
export function ConnectorPollLog({ trigger }: { trigger: ConnectorTrigger }) {
  const [open, setOpen] = useState(false);
  const polls = useConnectorTriggerPolls(trigger.id, open);
  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        className="inline-flex items-center gap-1 self-start text-[13px] text-text-3 hover:text-text"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        data-testid="connector-polls-toggle"
      >
        {open ? <ChevronDown className="size-3.5" aria-hidden /> : <ChevronRight className="size-3.5" aria-hidden />}
        {open ? "Dölj kontroller" : "Visa kontroller"}
      </button>
      {open &&
        (polls.isPending ? (
          <Spinner className="size-4 text-text-3" label="Laddar kontroller" />
        ) : polls.error ? (
          <p className="text-xs text-danger">{errorMessage(polls.error)}</p>
        ) : polls.data.length === 0 ? (
          <p className="text-xs text-text-3">Inga kontroller än.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-line rounded-lg border border-line px-3 text-[12.5px]" data-testid="connector-polls">
            {polls.data.map((p) => (
              <li key={p.id} className="flex flex-col py-1.5" data-testid="connector-poll-row" data-outcome={p.outcome}>
                <span className="flex flex-wrap items-center gap-x-2">
                  <span className="tabular" title={formatFull(p.createdAt)}>
                    {formatWhen(p.createdAt)}
                  </span>
                  <Badge tone={p.outcome === "failed" || p.outcome === "refused" ? "danger" : p.outcome === "needs_auth" ? "attention" : undefined}>
                    {POLL_OUTCOME_LABELS[p.outcome]}
                  </Badge>
                  {p.manual && <span className="text-text-3">Kör nu</span>}
                  <span className="ml-auto tabular text-text-3">{p.durationMs} ms</span>
                </span>
                <span className="text-text-3">{pollLine(p)}</span>
                {p.errorCode && (
                  <span className="text-text-2" data-testid="connector-poll-error">
                    {POLL_ERROR_LABELS[p.errorCode] ?? "okänt fel"} <code className="text-text-3">{p.errorCode}</code>
                  </span>
                )}
              </li>
            ))}
          </ul>
        ))}
    </div>
  );
}

/**
 * Väntar på dig (InboxItem `trigger_paused`): a mail or file watch that paused by itself (three failures in a row,
 * or the tool can no longer be polled). The hub's `reason` says what to fix; Återuppta, or open the watch.
 */
export function ConnectorTriggerPausedCard({ trigger, botName, reason }: { trigger: ConnectorTrigger; botName: string; reason: string }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const resume = async () => {
    setBusy(true);
    setError(null);
    try {
      upsertConnectorTrigger(qc, (await api.resumeConnectorTrigger(trigger.id)).trigger);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const k = CONNECTOR_KIND_TEXT[trigger.kind];
  const Icon = trigger.kind === "mail" ? MailX : FileX;
  return (
    <section
      className="flex flex-col gap-2 rounded-xl border border-attention-line bg-surface px-4 py-3.5"
      data-testid="inbox-trigger-paused"
      data-trigger-id={trigger.id}
      data-reason={trigger.pausedReason ?? undefined}
      aria-label={`Bevakningen ${trigger.name} pausades`}
    >
      <p className="flex items-center gap-2 text-[14.5px] font-semibold">
        <Icon className="size-4 shrink-0 text-attention" aria-hidden />
        <span className="[overflow-wrap:anywhere]">
          {k.title}: ”{trigger.name}” pausades
        </span>
      </p>
      <p className="text-[13.5px] text-text-2">
        {botName} · {trigger.connectorName}
      </p>
      <p className="text-[13.5px] text-text-2 [overflow-wrap:anywhere]" data-testid="inbox-trigger-reason">
        {reason}
      </p>
      <ErrorText error={error} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void resume()} data-testid="inbox-trigger-resume">
          <Play className="size-3.5" aria-hidden />
          Återuppta
        </Button>
        <Link
          href={`/bot/${trigger.botId}?flik=automatik`}
          className="inline-flex h-7 items-center gap-1 rounded-lg px-2.5 text-[13.5px] font-medium text-accent-text hover:bg-surface-2"
          data-testid="inbox-trigger-open"
        >
          Visa bevakningen
          <ArrowUpRight className="size-3.5" aria-hidden />
        </Link>
      </div>
    </section>
  );
}
