"use client";

import type { Bot } from "@redaktionen/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { formatFull, formatWhen } from "@/lib/format";
import { qk, refresh } from "@/lib/queries";
import { Button } from "../ui/button";
import { ErrorText } from "../ui/field";
import { Spinner } from "../ui/spinner";

/**
 * Inställningar → Slack → Externa botar: bots from other systems in the same Slack workspace that may talk with this
 * bot. Owner only. Allowed ones are answered with the owner's tools and rules; every write asks the owner.
 */
export function SlackExternalBots({ bot }: { bot: Bot }) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: qk.slackExternal(bot.id), queryFn: () => api.slackExternalBots(bot.id) });
  const [picking, setPicking] = useState(false);
  const workspace = useQuery({
    queryKey: qk.slackWorkspaceBots(bot.id),
    queryFn: () => api.slackWorkspaceBots(bot.id),
    enabled: picking,
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      await Promise.all([
        refresh(qc, { queryKey: qk.slackExternal(bot.id), exact: true }),
        refresh(qc, { queryKey: qk.slackWorkspaceBots(bot.id), exact: true }),
      ]);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };
  const allow = (slackUserId: string) => void run(slackUserId, () => api.allowSlackExternalBot(bot.id, slackUserId));
  const allowed = list.data?.allowed ?? [];
  const seen = list.data?.seen ?? [];
  const candidates = (workspace.data?.bots ?? []).filter((b) => !b.allowed);

  return (
    <div className="flex flex-col gap-2 border-t border-line pt-3" data-testid="slack-external">
      <p className="text-[13px] font-medium">Externa botar</p>
      <p className="text-[12.5px] text-text-2">
        Botar från andra system i Slack. En tillåten bot får svar av {bot.name} med dina verktyg och regler, och allt som ändrar något
        frågar dig först.
      </p>
      {list.isPending ? (
        <Spinner className="size-3 text-text-3" label="Laddar" />
      ) : list.error ? (
        <ErrorText error={errorMessage(list.error)} />
      ) : (
        <>
          {allowed.length === 0 ? (
            <p className="text-[12.5px] text-text-3">Ingen tillåten än.</p>
          ) : (
            <ul className="flex flex-col gap-1" data-testid="slack-external-allowed">
              {allowed.map((e) => (
                <li key={e.id} className="flex items-center gap-2 text-[12.5px]">
                  <span className="min-w-0 flex-1 truncate">
                    <b>{e.name}</b>
                    {e.addedAt && (
                      <span className="text-text-3" title={formatFull(e.addedAt)}>
                        {" "}
                        · tillåten {formatWhen(e.addedAt)}
                      </span>
                    )}
                  </span>
                  <Button size="sm" disabled={busy !== null} onClick={() => void run(e.id, () => api.removeSlackExternalBot(bot.id, e.id))}>
                    {busy === e.id && <Spinner className="size-3" />}
                    Ta bort
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {seen.length > 0 && (
            <div className="flex flex-col gap-1" data-testid="slack-external-seen">
              <p className="text-[12.5px] text-text-3">Försökte nyligen prata med {bot.name}:</p>
              <ul className="flex flex-col gap-1">
                {seen.map((e) => (
                  <li key={e.id} className="flex items-center gap-2 text-[12.5px]">
                    <span className="min-w-0 flex-1 truncate">
                      <b>{e.name}</b>
                      {e.lastSeenAt && (
                        <span className="text-text-3" title={formatFull(e.lastSeenAt)}>
                          {" "}
                          · {formatWhen(e.lastSeenAt)}
                        </span>
                      )}
                    </span>
                    <Button size="sm" variant="primary" disabled={busy !== null} onClick={() => allow(e.slackUserId)}>
                      {busy === e.slackUserId && <Spinner className="size-3" />}
                      Tillåt
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
      {picking ? (
        <div className="flex flex-col gap-1 rounded-lg border border-line bg-surface-2 p-3" data-testid="slack-external-pick">
          {workspace.isPending ? (
            <Spinner className="size-3 text-text-3" label="Laddar" />
          ) : workspace.error ? (
            <ErrorText error={errorMessage(workspace.error)} />
          ) : candidates.length === 0 ? (
            <p className="text-[12.5px] text-text-3">Inga fler botar i arbetsytan.</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {candidates.map((b) => (
                <li key={b.slackUserId} className="flex items-center gap-2 text-[12.5px]">
                  <span className="min-w-0 flex-1 truncate">{b.name}</span>
                  <Button size="sm" variant="primary" disabled={busy !== null} onClick={() => allow(b.slackUserId)}>
                    {busy === b.slackUserId && <Spinner className="size-3" />}
                    Tillåt
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <div>
            <Button size="sm" onClick={() => setPicking(false)}>
              Stäng
            </Button>
          </div>
        </div>
      ) : (
        <div>
          <Button size="sm" onClick={() => setPicking(true)} data-testid="slack-external-add">
            Lägg till
          </Button>
        </div>
      )}
      <ErrorText error={error} />
    </div>
  );
}
