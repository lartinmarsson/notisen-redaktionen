"use client";

import type { BoardPostKind, BoardTrigger, Bot, Webhook, WebhookSecretResponse } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight, KeyRound, Pause, Play, Plus, Send, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { excerpt, formatUsd, formatWhen } from "@/lib/format";
import { BOARD_KIND_LABELS, SELF_CHECK_STATUS_LABELS, SKIP_REASON_LABELS } from "@/lib/labels";
import {
  removeBoardTrigger,
  removeWebhook,
  upsertBoardTrigger,
  upsertWebhook,
  upsertWebhookEvent,
  useBoardTriggerEvents,
  useBoardTriggers,
  useWebhookEvents,
  useWebhooks,
} from "@/lib/proactive-queries";
import { useShell } from "../shell/shell-context";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ErrorText, Field, Select, TextArea, TextInput } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { useToast } from "../ui/toast";
import { CopyField, HistoryStatus, SectionHeading } from "./parts";

// ---- webhooks --------------------------------------------------------------------------------------

/** Shown once, right after create or rotate: the URL, the secret and how to sign. */
function SecretReveal({ secret, webhook, onClose }: { secret: string; webhook: Webhook; onClose: () => void }) {
  return (
    <div className="flex flex-col gap-2.5 rounded-xl border border-attention-line bg-attention-soft/60 p-3.5" data-testid="webhook-secret-reveal">
      <p className="text-[13px] font-semibold">Hemligheten visas bara nu</p>
      <p className="text-[12.5px] text-text-2">
        Kopiera den och lägg in den hos avsändaren. Redaktionen sparar den krypterad och kan inte visa den igen – tappar du bort den
        byter du till en ny.
      </p>
      <CopyField label="Adress" value={webhook.url} testId="webhook-url" />
      <CopyField label="Hemlighet" value={secret} testId="webhook-secret" secret />
      <div className="text-[12px] leading-relaxed text-text-2" data-testid="webhook-signing-note">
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

function NewWebhook({ bot, onCreated }: { bot: Bot; onCreated: (r: WebhookSecretResponse) => void }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [task, setTask] = useState("");
  const [perHour, setPerHour] = useState("");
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
    setBusy(true);
    setError(null);
    try {
      const res = await api.createWebhook(bot.id, { name: name.trim(), task: task.trim(), ...(max ? { maxPerHour: max } : {}) });
      upsertWebhook(qc, res.webhook);
      onCreated(res);
      setOpen(false);
      setName("");
      setTask("");
      setPerHour("");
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

function WebhookHistory({ webhook }: { webhook: Webhook }) {
  const events = useWebhookEvents(webhook.id);
  const shell = useShell();
  if (events.isPending) return <Spinner className="size-4 text-text-3" label="Laddar historik" />;
  if (events.error) return <p className="text-xs text-danger">{errorMessage(events.error)}</p>;
  if (events.data.length === 0) return <p className="text-xs text-text-3">Inga event har kommit än.</p>;
  return (
    <ul className="flex flex-col divide-y divide-line" data-testid="webhook-history">
      {events.data.map((e) => (
        <li key={e.id} className="flex flex-col gap-0.5 py-1.5 text-[12.5px]" data-testid="webhook-event-row" data-status={e.status} data-test={e.test}>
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
                onClick={() => shell.openDetails("log", e.runId!)}
                data-testid="webhook-event-open"
              >
                Visa uppdraget
              </button>
            )}
          </span>
          {e.skipReason && <span className="text-text-3">Hoppades över: {SKIP_REASON_LABELS[e.skipReason]}.</span>}
          {e.result && <span className="text-text-2">{excerpt(e.result, 200)}</span>}
          {e.error && <span className="text-danger">{e.error}</span>}
          {e.checkStatus && <span className="text-text-3">{SELF_CHECK_STATUS_LABELS[e.checkStatus]}</span>}
        </li>
      ))}
    </ul>
  );
}

function WebhookRow({ webhook, secret, onSecret, onSecretDone }: {
  webhook: Webhook;
  secret: string | null;
  onSecret: (r: WebhookSecretResponse) => void;
  onSecretDone: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<"rotate" | "delete" | null>(null);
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
  return (
    <li className="flex flex-col gap-1.5 py-3" data-testid="webhook-row" data-webhook-id={webhook.id} data-paused={webhook.paused}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[14px] font-semibold">{webhook.name}</span>
        <Badge tone={webhook.paused ? "neutral" : "ok"}>
          <span data-testid="webhook-status">{webhook.paused ? "Pausad" : "Aktiv"}</span>
        </Badge>
      </div>
      <p className="text-[12.5px] text-text-3">{excerpt(webhook.task, 160)}</p>
      {secret ? (
        <SecretReveal secret={secret} webhook={webhook} onClose={onSecretDone} />
      ) : (
        <CopyField label="Adress" value={webhook.url} testId="webhook-row-url" />
      )}
      <p className="text-[12px] text-text-3">
        Högst {webhook.maxPerHour} event per timme
        {webhook.lastEventAt ? ` · senaste ${formatWhen(webhook.lastEventAt)}` : " · inga event än"} · hemligheten skapades{" "}
        {formatWhen(webhook.secretCreatedAt)}
      </p>
      {confirm ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-[13px]">
          <span>
            {confirm === "rotate"
              ? "Byta hemlighet? Den gamla slutar fungera direkt, så avsändaren måste få den nya."
              : `Radera webhooken ”${webhook.name}”? Adressen slutar fungera.`}
          </span>
          <Button
            size="sm"
            variant="danger"
            disabled={busy}
            data-testid="webhook-confirm"
            onClick={() =>
              void act(async () => {
                if (confirm === "rotate") {
                  const res = await api.rotateWebhook(webhook.id);
                  upsertWebhook(qc, res.webhook);
                  onSecret(res);
                } else {
                  await api.deleteWebhook(webhook.id);
                  removeWebhook(qc, webhook.botId, webhook.id);
                }
                setConfirm(null);
              })
            }
          >
            {confirm === "rotate" ? "Byt hemlighet" : "Radera"}
          </Button>
          <Button size="sm" onClick={() => setConfirm(null)}>
            Avbryt
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-1">
          <Button
            size="sm"
            disabled={busy || webhook.paused}
            title={webhook.paused ? "Återuppta webhooken först" : undefined}
            onClick={() =>
              void act(async () => {
                const res = await api.testWebhook(webhook.id);
                upsertWebhookEvent(qc, res.event);
                setOpen(true);
              })
            }
            data-testid="webhook-test"
          >
            <Send className="size-3.5" aria-hidden />
            Skicka testevent
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm("rotate")} data-testid="webhook-rotate">
            <KeyRound className="size-3.5" aria-hidden />
            Byt hemlighet
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                const res = webhook.paused ? await api.resumeWebhook(webhook.id) : await api.pauseWebhook(webhook.id);
                upsertWebhook(qc, res.webhook);
              })
            }
            data-testid="webhook-pause-toggle"
          >
            {webhook.paused ? <Play className="size-3.5" aria-hidden /> : <Pause className="size-3.5" aria-hidden />}
            {webhook.paused ? "Återuppta" : "Pausa"}
          </Button>
          <Button size="sm" variant="ghost" className="text-danger hover:text-danger" onClick={() => setConfirm("delete")} data-testid="webhook-delete">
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
        data-testid="webhook-history-toggle"
      >
        <ChevronRight className={`size-3 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
        Historik
      </button>
      {open && (
        <div className="ml-4 rounded-lg border border-line bg-surface-2 px-3 py-1">
          <WebhookHistory webhook={webhook} />
        </div>
      )}
    </li>
  );
}

function Webhooks({ bot }: { bot: Bot }) {
  const webhooks = useWebhooks(bot.id);
  // The secret lives only here, in memory, until you close it: never in the cache or storage.
  const [secret, setSecret] = useState<{ id: string; secret: string } | null>(null);
  return (
    <section className="flex flex-col gap-3" data-testid="webhooks">
      <SectionHeading
        title="Webhooks"
        text={`En adress som andra system kan skicka event till. Varje event blir ett uppdrag i ${bot.name}s tråd.`}
      />
      <NewWebhook bot={bot} onCreated={(r) => setSecret({ id: r.webhook.id, secret: r.secret })} />
      {webhooks.isPending ? (
        <Spinner className="size-4 text-text-3" label="Laddar webhooks" />
      ) : webhooks.error ? (
        <p role="alert" className="text-sm text-danger">
          {errorMessage(webhooks.error)}
        </p>
      ) : webhooks.data.length === 0 ? (
        <p className="text-[13px] text-text-3">Inga webhooks än.</p>
      ) : (
        <ul className="divide-y divide-line" data-testid="webhook-list">
          {webhooks.data.map((w) => (
            <WebhookRow
              key={w.id}
              webhook={w}
              secret={secret?.id === w.id ? secret.secret : null}
              onSecret={(r) => setSecret({ id: r.webhook.id, secret: r.secret })}
              onSecretDone={() => setSecret(null)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

// ---- board triggers --------------------------------------------------------------------------------

function filterText(t: BoardTrigger): string {
  const parts: string[] = [];
  if (t.filter.area) parts.push(`område ”${t.filter.area}”`);
  if (t.filter.kind) parts.push(BOARD_KIND_LABELS[t.filter.kind].toLowerCase());
  if (t.filter.words.length) parts.push(`orden ${t.filter.words.map((w) => `”${w}”`).join(", ")}`);
  return parts.length ? `Nya inlägg med ${parts.join(", ")}` : "Alla nya inlägg";
}

function NewBoardTrigger({ bot }: { bot: Bot }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [task, setTask] = useState("");
  const [area, setArea] = useState("");
  const [kind, setKind] = useState<BoardPostKind | "">("");
  const [words, setWords] = useState("");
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
    setBusy(true);
    setError(null);
    try {
      const res = await api.createBoardTrigger(bot.id, {
        name: name.trim(),
        task: task.trim(),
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

function BoardTriggerHistory({ trigger }: { trigger: BoardTrigger }) {
  const events = useBoardTriggerEvents(trigger.id);
  const shell = useShell();
  if (events.isPending) return <Spinner className="size-4 text-text-3" label="Laddar historik" />;
  if (events.error) return <p className="text-xs text-danger">{errorMessage(events.error)}</p>;
  if (events.data.length === 0) return <p className="text-xs text-text-3">Inget inlägg har matchat än.</p>;
  return (
    <ul className="flex flex-col divide-y divide-line" data-testid="board-trigger-history">
      {events.data.map((e) => (
        <li key={e.id} className="flex flex-col gap-0.5 py-1.5 text-[12.5px]" data-testid="board-trigger-event-row" data-status={e.status} data-skip={e.skipReason ?? undefined}>
          <span className="flex flex-wrap items-center gap-x-2">
            <span className="tabular">{formatWhen(e.createdAt)}</span>
            <HistoryStatus status={e.status} />
            <Link href={`/anslagstavla/${e.boardPostId}`} className="min-w-0 truncate text-text-2 hover:underline">
              {e.postTitle}
            </Link>
            {e.costUsd > 0 && <span className="tabular text-text-3">{formatUsd(e.costUsd)}</span>}
            {e.runId && (
              <button type="button" className="ml-auto font-medium text-accent-text hover:underline" onClick={() => shell.openDetails("log", e.runId!)}>
                Visa uppdraget
              </button>
            )}
          </span>
          {e.skipReason && <span className="text-text-3">Hoppades över: {SKIP_REASON_LABELS[e.skipReason]}.</span>}
          {e.result && <span className="text-text-2">{excerpt(e.result, 200)}</span>}
          {e.error && <span className="text-danger">{e.error}</span>}
        </li>
      ))}
    </ul>
  );
}

function BoardTriggerRow({ trigger }: { trigger: BoardTrigger }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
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
  return (
    <li className="flex flex-col gap-1.5 py-3" data-testid="board-trigger-row" data-trigger-id={trigger.id} data-paused={trigger.paused}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[14px] font-semibold">{trigger.name}</span>
        <Badge tone={trigger.paused ? "neutral" : "ok"}>
          <span data-testid="board-trigger-status">{trigger.paused ? "Pausad" : "Aktiv"}</span>
        </Badge>
      </div>
      <p className="text-[12.5px] text-text-2" data-testid="board-trigger-filter">
        {filterText(trigger)}
      </p>
      <p className="text-[12.5px] text-text-3">{excerpt(trigger.task, 160)}</p>
      {trigger.lastEventAt && <p className="text-[12px] text-text-3">Senaste träff {formatWhen(trigger.lastEventAt)}</p>}
      {confirmDelete ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-[13px]">
          <span>Radera bevakningen ”{trigger.name}”?</span>
          <Button
            size="sm"
            variant="danger"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                await api.deleteBoardTrigger(trigger.id);
                removeBoardTrigger(qc, trigger.botId, trigger.id);
              })
            }
          >
            Radera
          </Button>
          <Button size="sm" onClick={() => setConfirmDelete(false)}>
            Avbryt
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-1">
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                const res = trigger.paused ? await api.resumeBoardTrigger(trigger.id) : await api.pauseBoardTrigger(trigger.id);
                upsertBoardTrigger(qc, res.trigger);
              })
            }
            data-testid="board-trigger-pause-toggle"
          >
            {trigger.paused ? <Play className="size-3.5" aria-hidden /> : <Pause className="size-3.5" aria-hidden />}
            {trigger.paused ? "Återuppta" : "Pausa"}
          </Button>
          <Button size="sm" variant="ghost" className="text-danger hover:text-danger" onClick={() => setConfirmDelete(true)}>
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
        data-testid="board-trigger-history-toggle"
      >
        <ChevronRight className={`size-3 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
        Historik
      </button>
      {open && (
        <div className="ml-4 rounded-lg border border-line bg-surface-2 px-3 py-1">
          <BoardTriggerHistory trigger={trigger} />
        </div>
      )}
    </li>
  );
}

function BoardTriggers({ bot }: { bot: Bot }) {
  const triggers = useBoardTriggers(bot.id);
  return (
    <section className="flex flex-col gap-3" data-testid="board-triggers">
      <SectionHeading
        title="Tavelbevakningar"
        text={`När ett nytt inlägg på anslagstavlan matchar startar ${bot.name} uppgiften. Botens egna inlägg räknas inte.`}
      />
      <NewBoardTrigger bot={bot} />
      {triggers.isPending ? (
        <Spinner className="size-4 text-text-3" label="Laddar bevakningar" />
      ) : triggers.error ? (
        <p role="alert" className="text-sm text-danger">
          {errorMessage(triggers.error)}
        </p>
      ) : triggers.data.length === 0 ? (
        <p className="text-[13px] text-text-3">Inga bevakningar än.</p>
      ) : (
        <ul className="divide-y divide-line" data-testid="board-trigger-list">
          {triggers.data.map((t) => (
            <BoardTriggerRow key={t.id} trigger={t} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** What starts the bot besides you: webhooks from other systems and new posts on the board. */
export function TriggersTab({ bot }: { bot: Bot }) {
  return (
    <div className="flex flex-col gap-7" data-testid="triggers-tab">
      <Webhooks bot={bot} />
      <BoardTriggers bot={bot} />
    </div>
  );
}
