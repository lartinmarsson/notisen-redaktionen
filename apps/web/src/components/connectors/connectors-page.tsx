"use client";

import type { Bot, Connector } from "@redaktionen/shared";
import { useQueries } from "@tanstack/react-query";
import { CheckCircle2, CircleAlert, KeyRound, Plug, RefreshCw, Unplug, X } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { OAUTH_ERROR_LABELS } from "@/lib/labels";
import { qk, useBots, useConnectors } from "@/lib/queries";
import { MenuButton } from "../shell/mobile-top-bar";
import { BotAvatar } from "../ui/avatar";
import { Button, IconButton } from "../ui/button";
import { ErrorText, TextInput } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { ConnectionStatusBadge } from "./connection-status";
import { ConnectorIcon } from "./connector-icon";
import { useConnectActions } from "./use-connect";

type Notice = { tone: "ok" | "error"; text: string };

/** The result of an OAuth sign-in, from the URL the hub sends the browser back to. Cleans the URL. */
function useReturnNotice(connectors: Connector[] | undefined): [Notice | null, () => void] {
  const params = useSearchParams();
  const router = useRouter();
  const [notice, setNotice] = useState<Notice | null>(null);
  const connectorId = params.get("connector");
  const result = params.get("connection");
  const reason = params.get("reason");

  useEffect(() => {
    if (!connectorId || !result) return;
    if (connectors === undefined) return; // wait for the name
    const name = connectors.find((c) => c.id === connectorId)?.name ?? "Appen";
    if (result === "connected") {
      setNotice({ tone: "ok", text: `${name} är kopplad. Dina bots kan nu använda den om du ger dem åtkomst.` });
    } else {
      const why = (reason && OAUTH_ERROR_LABELS[reason]) ?? "Inloggningen misslyckades. Försök igen.";
      setNotice({ tone: "error", text: `${name} kunde inte kopplas. ${why}` });
    }
    router.replace("/kopplingar");
  }, [connectorId, result, reason, connectors, router]);

  return [notice, () => setNotice(null)];
}

/** Which of your bots have access to each connector (from each bot's tool list). */
function useBotsByConnector(bots: Bot[]): Map<string, Bot[]> {
  const active = bots.filter((b) => !b.archived);
  const results = useQueries({
    queries: active.map((b) => ({ queryKey: qk.tools(b.id), queryFn: () => api.tools(b.id) })),
  });
  const map = new Map<string, Bot[]>();
  results.forEach((r, i) => {
    for (const c of r.data?.connectors ?? []) {
      if (c.access === "off") continue;
      map.set(c.connector.id, [...(map.get(c.connector.id) ?? []), active[i]!]);
    }
  });
  return map;
}

function SecretForm({
  connector,
  onSubmit,
  onCancel,
  busy,
}: {
  connector: Connector;
  onSubmit: (secret: string) => void;
  onCancel: () => void;
  busy: boolean;
}) {
  const [secret, setSecret] = useState("");
  const label = connector.secretLabel ?? "API-nyckel";
  const id = `secret-${connector.id}`;
  return (
    <form
      className="flex flex-col gap-2 rounded-lg border border-line bg-surface-2 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (secret.trim()) onSubmit(secret.trim());
      }}
    >
      <label htmlFor={id} className="text-[13px] font-medium">
        {label}
      </label>
      <TextInput
        id={id}
        type="password"
        autoComplete="off"
        spellCheck={false}
        autoFocus
        value={secret}
        onChange={(e) => setSecret(e.target.value)}
      />
      <p className="text-xs text-text-3">
        Nyckeln sparas krypterad och visas aldrig igen. Den används bara när dina egna bots använder {connector.name}.
      </p>
      <div className="flex gap-2">
        {/* Big enough to tap on a phone. */}
        <Button type="submit" variant="primary" className="h-10 sm:h-9" disabled={busy || !secret.trim()}>
          {busy && <Spinner className="size-3" />}
          Spara och koppla
        </Button>
        <Button className="h-10 sm:h-9" onClick={onCancel}>
          Avbryt
        </Button>
      </div>
    </form>
  );
}

function ConnectorCard({ connector, bots }: { connector: Connector; bots: Bot[] }) {
  const { connect, disconnect, busy, error } = useConnectActions(connector);
  const [askSecret, setAskSecret] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const { status, authMode } = connector;
  const disabled = status === "disabled";
  // No sign-in, or a key the admin entered once: connected for everyone, nothing to click.
  const shared = authMode === "none" || authMode === "shared_secret";

  const start = () => {
    if (authMode === "user_secret") setAskSecret(true);
    else void connect();
  };

  return (
    <li
      className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-4"
      data-testid="connector-card"
      data-connector-name={connector.name}
      id={`koppling-${connector.id}`}
    >
      <div className="flex items-start gap-3">
        <ConnectorIcon icon={connector.icon} size={40} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h2 className="text-[15px] font-semibold">{connector.name}</h2>
            <ConnectionStatusBadge status={status} />
          </div>
          {connector.description && <p className="mt-0.5 text-[13px] text-text-2">{connector.description}</p>}
          {status === "needs_auth" && (
            <p className="mt-1.5 flex items-start gap-1.5 text-[13px] text-attention" data-testid="connection-reason">
              <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              {connector.statusMessage ?? "Inloggningen behöver förnyas."}
            </p>
          )}
          {disabled && (
            <p className="mt-1.5 text-[13px] text-text-3">En admin har stängt av den här kopplingen. Dina bots kan inte använda den.</p>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-3">
        <span>{connector.toolCount === 1 ? "1 verktyg" : `${connector.toolCount} verktyg`}</span>
        {authMode === "oauth" && <span>Du loggar in hos tjänsten</span>}
        {shared && <span data-testid="connector-shared">Gemensam koppling – kopplad för alla, inget att logga in på</span>}
        {authMode === "user_secret" && (
          <span className="flex items-center gap-1">
            <KeyRound className="size-3" aria-hidden />
            Egen nyckel
          </span>
        )}
      </div>

      {bots.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-text-2" data-testid="connector-bots">
          <span className="text-text-3">Används av</span>
          {bots.map((b) => (
            <Link
              key={b.id}
              href={`/bot/${b.id}`}
              className="flex items-center gap-1 rounded-md border border-line px-1.5 py-0.5 hover:bg-surface-2"
            >
              <BotAvatar avatar={b.avatar} size={16} />
              {b.name}
            </Link>
          ))}
        </div>
      ) : (
        !disabled && (
          <p className="text-[12.5px] text-text-3">
            Ingen av dina bots använder den. Ge en bot åtkomst under Detaljer → Verktyg.
          </p>
        )
      )}

      {askSecret ? (
        <SecretForm
          connector={connector}
          busy={busy === "connect"}
          onCancel={() => setAskSecret(false)}
          onSubmit={(secret) => void connect(secret).then((ok) => ok && setAskSecret(false))}
        />
      ) : confirmDisconnect ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface-2 p-3">
          <span className="text-[13px]">
            Koppla från {connector.name}? Dina bots slutar kunna använda den tills du kopplar igen.
          </span>
          <Button
            size="sm"
            variant="danger"
            disabled={busy !== null}
            onClick={() => void disconnect().then(() => setConfirmDisconnect(false))}
            data-testid="confirm-disconnect"
          >
            Koppla från
          </Button>
          <Button size="sm" onClick={() => setConfirmDisconnect(false)}>
            Avbryt
          </Button>
        </div>
      ) : (
        !disabled &&
        !shared && (
          <div className="flex flex-wrap gap-2">
            {status === "not_connected" && (
              <Button variant="primary" onClick={start} disabled={busy !== null} data-testid="connect">
                {busy === "connect" ? <Spinner className="size-3.5" /> : <Plug className="size-4" aria-hidden />}
                Koppla
              </Button>
            )}
            {(status === "needs_auth" || status === "connected") && (
              <Button
                variant={status === "needs_auth" ? "primary" : "secondary"}
                onClick={start}
                disabled={busy !== null}
                data-testid="reconnect"
              >
                {busy === "connect" ? <Spinner className="size-3.5" /> : <RefreshCw className="size-4" aria-hidden />}
                Koppla om
              </Button>
            )}
            {(status === "connected" || status === "needs_auth") && (
              <Button variant="ghost" onClick={() => setConfirmDisconnect(true)} disabled={busy !== null} data-testid="disconnect">
                <Unplug className="size-4" aria-hidden />
                Koppla från
              </Button>
            )}
          </div>
        )
      )}
      <ErrorText error={error} />
    </li>
  );
}

function ConnectorsList() {
  const connectors = useConnectors();
  const bots = useBots();
  const byConnector = useBotsByConnector(bots.data ?? []);
  const [notice, clearNotice] = useReturnNotice(connectors.data);
  // Turned-off connectors stay listed ("Avstängd av admin"), after the usable ones.
  const enabled = (connectors.data ?? []).slice().sort((a, b) => Number(a.status === "disabled") - Number(b.status === "disabled"));

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4 px-3 py-5 sm:px-6">
      <p className="text-[13.5px] text-text-2">
        Koppla dina konton så att dina bots kan använda dem. En bot använder alltid ditt konto, och bara om du har gett
        den åtkomst. Allt som skickar, betalar eller raderar frågar dig först.
      </p>
      {notice && (
        <div
          role={notice.tone === "error" ? "alert" : "status"}
          data-testid="connect-notice"
          data-tone={notice.tone}
          className={`flex items-start gap-2 rounded-lg border px-3 py-2.5 text-[13.5px] ${
            notice.tone === "ok" ? "border-line bg-surface-2" : "border-danger/30 bg-danger-soft"
          }`}
        >
          {notice.tone === "ok" ? (
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-ok" aria-hidden />
          ) : (
            <CircleAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
          )}
          <span className="flex-1">{notice.text}</span>
          <IconButton label="Stäng" size="sm" className="-my-1" onClick={clearNotice}>
            <X className="size-3.5" aria-hidden />
          </IconButton>
        </div>
      )}
      {connectors.isPending ? (
        <div className="flex justify-center py-8 text-text-3">
          <Spinner className="size-5" label="Laddar" />
        </div>
      ) : connectors.error ? (
        <p role="alert" className="text-sm text-danger">{errorMessage(connectors.error)}</p>
      ) : enabled.length === 0 ? (
        <div className="py-16 text-center">
          <p className="text-[15px] font-medium">Inga appar att koppla än.</p>
          <p className="mt-1 text-[13px] text-text-3">När en admin lägger till en koppling dyker den upp här.</p>
        </div>
      ) : (
        <ul className="flex flex-col gap-3" data-testid="connector-list">
          {enabled.map((c) => (
            <ConnectorCard key={c.id} connector={c} bots={byConnector.get(c.id) ?? []} />
          ))}
        </ul>
      )}
    </div>
  );
}

/** "Koppla appar": every connector with your own status, as in Grok Bot's Connect apps. */
export function ConnectorsPage() {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-2 sm:px-4">
        <MenuButton />
        <Plug className="hidden size-4 text-text-2 sm:block" aria-hidden />
        <h1 className="text-[15px] font-semibold">Koppla appar</h1>
      </header>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <Suspense>
          <ConnectorsList />
        </Suspense>
      </div>
    </div>
  );
}
