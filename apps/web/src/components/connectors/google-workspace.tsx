"use client";

import {
  GOOGLE_WORKSPACE_SERVICES, type Connector, type GoogleWorkspaceKey, type GoogleWorkspaceService,
  type GoogleWorkspaceStatus,
} from "@redaktionen/shared";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronRight, ExternalLink, LockKeyhole, Settings2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { api, ApiError, errorMessage } from "@/lib/api";
import { cn } from "@/lib/cn";
import type { ConnectorPreset } from "@/lib/connector-presets";
import { presetForHost } from "@/lib/preset-match";
import { CopyField } from "../settings/connector-form";
import { useShell } from "../shell/shell-context";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { ErrorText, Field, Select, TextInput } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { ConnectorIcon } from "./connector-icon";
import { googleNeedsBrowser } from "./use-connect";

type Key = GoogleWorkspaceKey;
type ServiceStatus = GoogleWorkspaceStatus["services"][number];
const order: Key[] = ["gmail", "google-drive", "google-sheets", "google-docs", "google-calendar", "google-slides"];
const services = order.map((key) => GOOGLE_WORKSPACE_SERVICES.find((s) => s.key === key)!);

const aliases: Record<Key, string> = {
  gmail: "gmail e-post mejl",
  "google-drive": "drive filer",
  "google-sheets": "sheets spreadsheets kalkylark",
  "google-docs": "docs dokument",
  "google-calendar": "calendar kalender",
  "google-slides": "slides presentationer",
};

function terms(search: string) {
  return search.trim().toLowerCase().split(/[\s-]+/).filter((t) => t && t !== "google" && t !== "workspace");
}

export function googleMatches(key: string | undefined, search: string) {
  const item = services.find((s) => s.key === key);
  if (!item) return false;
  const text = "google workspace " + aliases[item.key];
  return search.trim().toLowerCase().split(/[\s-]+/).every((part) => text.includes(part));
}

/** The list is only a shortcut. On open, ask the hub which services and clients are actually eligible. */
export function googleOffer(presets: ConnectorPreset[], connectors: Connector[], search: string) {
  const candidates = new Set(presets.filter((p) => p.group === "Google").map((p) => p.key));
  for (const c of connectors) {
    if (c.status !== "not_connected") continue;
    const preset = presetForHost(c.host);
    if (preset?.group === "Google") candidates.add(preset.key);
  }
  const matches = services.filter((s) => candidates.has(s.key) &&
    (googleMatches(s.key, search) || s.description.toLowerCase().includes(search.trim().toLowerCase())));
  if (!matches.length) return null;
  const specific = terms(search);
  const named = services.filter((s) => specific.length && specific.every((word) => aliases[s.key].includes(word)));
  const preferred = named.length === 1 && matches.includes(named[0]!) ? named[0]!.key : undefined;
  return { preferred };
}

function GoogleMark({ size }: { size: number }) {
  return <ConnectorIcon icon={{ initial: "G", color: "#4285F4" }} size={size} brand="google-workspace" />;
}

export function GoogleWorkspaceRow({ preferred, onOpen }: { preferred?: Key; onOpen: () => void }) {
  const match = services.find((s) => s.key === preferred);
  return (
    <li className="min-w-0" data-testid="preset-card" data-preset="google-workspace">
      <button type="button" aria-haspopup="dialog" aria-label="Google Workspace" data-testid="google-workspace"
        className="flex min-h-16 w-full items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2.5 text-left transition-colors hover:bg-surface-2" onClick={onOpen}>
        <GoogleMark size={36} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14.5px] font-semibold">Google Workspace</span>
          <span className="block truncate text-[13px] text-text-2">
            {match ? match.name + " och fler tjänster" : "Gmail, Drive, Kalkylark och fler"}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1 text-[13px] font-medium text-text-2">
          Välj <ChevronRight className="size-4" aria-hidden />
        </span>
      </button>
    </li>
  );
}

function selectable(row: ServiceStatus, admin: boolean, source: string) {
  return row.status === "available" ? admin : row.status === "not_connected" && !!source && row.sourceId === source;
}

const inactiveLabels: Record<ServiceStatus["status"], string> = {
  connected: "Ansluten",
  disabled: "Avstängd",
  needs_auth: "Anslut igen",
  custom: "Anpassad",
  available: "Kräver admin",
  not_connected: "Annan klient",
};

function ServiceRow({ service, row, enabled, checked, onChange }: {
  service: GoogleWorkspaceService; row?: ServiceStatus; enabled: boolean; checked: boolean; onChange: () => void;
}) {
  const status = row?.status;
  const link = !enabled && row?.connectorId && (status === "needs_auth" || status === "custom" || status === "connected");
  const id = "google-service-" + service.key;
  return (
    <li className={cn("flex items-center gap-2 px-3 py-2", checked && "bg-accent-soft", enabled && !checked && "hover:bg-surface-2")}>
      <label htmlFor={id} className={cn("flex min-w-0 flex-1 items-center gap-2.5", enabled && "cursor-pointer")}>
        <ConnectorIcon icon={{ initial: service.initial, color: service.color }} brand={service.key} size={30} />
        <span className="min-w-0">
          <span className="block text-[13.5px] font-medium">{service.name}</span>
          {enabled && <span className="block text-xs leading-snug text-text-3" id={id + "-desc"}>{service.description}</span>}
        </span>
      </label>
      <input id={id} data-testid={id} type="checkbox" aria-label={service.name} aria-describedby={enabled ? id + "-desc" : undefined}
        className={enabled ? "size-4 shrink-0 cursor-pointer accent-accent" : "sr-only"}
        checked={checked} disabled={!enabled} onChange={onChange} />
      {link && row ? (
        <Link href={"/kopplingar/" + row.connectorId}
          className={cn("inline-flex shrink-0 items-center gap-1 text-xs font-medium hover:underline",
            status === "connected" ? "text-ok" : "text-accent-text")}>
          {status === "connected" && <Check className="size-3.5" aria-hidden />}
          {inactiveLabels[row.status]} <ChevronRight className="size-3" aria-hidden />
        </Link>
      ) : !enabled && <span className="text-xs text-text-3">{status ? inactiveLabels[status] : "Otillgänglig"}</span>}
    </li>
  );
}

function Picker({ data, preferred, isAdmin, busy, error, onConnect, onAdvanced }: {
  data: GoogleWorkspaceStatus; preferred?: Key; isAdmin: boolean; busy: boolean;
  error: string | null;
  onConnect: (input: Parameters<typeof api.connectGoogleWorkspace>[0]) => void;
  onAdvanced: () => void;
}) {
  const initial = data.services.find((s) => s.key === preferred);
  const [source, setSource] = useState(() => initial?.status === "not_connected" && initial.sourceId &&
    data.sources.some((s) => s.id === initial.sourceId) ? initial.sourceId : data.sources[0]?.id ?? "");
  const [picked, setPicked] = useState<Key[]>(() => initial && selectable(initial, isAdmin, source) ? [initial.key] : []);
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const setup = data.sources.length === 0;
  const selected = picked.filter((key) => data.services.some((s) => s.key === key && selectable(s, isAdmin, source)));
  const scopes = new Set(services.filter((s) => selected.includes(s.key)).flatMap((s) => s.scope.split(" ")));
  const ready = selected.length > 0 && (setup ? isAdmin && !!clientId.trim() && !!secret.trim() : data.sources.some((s) => s.id === source));
  const hasAvailable = data.services.some((s) => s.status === "available");
  return (
    <form onSubmit={(e) => {
      e.preventDefault();
      if (!ready || busy) return;
      onConnect(setup
        ? { services: selected, client: { clientId: clientId.trim(), clientSecret: secret.trim() } }
        : { services: selected, sourceId: source });
    }}>
      <fieldset disabled={busy} className="min-w-0 space-y-3">
        {isAdmin && data.sources.length === 1 && (
          <p className="flex items-center gap-1.5 text-xs text-text-2">
            <LockKeyhole className="size-3.5 shrink-0" aria-hidden />
            <span className="[overflow-wrap:anywhere]">Google-inställningarna från {data.sources[0]!.name} återanvänds.</span>
          </p>
        )}
        {data.sources.length > 1 && (
          <Field label="Google-klient" htmlFor="google-source" hint="Varje klient har sina egna tjänster. Du väljer konto hos Google.">
            <Select id="google-source" data-testid="google-source" value={source} onChange={(e) => {
              const next = e.target.value;
              setSource(next);
              setPicked((keys) => keys.filter((key) => data.services.some((s) => s.key === key && selectable(s, isAdmin, next))));
            }}>
              {data.sources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field>
        )}
        <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line">
          {services.map((service) => {
            const row = data.services.find((s) => s.key === service.key);
            return (
              <ServiceRow key={service.key} service={service} row={row}
                enabled={!!row && selectable(row, isAdmin, source)} checked={selected.includes(service.key)}
                onChange={() => setPicked((keys) => keys.includes(service.key)
                  ? keys.filter((key) => key !== service.key) : [...keys, service.key])} />
            );
          })}
        </ul>
        {!selected.includes("google-drive") && selected.some((s) => ["google-docs", "google-sheets", "google-slides"].includes(s)) && (
          <p className="text-xs leading-relaxed text-text-2">
            Google ber även om läsåtkomst till filerna i Drive. Drive läggs bara till som egen app om du väljer den.
          </p>
        )}
        {!isAdmin && hasAvailable && <p className="text-xs text-text-3">En admin behöver lägga till nya tjänster innan du kan ansluta dem.</p>}
        {isAdmin && setup && hasAvailable && (
          <div className="space-y-2.5 rounded-xl border border-line bg-surface-2 p-3">
            <h3 className="flex items-center gap-1.5 text-[13.5px] font-semibold">
              <LockKeyhole className="size-4" aria-hidden /> Första anslutningen
            </h3>
            <p className="text-xs leading-relaxed text-text-2">
              Skapa en OAuth-klient för en webbapplikation i Google Cloud. Använd den här omdirigeringsadressen.
              Klienten kan återanvändas för fler tjänster.
            </p>
            <CopyField value={data.redirectUri} label="omdirigeringsadressen" />
            <div className="grid gap-2.5 sm:grid-cols-2">
              <Field htmlFor="google-client-id" label="Klient-id">
                <TextInput id="google-client-id" data-testid="google-client-id" value={clientId} onChange={(e) => setClientId(e.target.value)}
                  autoComplete="off" autoCapitalize="none" spellCheck={false} required maxLength={500} />
              </Field>
              <Field htmlFor="google-client-secret" label="Klienthemlighet">
                <TextInput id="google-client-secret" data-testid="google-client-secret" type="password" autoComplete="new-password"
                  value={secret} onChange={(e) => setSecret(e.target.value)} required maxLength={2000} />
              </Field>
            </div>
          </div>
        )}
        {isAdmin && (
          <details className="text-xs leading-relaxed text-text-2">
            <summary className="cursor-pointer font-medium">Google Cloud och behörigheter</summary>
            <p className="mt-1.5">
              Aktivera API och MCP-API för de valda tjänsterna. Markera ”Use this client for an AI-powered agent”
              på webbklienten och lägg till behörigheterna under Data Access.
            </p>
            {scopes.size ? <ul className="my-1.5 space-y-1 text-text-3">
              {[...scopes].map((s) => <li key={s} className="font-mono text-[11px] [overflow-wrap:anywhere]">{s}</li>)}
            </ul> : <p className="mt-1">Välj tjänster för att se vilka behörigheter de behöver.</p>}
            {!setup && <CopyField value={data.redirectUri} label="omdirigeringsadressen" />}
            <button type="button" className="mt-2 inline-flex items-center gap-1 font-medium text-accent-text" onClick={onAdvanced}>
              Avancerade inställningar <Settings2 className="size-3" aria-hidden />
            </button>
          </details>
        )}
      </fieldset>
      <div className="sticky -bottom-5 -mx-6 -mb-5 mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-line bg-surface px-6 py-3.5">
        {error && <div className="w-full [overflow-wrap:anywhere]"><ErrorText error={error} /></div>}
        <span className="text-xs text-text-2" aria-live="polite">
          {selected.length === 1 ? "1 vald" : selected.length + " valda"}
        </span>
        <Button type="submit" variant="primary" data-testid="google-connect" disabled={!ready || busy}>
          {busy ? <Spinner className="size-4" label="Ansluter" /> : <GoogleMark size={20} />}
          Anslut Google
        </Button>
      </div>
    </form>
  );
}

type WorkspaceDialogProps = { preferred?: Key; isAdmin: boolean; onClose: () => void };

export function GoogleWorkspaceDialog(props: WorkspaceDialogProps) {
  // Electron opens Google in the system browser. Start *and* finish there:
  // the callback must belong to the same signed-in browser session.
  if (googleNeedsBrowser()) {
    const url = "/kopplingar?workspace=google" + (props.preferred ? "&service=" + props.preferred : "");
    return (
      <Dialog open onOpenChange={(open) => { if (!open) props.onClose(); }} title="Google Workspace"
        description="Välj tjänster och godkänn åtkomsten i webbläsaren. Använd samma Stringer-konto som i datorappen.">
        <p className="mb-4 text-sm text-text-2">När du är klar visas tjänsterna här under Dina appar.</p>
        <a href={url} target="_blank" rel="noopener noreferrer" data-testid="google-workspace-browser"
          className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-accent px-4 py-2 text-sm font-medium text-on-accent"
          onClick={() => window.setTimeout(props.onClose, 0)}>
          Fortsätt i webbläsaren <ExternalLink aria-hidden className="size-4" />
        </a>
      </Dialog>
    );
  }
  return <WebWorkspaceDialog {...props} />;
}

function WebWorkspaceDialog({ preferred, isAdmin, onClose }: WorkspaceDialogProps) {
  const shell = useShell();
  const status = useQuery({ queryKey: ["google-workspace"], queryFn: api.googleWorkspace, staleTime: 0, gcTime: 0, retry: false, refetchOnWindowFocus: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const connect = async (input: Parameters<typeof api.connectGoogleWorkspace>[0]) => {
    setBusy(true);
    setError(null);
    try {
      const result = await api.connectGoogleWorkspace(input);
      window.location.assign(result.authorizationUrl);
    } catch (err) {
      setError(errorMessage(err));
      if (err instanceof ApiError && err.status === 409) await status.refetch();
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title="Google Workspace" width="max-w-lg"
      description="Välj tjänster och logga in hos Google. Dina bots kan få åtkomst automatiskt. Du styr åtkomsten per bot under Appar.">
      {status.isPending ? (
        <div className="flex justify-center py-8"><Spinner label="Hämtar Google-tjänster" /></div>
      ) : status.error ? (
        <div className="space-y-3">
          <ErrorText error={errorMessage(status.error)} />
          <Button size="sm" onClick={() => void status.refetch()}>Försök igen</Button>
        </div>
      ) : (
        <Picker key={status.dataUpdatedAt} data={status.data} isAdmin={isAdmin} preferred={preferred} busy={busy} error={error}
          onConnect={(input) => void connect(input)} onAdvanced={() => { onClose(); shell.openSettings("connectors"); }} />
      )}
    </Dialog>
  );
}
