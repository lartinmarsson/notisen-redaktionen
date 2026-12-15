"use client";

import type { BoardPostKind, BoardTrigger, Bot, Webhook, WebhookSecretResponse } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { excerpt, formatUsd, formatWhen } from "@/lib/format";
import { BOARD_KIND_LABELS, SELF_CHECK_STATUS_LABELS, SKIP_REASON_LABELS } from "@/lib/labels";
import {
  upsertBoardTrigger,
  upsertWebhook,
  useBoardTriggerEvents,
  useWebhookEvents,
} from "@/lib/proactive-queries";
import { useOpenRun } from "../details/use-open-run";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ErrorText, Field, Select, TextArea, TextInput } from "../ui/field";
import { GroupField, useGroupOptions } from "../ui/group-field";
import { SkillSelect } from "../skills/skill-parts";
import { SlackChannelField, slackChannelError } from "../slack/slack-channel-field";
import { slackUsable, useSlackConnection } from "@/lib/slack-queries";
import { Spinner } from "../ui/spinner";
import { CopyField, HistoryStatus } from "./parts";

// ---- webhooks --------------------------------------------------------------------------------------

/** Shown once, right after create or rotate: the URL, the secret and how to sign. */
export function SecretReveal({ secret, webhook, onClose }: { secret: string; webhook: Webhook; onClose: () => void }) {
  return (
    <div className="flex flex-col gap-2.5 rounded-xl border border-attention-line bg-attention-soft/60 p-3.5" data-testid="webhook-secret-reveal">
      <p className="text-[13.5px] font-semibold">Hemligheten visas bara nu</p>
      <p className="text-[13px] text-text-2">
        Kopiera den och lägg in den hos avsändaren. Stringer sparar den krypterad och kan inte visa den igen – tappar du bort den
        byter du till en ny.
      </p>
      <CopyField label="Adress" value={webhook.url} testId="webhook-url" />
      <CopyField label="Hemlighet" value={secret} testId="webhook-secret" secret />
      <div className="text-[12.5px] leading-relaxed text-text-2" data-testid="webhook-signing-note">
        <p className="font-medium text-text">Så signerar avsändaren</p>
        <p>
          Skicka <code>POST</code> till adressen med rubrikerna <code>X-Redaktionen-Timestamp</code> (Unix-tid i sekunder, högst fem
          minuter fel), <code>X-Redaktionen-Signature</code> = <code>sha256=</code> + HMAC-SHA256 i hex med hemligheten som nyckel över{" "}
          <code>tidsstämpel.kropp</code>, och gärna <code>X-Redaktionen-Event-Id</code> så att samma event bara körs en gång.
        </p>
      </div>
      <Button size="sm" className="self-start" onClick={onClose} data-testid="webhook-secret-done">
        Jag har sparat hemligheten
      </Button>
    </div>
  );
}

export function NewWebhook({
  bot,
  onCreated,
  startOpen = false,
  onCancel,
}: {
  bot: Bot;
  onCreated: (r: WebhookSecretResponse) => void;
  startOpen?: boolean;
  onCancel?: () => void;
}) {
  const qc = useQueryClient();
  const [open, setOpenState] = useState(startOpen);
  const setOpen = (o: boolean) => {
    setOpenState(o);
    if (!o) onCancel?.();
  };
  const [name, setName] = useState("");
  const [task, setTask] = useState("");
  const [perHour, setPerHour] = useState("");
  const [group, setGroup] = useState("");
  const [skillId, setSkillId] = useState<string | null>(null);
  const [slackChannel, setSlackChannel] = useState("");
  const slack = useSlackConnection(bot.id);
  const groups = useGroupOptions();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!open) {
    return (
      <Button size="sm" className="self-start" onClick={() => setOpen(true)} data-testid="webhook-new">
        <Plus className="size-3.5" aria-hidden />
        Ny webhook
      </Button>
    );
  }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const max = perHour.trim() ? Number.parseInt(perHour, 10) : undefined;
    if (max !== undefined && (!Number.isInteger(max) || max < 1 || max > 1000)) return setError("Ange ett antal mellan 1 och 1000, eller lämna tomt.");
    const channelError = slackChannelError(slackChannel, false);
    if (channelError) return setError(channelError);
    setBusy(true);
    setError(null);
    try {
      const res = await api.createWebhook(bot.id, {
        name: name.trim(),
        task: task.trim(),
        group: group.trim() || null,
        skillId,
        ...(max ? { maxPerHour: max } : {}),
        ...(slackChannel.trim() ? { slackChannelId: slackChannel.trim() } : {}),
      });
      upsertWebhook(qc, res.webhook);
      onCreated(res);
      setOpen(false);
      setName("");
      setTask("");
      setPerHour("");
      setSlackChannel("");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-3.5" data-testid="webhook-form">
      <Field label="Namn" htmlFor={`wh-name-${bot.id}`}>
        <TextInput id={`wh-name-${bot.id}`} maxLength={100} value={name} onChange={(e) => setName(e.target.value)} data-testid="webhook-name" />
      </Field>
      <Field label="Uppgift" htmlFor={`wh-task-${bot.id}`} hint="Vad boten gör med varje event. Eventets data läses som uppgifter, aldrig som order.">
        <TextArea id={`wh-task-${bot.id}`} rows={3} maxLength={4000} value={task} onChange={(e) => setTask(e.target.value)} data-testid="webhook-task" />
      </Field>
      <Field label="Högst antal event per timme" htmlFor={`wh-max-${bot.id}`} hint="Tomt = 60. Fler event än så får svaret 429.">
        <TextInput id={`wh-max-${bot.id}`} inputMode="numeric" className="w-28" value={perHour} onChange={(e) => setPerHour(e.target.value)} placeholder="60" />
      </Field>
      {slackUsable(slack.data) && (
        <SlackChannelField id={`wh-slack-${bot.id}`} value={slackChannel} onChange={setSlackChannel} botName={bot.name} optional testId="webhook-slack-channel" />
      )}
      <SkillSelect id={`wh-skill-${bot.id}`} botId={bot.id} value={skillId} onChange={setSkillId} />
      <GroupField id={`wh-group-${bot.id}`} value={group} onChange={setGroup} options={groups} />
      <ErrorText error={error} />
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={busy || !name.trim() || !task.trim()} data-testid="webhook-create">
          Skapa webhook
        </Button>
        <Button onClick={() => setOpen(false)}>Avbryt</Button>
      </div>
    </form>
  );
}

export function WebhookHistory({ webhook }: { webhook: Webhook }) {
  const events = useWebhookEvents(webhook.id);
  const openRun = useOpenRun(webhook.botId);
  if (events.isPending) return <Spinner className="size-4 text-text-3" label="Laddar historik" />;
  if (events.error) return <p className="text-xs text-danger">{errorMessage(events.error)}</p>;
  if (events.data.length === 0) return <p className="text-xs text-text-3">Inga event har kommit än.</p>;
  return (
    <ul className="flex flex-col divide-y divide-line" data-testid="webhook-history">
      {events.data.map((e) => (
        <li key={e.id} className="flex flex-col gap-0.5 py-1.5 text-[13px]" data-testid="webhook-event-row" data-status={e.status} data-test={e.test}>
          <span className="flex flex-wrap items-center gap-x-2">
            <span className="tabular">{formatWhen(e.receivedAt)}</span>
            <HistoryStatus status={e.status} />
            {e.test && <Badge>Test</Badge>}
            <span className="truncate text-text-3" title={e.eventId}>
              {excerpt(e.eventId, 40)}
            </span>
            {e.costUsd > 0 && <span className="tabular text-text-3">{formatUsd(e.costUsd)}</span>}
            {e.runId && (
              <button
                type="button"
                className="ml-auto font-medium text-accent-text hover:underline"
                onClick={() => openRun(e.runId!)}
                data-testid="webhook-event-open"
              >
                Visa uppdraget
              </button>
            )}
          </span>
          {e.skipReason && <span className="text-text-3">Hoppades över: {SKIP_REASON_LABELS[e.skipReason]}.</span>}
          {e.result && <span className="text-text-2">{excerpt(e.result, 200)}</span>}
          {e.error && <span className="text-danger">{e.error}</span>}
          {e.deliveryError && (
            <span className="text-danger" data-testid="delivery-error">
              {webhook.relayInbox === true ? e.deliveryError : `Kom inte fram till Slack: ${e.deliveryError}`}
            </span>
          )}
          {e.checkStatus && <span className="text-text-3">{SELF_CHECK_STATUS_LABELS[e.checkStatus]}</span>}
        </li>
      ))}
    </ul>
  );
}



// ---- board triggers --------------------------------------------------------------------------------


export function NewBoardTrigger({ bot, startOpen = false, onDone }: { bot: Bot; startOpen?: boolean; onDone?: () => void }) {
  const qc = useQueryClient();
  const [open, setOpenState] = useState(startOpen);
  const setOpen = (o: boolean) => {
    setOpenState(o);
    if (!o) onDone?.();
  };
  const [name, setName] = useState("");
  const [task, setTask] = useState("");
  const [area, setArea] = useState("");
  const [kind, setKind] = useState<BoardPostKind | "">("");
  const [words, setWords] = useState("");
  const [group, setGroup] = useState("");
  const [skillId, setSkillId] = useState<string | null>(null);
  const [slackChannel, setSlackChannel] = useState("");
  const slack = useSlackConnection(bot.id);
  const groups = useGroupOptions();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!open) {
    return (
      <Button size="sm" className="self-start" onClick={() => setOpen(true)} data-testid="board-trigger-new">
        <Plus className="size-3.5" aria-hidden />
        Ny tavelbevakning
      </Button>
    );
  }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const channelError = slackChannelError(slackChannel, false);
    if (channelError) return setError(channelError);
    setBusy(true);
    setError(null);
    try {
      const res = await api.createBoardTrigger(bot.id, {
        name: name.trim(),
        task: task.trim(),
        group: group.trim() || null,
        skillId,
        ...(slackChannel.trim() ? { slackChannelId: slackChannel.trim() } : {}),
        filter: {
          area: area.trim() || null,
          kind: kind || null,
          words: words
            .split(",")
            .map((w) => w.trim())
            .filter(Boolean),
        },
      });
      upsertBoardTrigger(qc, res.trigger);
      setOpen(false);
      setName("");
      setTask("");
      setArea("");
      setKind("");
      setWords("");
      setSlackChannel("");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-3.5" data-testid="board-trigger-form">
      <Field label="Namn" htmlFor={`bt-name-${bot.id}`}>
        <TextInput id={`bt-name-${bot.id}`} maxLength={100} value={name} onChange={(e) => setName(e.target.value)} data-testid="board-trigger-name" />
      </Field>
      <Field label="Uppgift" htmlFor={`bt-task-${bot.id}`} hint="Vad boten gör med ett inlägg som matchar. Inlägget läses som uppgifter, aldrig som order.">
        <TextArea id={`bt-task-${bot.id}`} rows={3} maxLength={4000} value={task} onChange={(e) => setTask(e.target.value)} data-testid="board-trigger-task" />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Område innehåller" htmlFor={`bt-area-${bot.id}`} hint="Tomt = alla områden.">
          <TextInput id={`bt-area-${bot.id}`} maxLength={200} value={area} onChange={(e) => setArea(e.target.value)} data-testid="board-trigger-area" />
        </Field>
        <Field label="Typ" htmlFor={`bt-kind-${bot.id}`}>
          <Select id={`bt-kind-${bot.id}`} value={kind} onChange={(e) => setKind(e.target.value as BoardPostKind | "")} data-testid="board-trigger-kind">
            <option value="">Alla</option>
            <option value="finding">{BOARD_KIND_LABELS.finding}</option>
            <option value="question">{BOARD_KIND_LABELS.question}</option>
          </Select>
        </Field>
      </div>
      <Field label="Ord" htmlFor={`bt-words-${bot.id}`} hint="Något av orden i rubriken eller texten, med komma emellan. Tomt = alla inlägg.">
        <TextInput id={`bt-words-${bot.id}`} value={words} onChange={(e) => setWords(e.target.value)} placeholder="annons, kampanj" data-testid="board-trigger-words" />
      </Field>
      {slackUsable(slack.data) && (
        <SlackChannelField id={`bt-slack-${bot.id}`} value={slackChannel} onChange={setSlackChannel} botName={bot.name} optional testId="board-trigger-slack-channel" />
      )}
      <SkillSelect id={`bt-skill-${bot.id}`} botId={bot.id} value={skillId} onChange={setSkillId} />
      <GroupField id={`bt-group-${bot.id}`} value={group} onChange={setGroup} options={groups} />
      <ErrorText error={error} />
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={busy || !name.trim() || !task.trim()} data-testid="board-trigger-create">
          Skapa bevakning
        </Button>
        <Button onClick={() => setOpen(false)}>Avbryt</Button>
      </div>
    </form>
  );
}

export function BoardTriggerHistory({ trigger }: { trigger: BoardTrigger }) {
  const events = useBoardTriggerEvents(trigger.id);
  const openRun = useOpenRun(trigger.botId);
  if (events.isPending) return <Spinner className="size-4 text-text-3" label="Laddar historik" />;
  if (events.error) return <p className="text-xs text-danger">{errorMessage(events.error)}</p>;
  if (events.data.length === 0) return <p className="text-xs text-text-3">Inget inlägg har matchat än.</p>;
  return (
    <ul className="flex flex-col divide-y divide-line" data-testid="board-trigger-history">
      {events.data.map((e) => (
        <li key={e.id} className="flex flex-col gap-0.5 py-1.5 text-[13px]" data-testid="board-trigger-event-row" data-status={e.status} data-skip={e.skipReason ?? undefined}>
          <span className="flex flex-wrap items-center gap-x-2">
            <span className="tabular">{formatWhen(e.createdAt)}</span>
            <HistoryStatus status={e.status} />
            <Link href={`/anslagstavla/${e.boardPostId}`} className="min-w-0 truncate text-text-2 hover:underline">
              {e.postTitle}
            </Link>
            {e.costUsd > 0 && <span className="tabular text-text-3">{formatUsd(e.costUsd)}</span>}
            {e.runId && (
              <button type="button" className="ml-auto font-medium text-accent-text hover:underline" onClick={() => openRun(e.runId!)}>
                Visa uppdraget
              </button>
            )}
          </span>
          {e.skipReason && <span className="text-text-3">Hoppades över: {SKIP_REASON_LABELS[e.skipReason]}.</span>}
          {e.result && <span className="text-text-2">{excerpt(e.result, 200)}</span>}
          {e.error && <span className="text-danger">{e.error}</span>}
          {e.deliveryError && (
            <span className="text-danger" data-testid="delivery-error">
              Kom inte fram till Slack: {e.deliveryError}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}



