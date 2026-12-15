"use client";

import type { AdminConnector, AdminConnectorsResponse, ConnectionStatus, CreateConnectorResponse, SyncConnectorResponse } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { CircleAlert, MailSearch, Plus, RefreshCw, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Dialog } from "radix-ui";
import { api, errorMessage } from "@/lib/api";
import { CONNECTOR_PRESETS, type ConnectorPreset, PRESET_GROUPS, sameConnectorUrl } from "@/lib/connector-presets";
import { formatWhen } from "@/lib/format";
import { AUTH_MODE_LABELS } from "@/lib/labels";
import { hostOf, presetForAddress } from "@/lib/preset-match";
import { qk, useAdminConnectors, useConnectors } from "@/lib/queries";
import { ConnectorIcon } from "../connectors/connector-icon";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ErrorText } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { AcceptLabels } from "./accept-labels";
import { ConnectorForm, RedirectUri } from "./connector-form";
import { ConnectorUsage } from "./connector-usage";
import { ToolReview } from "./tool-review";
import { TriggerSourcesAdmin, TriggerSourcesSummary } from "./trigger-sources-admin";

function useRefresh() {
  const qc = useQueryClient();
  return (id?: string, saved?: AdminConnector) => {
    // The hub's answer goes into the list at once: a form opened again before the refetch is back starts from
    // what was just saved, not from the old values (which saving again would write back).
    if (saved) {
      qc.setQueryData<AdminConnectorsResponse>(qk.admin.connectors, (old) =>
        old ? { connectors: old.connectors.map((c) => (c.id === saved.id ? saved : c)) } : old,
      );
    }
    void qc.invalidateQueries({ queryKey: qk.admin.connectors });
    void qc.invalidateQueries({ queryKey: qk.connectors });
    void qc.invalidateQueries({ queryKey: ["tools"] });
    if (id) void qc.invalidateQueries({ queryKey: qk.admin.connectorTools(id) });
  };
}

function syncText(res: SyncConnectorResponse): string {
  const parts = [
    `${res.added.length} nya`,
    `${res.changed.length} ändrade`,
    `${res.removed.length} borttagna`,
  ];
  return `Verktygen hämtades: ${parts.join(", ")}. ${res.connector.toolCount} verktyg totalt.`;
}

function AdminConnectorCard({ connector, status }: { connector: AdminConnector; status?: ConnectionStatus }) {
  const personal = connector.auth.mode === "user_secret" && connector.enabled;
  const needsKey = personal && (status === "not_connected" || status === "needs_auth" || (!status && !connector.lastSyncAt));
  const relay = presetForAddress(connector.url ?? "")?.key === "relay";
  const refresh = useRefresh();
  const [editing, setEditing] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [sources, setSources] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const sync = async () => {
    setSyncing(true);
    setSyncResult(null);
    try {
      const res = await api.admin.syncConnector(connector.id);
      setSyncResult({ tone: "ok", text: syncText(res) });
      if (res.changed.length > 0 || res.added.length > 0) setReviewing(true);
      refresh(connector.id);
    } catch (err) {
      setSyncResult({ tone: "error", text: errorMessage(err) });
    } finally {
      setSyncing(false);
    }
  };

  const setEnabled = async (enabled: boolean) => {
    setError(null);
    try {
      await api.admin.updateConnector(connector.id, { enabled });
      refresh(connector.id);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const remove = async () => {
    setError(null);
    try {
      await api.admin.deleteConnector(connector.id);
      refresh();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <li className="rounded-xl border border-line p-4" data-testid="admin-connector" data-connector-name={connector.name}>
      <div className="flex flex-wrap items-start gap-3">
        <ConnectorIcon icon={connector.icon} host={hostOf(connector.url)} size={34} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-[14.5px] font-semibold">{connector.name}</h4>
            <code className="text-xs text-text-3">{connector.slug}</code>
            {!connector.enabled && <Badge>Avstängd</Badge>}
            {connector.unreviewedCount > 0 && (
              <Badge tone="attention">
                <span data-testid="unreviewed-count">{connector.unreviewedCount}</span> att godkänna
              </Badge>
            )}
          </div>
          <p className="mt-0.5 truncate text-xs text-text-3">
            {connector.kind === "command" ? `Kommando: ${connector.command?.command ?? ""}` : connector.url}
          </p>
          <p className="mt-0.5 text-xs text-text-3">
            {AUTH_MODE_LABELS[connector.auth.mode]} · {connector.toolCount} verktyg
            {connector.lastSyncAt ? ` · hämtade ${formatWhen(connector.lastSyncAt)}` : " · verktygen har inte hämtats"}
            <TriggerSourcesSummary connectorId={connector.id} />
          </p>
        </div>
        <Switch label={`${connector.name} påslagen`} checked={connector.enabled} onCheckedChange={(v) => void setEnabled(v)} />
      </div>
      <AcceptLabels connectors={[connector]} />

      {connector.lastSyncError && !syncResult && (
        <p className="mt-2 flex items-start gap-1.5 text-[13.5px] text-danger" role="alert">
          <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          Senaste hämtningen misslyckades: {connector.lastSyncError}
        </p>
      )}
      {needsKey ? (
        <p className="mt-2 text-[13px] text-text-2">
          {status === "needs_auth" ? "Anslut ditt konto igen för att hämta verktygen."
            : relay ? "Hämta botens nyckel i Relay → Inställningar → API-nycklar. Verktygen hämtas när du ansluter."
            : "Ange din nyckel för att ansluta kontot och hämta verktygen."}
        </p>
      ) : connector.auth.mode === "oauth" && connector.toolCount === 0 && status !== "connected" && (
        <p className="mt-2 text-[13px] text-text-3">
          {relay
            ? "Relay använder API-nyckel. Välj Ändra och sedan Egen nyckel per person."
            : "Koppla ditt eget konto under Appar för att hämta verktygen."}
        </p>
      )}

      {!editing && (
        <div className="mt-3 flex flex-wrap gap-2">
          {needsKey && <KeyLink connector={connector} renew={status === "needs_auth"} />}
          <Button size="sm" onClick={() => setEditing(true)}>
            Ändra
          </Button>
          {!needsKey && <Button size="sm" onClick={() => void sync()} disabled={syncing} data-testid="sync-tools">
            {syncing ? <Spinner className="size-3" /> : <RefreshCw className="size-3" aria-hidden />}
            Synka verktyg
          </Button>}
          <Button
            size="sm"
            variant={connector.unreviewedCount > 0 ? "primary" : "secondary"}
            onClick={() => setReviewing(!reviewing)}
            aria-expanded={reviewing}
            data-testid="review-tools"
            disabled={connector.toolCount === 0}
          >
            <ShieldCheck className="size-3.5" aria-hidden />
            {reviewing ? "Dölj" : "Godkänn verktyg"}
          </Button>
          <Button
            size="sm"
            onClick={() => setSources(!sources)}
            aria-expanded={sources}
            data-testid="trigger-sources-toggle"
            disabled={connector.toolCount === 0}
          >
            <MailSearch className="size-3.5" aria-hidden />
            Källa för triggers
          </Button>
          {confirmDelete ? (
            <div className="flex w-full flex-col gap-2 rounded-lg border border-danger/30 bg-danger-soft p-3">
              <p className="text-[13.5px]">
                Ta bort {connector.name}? Alla personers kopplade konton, alla bots åtkomst och verktygsreglerna för
                kopplingen tas bort. Loggen finns kvar. Det går inte att ångra.
              </p>
              <p className="text-[13.5px]">
                <ConnectorUsage
                  connectorId={connector.id}
                  verb="delete"
                  shared={connector.auth.mode === "none" || connector.auth.mode === "shared_secret"}
                />
              </p>
              <div className="flex gap-2">
                <Button size="sm" variant="danger" onClick={() => void remove()} data-testid="confirm-delete-connector">
                  Ta bort kopplingen
                </Button>
                <Button size="sm" onClick={() => setConfirmDelete(false)}>
                  Avbryt
                </Button>
              </div>
            </div>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(true)}>
              Ta bort
            </Button>
          )}
        </div>
      )}
      {syncResult && (
        <p
          className={`mt-2 text-[13.5px] ${syncResult.tone === "ok" ? "text-text-2" : "text-danger"}`}
          role={syncResult.tone === "ok" ? "status" : "alert"}
          data-testid="sync-result"
          data-tone={syncResult.tone}
        >
          {syncResult.text}
        </p>
      )}
      {error && (
        <div className="mt-2">
          <ErrorText error={error} />
        </div>
      )}
      {editing && (
        <div className="mt-3">
          <ConnectorForm
            connector={connector}
            onDone={(saved) => {
              setEditing(false);
              if (saved) refresh(connector.id, saved);
            }}
          />
        </div>
      )}
      {reviewing && (
        <div className="mt-4 border-t border-line pt-4">
          <ToolReview connector={connector} />
        </div>
      )}
      {sources && (
        <div className="mt-4 border-t border-line pt-4">
          <TriggerSourcesAdmin connector={connector} />
        </div>
      )}
    </li>
  );
}

function KeyLink({ connector, renew }: { connector: AdminConnector; renew?: boolean }) {
  return (
    <Dialog.Close asChild>
      <Link href={`/kopplingar/${connector.id}?anslut=1`} className="inline-flex min-h-8 items-center rounded-lg bg-accent px-3 text-[13px] font-medium text-on-accent hover:brightness-110">
        {renew ? "Anslut igen" : "Ange API-nyckel"}
      </Link>
    </Dialog.Close>
  );
}

function CreatedNotice({ created }: { created: CreateConnectorResponse }) {
  const { connector, sync } = created;
  if (connector.enabled && connector.auth.mode === "user_secret" && !sync) {
    return (
      <div role="status" data-testid="connector-created" data-tone="ok" className="rounded-xl border border-line bg-surface-2 px-4 py-3 text-sm">
        <p>{connector.name} är tillagd. Ange din personliga nyckel för att hämta verktygen.</p>
        <KeyLink connector={connector} />
      </div>
    );
  }
  if (sync && !sync.ok) {
    return (
      <p className="flex items-start gap-1.5 text-[13.5px] text-danger" role="alert" data-testid="connector-created" data-tone="error">
        <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        <span>
          {connector.name} sparades, men verktygen kunde inte hämtas: {sync.error ?? "okänt fel"} Rätta adressen eller
          inloggningen under Ändra och tryck sedan Synka verktyg.
        </span>
      </p>
    );
  }
  return (
    <p className="text-[13.5px] text-text-2" role="status" data-testid="connector-created" data-tone="ok">
      {connector.name} lades till.{" "}
      {sync
        ? `${sync.added.length === 1 ? "1 verktyg hämtades" : `${sync.added.length} verktyg hämtades`} och väntar på godkännande.`
        : "Koppla ditt eget konto under Appar så hämtas verktygen."}
    </p>
  );
}

/** How many connectors are already on the preset's server. */
function addedCount(p: ConnectorPreset, existing: AdminConnector[]): number {
  return existing.filter((c) => sameConnectorUrl(c.url, p.url)).length;
}

/** The preset as the form gets it: one already added becomes one more of the same (e.g. Gmail privat), so a person can connect a second account. */
function presetToFill(p: ConnectorPreset, existing: AdminConnector[]): ConnectorPreset {
  const added = addedCount(p, existing);
  if (!added) return p;
  return {
    ...p,
    name: `${p.name} ${added + 1}`,
    hint: `${p.name} finns redan. Ge den här ett eget namn, t.ex. ${p.name} privat, så kan var och en koppla ett konto till. ${p.hint}`,
  };
}

/** Ready-made connectors: one click opens the form filled in. Those already added are marked. */
function PresetPicker({ existing, onPick }: { existing: AdminConnector[]; onPick: (p: ConnectorPreset) => void }) {
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-line p-3" data-testid="connector-presets">
      <div>
        <h4 className="text-[13.5px] font-medium">Vanliga kopplingar</h4>
        <p className="text-xs text-text-3">
          Välj en så fylls formuläret i. Du ser över det och sparar. En tillagd kan läggas till igen under ett annat namn,
          för ett konto till.
        </p>
      </div>
      {PRESET_GROUPS.map((group) => (
        <div key={group} className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-text-3">{group}</span>
          <div className="flex flex-wrap gap-2">
            {CONNECTOR_PRESETS.filter((p) => p.group === group).map((p) => {
              const added = addedCount(p, existing);
              return (
                <button
                  key={p.key}
                  type="button"
                  onClick={() => onPick(presetToFill(p, existing))}
                  title={added ? `${p.name} finns redan – lägg till en till för ett konto till` : p.description}
                  data-testid={`preset-${p.key}`}
                  data-added={added > 0 ? "true" : undefined}
                  className="flex items-center gap-2 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[13.5px] hover:bg-surface-2"
                >
                  <ConnectorIcon icon={{ initial: p.initial, color: p.color }} brand={p.key} size={22} />
                  {p.name}
                  {added > 0 && <Badge tone="ok">Tillagd</Badge>}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Admin → Kopplingar: MCP servers people can connect, and review of their tools. `initialPreset`
 * (a preset's key, from Appar's "Lägg till" or ?installningar=kopplingar&preset=<key>) opens the
 * form filled in from that preset, once the list is loaded.
 */
export function ConnectorsAdmin({ initialPreset }: { initialPreset?: string | null }) {
  const connectors = useAdminConnectors();
  const accounts = useConnectors();
  const statuses = new Map(accounts.data?.map((c) => [c.id, c.status]));
  const refresh = useRefresh();
  const [adding, setAdding] = useState(false);
  const [preset, setPreset] = useState<ConnectorPreset | null>(null);
  const [created, setCreated] = useState<CreateConnectorResponse | null>(null);
  const usedInitial = useRef(false);

  useEffect(() => {
    if (usedInitial.current || !initialPreset || !connectors.data) return;
    usedInitial.current = true;
    const p = CONNECTOR_PRESETS.find((x) => x.key === initialPreset);
    if (!p) return;
    setPreset(presetToFill(p, connectors.data));
    setCreated(null);
    setAdding(true);
  }, [initialPreset, connectors.data]);

  return (
    <section className="flex flex-col gap-4" aria-labelledby="connectors-admin-title" data-testid="connectors-admin">
      <div className="flex items-center justify-between gap-2">
        <h3 id="connectors-admin-title" className="text-[14.5px] font-semibold">
          Kopplingar (MCP-servrar)
        </h3>
        {!adding && (
          <Button
            size="sm"
            onClick={() => {
              setPreset(null);
              setAdding(true);
            }}
            data-testid="add-connector"
          >
            <Plus className="size-3.5" aria-hidden />
            Lägg till
          </Button>
        )}
      </div>
      <p className="text-[13.5px] text-text-2">
        Lägg till en koppling en gång; var och en kopplar sedan sitt eget konto under Appar. Verktyg som ingen admin
        har godkänt frågar alltid ägaren innan de körs, vad servern än påstår om dem.
      </p>
      <div className="flex flex-col gap-1.5 rounded-lg border border-line p-3">
        <span className="text-[13.5px] font-medium">Omdirigeringsadress för OAuth-appar</span>
        <RedirectUri />
      </div>
      {!adding && connectors.data && (
        <PresetPicker
          existing={connectors.data}
          onPick={(p) => {
            setPreset(p);
            setCreated(null);
            setAdding(true);
          }}
        />
      )}
      {adding && (
        <ConnectorForm
          key={preset?.key ?? "custom"}
          {...(preset ? { preset } : {})}
          onDone={(saved, sync) => {
            setAdding(false);
            setPreset(null);
            if (saved) {
              setCreated({ connector: saved, sync: sync ?? null });
              refresh(saved.id);
            }
          }}
        />
      )}
      {created && !adding && <CreatedNotice created={created} />}
      {connectors.isPending ? (
        <Spinner className="size-4 text-text-3" label="Laddar" />
      ) : connectors.error ? (
        <p role="alert" className="text-sm text-danger">{errorMessage(connectors.error)}</p>
      ) : connectors.data.length === 0 ? (
        <p className="text-[13.5px] text-text-3">Inga kopplingar än.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {connectors.data.map((c) => (
            <AdminConnectorCard key={c.id} connector={c} status={statuses.get(c.id)} />
          ))}
        </ul>
      )}
    </section>
  );
}
