"use client";

import type { Routine } from "@redaktionen/shared";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Radio } from "lucide-react";
import { type FormEvent, useRef, useState } from "react";
import { api, ApiError, type SlackWatchStatus } from "@/lib/api";
import { formatFull } from "@/lib/format";
import { Button } from "../ui/button";
import { ErrorText, Field, TextInput } from "../ui/field";

const labels: Record<SlackWatchStatus["status"], string> = {
  off: "Av", connected: "Ansluten", connecting: "Ansluter …", error: "Anslutningsfel", paused: "Pausad",
};

/** Mount only inside an opened background routine with one explicit Slack channel id.
 * The server decides eligibility, including the tool and the owner's actual access. */
export function SlackWatch({ routine }: { routine: Routine }) {
  if ((routine.delivery !== "updates" && routine.delivery !== "decision") || !/\bslack\b/iu.test(routine.task) ||
      routine.task.match(/(?:^|[\s(])[CG][A-Z0-9]{8,15}(?=$|[\s),.;])/gu)?.length !== 1) return null;
  return <WatchPanel routine={routine} />;
}

function WatchPanel({ routine }: { routine: Routine }) {
  const [expanded, setExpanded] = useState(() => typeof window !== "undefined" && window.location.hash === "#slack" &&
    new URLSearchParams(window.location.search).get("rutin") === routine.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const secret = useRef<HTMLInputElement>(null);
  const query = useQuery({
    queryKey: ["slack-watch", routine.id, routine.updatedAt],
    queryFn: () => api.slackWatch(routine.id),
    gcTime: 0,
    retry: false,
    refetchInterval: ({ state }) => {
      if (busy || !state.data?.configured || state.data.status === "paused") return false;
      return state.data.status === "connecting" ? 3000 : 30_000;
    },
  });
  const watch = query.data;
  if (!watch) {
    if (!query.isError) return null;
    return <Button size="sm" onClick={() => void query.refetch()}>Hämta Slack-status igen</Button>;
  }
  if (!watch.eligible && !watch.configured) return null;
  const channel = watch.label ?? watch.channel;
  const status = routine.status === "paused" ? "paused" : watch.status;
  const canConnect = watch.eligible && status !== "paused" && (!watch.configured || status === "error");
  const schedule = routine.description.toLocaleLowerCase("sv");

  // Only GET status enters React Query. Do not retain the secret in state,
  // mutation variables, navigation, browser form data or server error messages.
  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !canConnect || !secret.current) return;
    const form = new FormData(event.currentTarget);
    const teamId = String(form.get("teamId")).trim();
    const appId = String(form.get("appId")).trim();
    const appToken = secret.current.value.trim();
    secret.current.value = "";
    if (!/^T[A-Z0-9]+$/.test(teamId) || !/^A[A-Z0-9]+$/.test(appId) || !/^xapp-[A-Za-z0-9-]+$/.test(appToken)) {
      setError("Kontrollera att arbetsytans id börjar med T, appens id med A och appnyckeln med xapp-. Ange nyckeln igen.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await api.connectSlackWatch(routine.id, { teamId, appId, appToken });
      await query.refetch();
    } catch (e) {
      setError(e instanceof ApiError && e.status === 409
        ? "Anslutningen eller rutinen har ändrats. Öppna rutinen igen och kontrollera inställningarna."
        : "Det gick inte att ansluta. Kontrollera båda id-numren och att appnyckeln har connections:write. Ange nyckeln igen.");
    } finally { setBusy(false); }
  }

  async function disconnect() {
    if (busy || !confirm) return;
    setError(null);
    setBusy(true);
    try {
      await api.disconnectSlackWatch(routine.id);
      setConfirm(false);
      await query.refetch();
    } catch { setError("Det gick inte att koppla från. Kontrollera anslutningen och försök igen."); }
    finally { setBusy(false); }
  }

  return (
    <section className="rounded-xl border border-line text-[13px] [overflow-wrap:anywhere]" data-testid="slack-watch">
      <button type="button" className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left hover:bg-surface-2"
        aria-expanded={expanded} onClick={() => { setExpanded(!expanded); setConfirm(false); setError(null); }}>
        <Radio aria-hidden className={status === "connected" ? "size-4 shrink-0 text-ok" : "size-4 shrink-0 text-text-3"} />
        <span className="min-w-0 flex-1">
          <span className="block font-medium text-text">Slack i realtid</span>
          <span className="block truncate text-xs text-text-3">{channel}</span>
        </span>
        <span role="status" className={status === "error" ? "text-attention" : "text-text-2"}>{labels[status]}</span>
        <ChevronDown aria-hidden className={expanded ? "size-4 rotate-180 text-text-3" : "size-4 text-text-3"} />
      </button>
      {expanded && (
        <div className="flex flex-col gap-3 border-t border-line p-3 leading-relaxed text-text-2">
          <p>
            {status === "paused" ? "Återuppta rutinen för att bevaka kanalen." :
              "Nya inlägg kan starta kontrollen direkt. Den schemalagda kontrollen " + schedule + " finns kvar som reserv."}
            {watch.lastEventAt && <span className="block text-xs text-text-3">Senaste händelse {formatFull(watch.lastEventAt)}</span>}
          </p>
          {status === "error" && <p className="text-attention">Slack-anslutningen fungerar inte. Kontrollera appen och anslut på nytt.</p>}
          {canConnect && (
            <form autoComplete="off" onSubmit={connect} className="flex flex-col gap-3">
              <details className="rounded-lg bg-surface-2 px-3 py-2">
                <summary className="cursor-pointer font-medium text-text">Skapa en Slack-app med bara läsrätt</summary>
                <ol className="mt-2 list-decimal space-y-1.5 pl-4">
                  <li>Skapa en separat app på <a href="https://api.slack.com/apps" target="_blank" rel="noopener noreferrer" className="text-accent-text underline">Slack Apps</a>. App-id finns under Basic Information.</li>
                  <li>Aktivera Socket Mode och skapa en appnyckel med <code>connections:write</code>. Den öppnar anslutningen till Slack.</li>
                  <li>Ge boten enbart <code>channels:history</code> under OAuth &amp; Permissions. Välj <code>message.channels</code> under Event Subscriptions → Subscribe to bot events.</li>
                  <li>Installera appen i arbetsytan och bjud bara in den i {channel}. Arbetsytans id finns efter <code>app.slack.com/client/</code> i Slack på webben.</li>
                </ol>
              </details>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Arbetsytans id" htmlFor="slack-watch-team">
                  <TextInput id="slack-watch-team" name="teamId" required placeholder="T…" spellCheck={false} disabled={busy} />
                </Field>
                <Field label="App-id" htmlFor="slack-watch-app">
                  <TextInput id="slack-watch-app" name="appId" required placeholder="A…" spellCheck={false} disabled={busy} />
                </Field>
              </div>
              <Field label="Appnyckel" htmlFor="slack-watch-token" hint="Använd appens xapp-nyckel för Socket Mode.">
                <TextInput ref={secret} type="password" id="slack-watch-token" data-testid="slack-watch-token"
                  placeholder="xapp-…" autoComplete="off" autoCapitalize="none" spellCheck={false} required disabled={busy} />
              </Field>
              <Button type="submit" className="self-start" disabled={busy} data-testid="slack-watch-connect">
                {busy ? "Ansluter …" : "Anslut Slack"}
              </Button>
            </form>
          )}
          {watch.configured && (
            <div className="flex flex-wrap gap-2">
              {confirm ? <>
                <p className="w-full">Koppla från realtid? Rutinens schema ändras inte.</p>
                <Button variant="danger" disabled={busy} onClick={() => void disconnect()}>Koppla från</Button>
                <Button variant="ghost" disabled={busy} onClick={() => setConfirm(false)}>Avbryt</Button>
              </> : <Button disabled={busy} onClick={() => setConfirm(true)}>Koppla från realtid</Button>}
            </div>
          )}
          <ErrorText error={error} />
        </div>
      )}
    </section>
  );
}
