"use client";

import type { SlackWorkspaceResponse } from "@redaktionen/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { formatFull, formatWhen } from "@/lib/format";
import { qk } from "@/lib/queries";
import { Button } from "../ui/button";
import { ErrorText, Field, TextInput } from "../ui/field";
import { Spinner } from "../ui/spinner";

const CONFIG = /^xoxe\.[A-Za-z0-9.-]+$/;
const REFRESH = /^xoxe-[A-Za-z0-9-]+$/;

/**
 * Admin → Slack-arbetsyta: the app configuration token pair the hub uses to create each bot's own Slack app ("Anslut"
 * on the bot). Write only (G-10); the hub rotates the token by itself.
 */
export function SlackWorkspaceAdmin() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: qk.admin.slackWorkspace, queryFn: api.admin.slackWorkspace });
  const [configToken, setConfigToken] = useState("");
  const [refreshToken, setRefreshToken] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ws = q.data?.workspace ?? null;
  const ready = CONFIG.test(configToken.trim()) && REFRESH.test(refreshToken.trim());

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.admin.saveSlackWorkspace({ configToken: configToken.trim(), refreshToken: refreshToken.trim() });
      qc.setQueryData<SlackWorkspaceResponse>(qk.admin.slackWorkspace, res);
      setEditing(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setConfigToken("");
      setRefreshToken("");
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.admin.removeSlackWorkspace();
      qc.setQueryData<SlackWorkspaceResponse>(qk.admin.slackWorkspace, { workspace: null });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="flex flex-col gap-3" aria-labelledby="slack-workspace-title" data-testid="slack-workspace-admin">
      <div>
        <h3 id="slack-workspace-title" className="text-[14.5px] font-semibold">
          Slack-arbetsyta
        </h3>
        <p className="mt-0.5 text-[13.5px] text-text-2">
          Med en kopplad arbetsyta räcker det att ägaren trycker Anslut under botens Slack, så skapas en egen Slack-app för boten.
        </p>
      </div>
      {q.isPending ? (
        <Spinner className="size-4 text-text-3" label="Laddar" />
      ) : q.error ? (
        <ErrorText error={errorMessage(q.error)} />
      ) : ws && !editing ? (
        <div className="flex flex-col gap-2">
          <p className={`text-[13.5px] font-medium ${ws.error ? "text-danger" : "text-ok"}`} role="status" data-testid="slack-workspace-status">
            {ws.error ? `Fel: ${ws.error}` : `Ansluten till ${ws.teamName ?? ws.teamId ?? "Slack"} · förnyas automatiskt`}
          </p>
          {ws.expiresAt && !ws.error && (
            <p className="text-xs text-text-3">
              Nuvarande token gäller till <span title={formatFull(ws.expiresAt)}>{formatWhen(ws.expiresAt)}</span>.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => setEditing(true)} data-testid="slack-workspace-replace">
              Byt token
            </Button>
            <Button size="sm" variant="danger" disabled={busy} onClick={() => void remove()} data-testid="slack-workspace-remove">
              Ta bort
            </Button>
          </div>
          <ErrorText error={error} />
        </div>
      ) : (
        <form className="flex max-w-md flex-col gap-3" onSubmit={(e) => void save(e)} autoComplete="off" data-testid="slack-workspace-form">
          <ol className="flex list-decimal flex-col gap-1 pl-5 text-[13px] leading-relaxed text-text-2">
            <li>
              Öppna{" "}
              <a href="https://api.slack.com/apps" target="_blank" rel="noreferrer" className="font-medium text-accent-text hover:underline">
                api.slack.com/apps
              </a>{" "}
              inloggad i rätt arbetsyta (du behöver få skapa appar där).
            </li>
            <li>
              Under <b>Your App Configuration Tokens</b>: tryck <b>Generate Token</b> och välj arbetsytan.
            </li>
            <li>
              Kopiera <b>Access Token</b> och <b>Refresh Token</b> och klistra in dem här.
            </li>
          </ol>
          <Field label="Access Token" htmlFor="slack-config-token" hint="Börjar med xoxe.">
            <TextInput
              id="slack-config-token"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={configToken}
              onChange={(e) => setConfigToken(e.target.value)}
              placeholder="xoxe.xoxp-…"
              data-testid="slack-config-token"
            />
          </Field>
          <Field label="Refresh Token" htmlFor="slack-refresh-token" hint="Börjar med xoxe-">
            <TextInput
              id="slack-refresh-token"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={refreshToken}
              onChange={(e) => setRefreshToken(e.target.value)}
              placeholder="xoxe-…"
              data-testid="slack-refresh-token"
            />
          </Field>
          <p className="text-xs text-text-3">Sparas krypterat och visas aldrig igen. Stringer förnyar token själv var tolfte timme.</p>
          <ErrorText error={error} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" size="sm" disabled={busy || !ready} data-testid="slack-workspace-save">
              {busy && <Spinner className="size-3" />}
              Spara
            </Button>
            {ws && (
              <Button size="sm" onClick={() => setEditing(false)}>
                Avbryt
              </Button>
            )}
          </div>
        </form>
      )}
    </section>
  );
}
