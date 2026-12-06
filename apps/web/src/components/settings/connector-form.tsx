"use client";

import type {
  AdminConnector,
  ConnectorAuthMode,
  ConnectorTransport,
  CreateConnectorRequest,
  UpdateConnectorRequest,
} from "@redaktionen/shared";
import { KeyRound, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { AUTH_MODE_LABELS, TRANSPORT_LABELS } from "@/lib/labels";
import { ConnectorIcon } from "../connectors/connector-icon";
import { AVATAR_COLORS } from "../ui/avatar";
import { Badge } from "../ui/badge";
import { Button, IconButton } from "../ui/button";
import { ErrorText, Field, Select, TextArea, TextInput } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";

type HeaderRow = { name: string; value: string };

const AUTH_MODES: ConnectorAuthMode[] = ["none", "shared_secret", "user_secret", "oauth"];
const TRANSPORTS: ConnectorTransport[] = ["auto", "streamable_http", "sse"];

/** Where the provider must send people back after an OAuth sign-in (the hub's default). */
export function oauthRedirectUrl(): string {
  return typeof window === "undefined" ? "" : `${window.location.origin}/api/connectors/oauth/callback`;
}

export function CopyField({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <code
        className="min-w-0 flex-1 truncate rounded-md border border-line bg-surface-2 px-2.5 py-1.5 text-[12.5px]"
        data-testid="redirect-url"
        title={value}
      >
        {value}
      </code>
      <Button
        size="sm"
        aria-label={`Kopiera ${label}`}
        onClick={() => {
          void navigator.clipboard
            ?.writeText(value)
            .then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            })
            .catch(() => undefined);
        }}
      >
        {copied ? "Kopierad" : "Kopiera"}
      </Button>
    </div>
  );
}

/** A write-only secret: never shown, only whether one is stored. Empty keeps the stored one. */
function SecretInput({
  id,
  label,
  hasValue,
  value,
  onChange,
  hint,
}: {
  id: string;
  label: string;
  hasValue: boolean;
  value: string;
  onChange: (v: string) => void;
  hint?: string;
}) {
  return (
    <Field
      label={label}
      htmlFor={id}
      hint={hasValue ? "En hemlighet är inlagd. Skriv en ny för att byta den; lämna tomt för att behålla." : hint}
    >
      <div className="flex items-center gap-2">
        <TextInput
          id={id}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={hasValue ? "••••••••" : ""}
        />
        {hasValue && (
          <Badge tone="ok" className="h-6">
            <KeyRound className="size-2.5" aria-hidden />
            Inlagd
          </Badge>
        )}
      </div>
    </Field>
  );
}

/** Add or edit a connector. Remote servers only (see the note about command connectors). */
export function ConnectorForm({
  connector,
  onDone,
}: {
  connector?: AdminConnector;
  onDone: (saved: AdminConnector | null) => void;
}) {
  const editing = connector !== undefined;
  const idp = connector?.id ?? "new";
  const [name, setName] = useState(connector?.name ?? "");
  const [slug, setSlug] = useState(connector?.slug ?? "");
  const [description, setDescription] = useState(connector?.description ?? "");
  const [initial, setInitial] = useState(connector?.icon.initial ?? "");
  const [color, setColor] = useState<string>(connector?.icon.color ?? AVATAR_COLORS[0]);
  const [url, setUrl] = useState(connector?.url ?? "");
  const [transport, setTransport] = useState<ConnectorTransport>(connector?.transport ?? "auto");
  const [replaceHeaders, setReplaceHeaders] = useState(!editing || connector.headerNames.length === 0);
  const [headers, setHeaders] = useState<HeaderRow[]>([]);
  const [mode, setMode] = useState<ConnectorAuthMode>(connector?.auth.mode ?? "none");
  const [headerName, setHeaderName] = useState(connector?.auth.headerName ?? "");
  const [prefix, setPrefix] = useState(connector?.auth.prefix ?? "");
  const [secretLabel, setSecretLabel] = useState(connector?.auth.secretLabel ?? "");
  const [secret, setSecret] = useState("");
  const [scope, setScope] = useState(connector?.auth.oauth?.scope ?? "");
  const [clientId, setClientId] = useState(connector?.auth.oauth?.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [clearClientSecret, setClearClientSecret] = useState(false);
  const [enabled, setEnabled] = useState(connector?.enabled ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const icon = { initial: (initial.trim() || name.trim().slice(0, 1) || "?").toUpperCase(), color };
  const resetsConnections = editing && (url.trim() !== (connector.url ?? "") || mode !== connector.auth.mode);
  const isCommand = connector?.kind === "command";

  const headerRecord = (): Record<string, string> | undefined => {
    if (!replaceHeaders) return undefined;
    const rows = headers.filter((h) => h.name.trim());
    if (editing && rows.length === 0 && connector.headerNames.length === 0) return undefined;
    return Object.fromEntries(rows.map((h) => [h.name.trim(), h.value]));
  };

  const authBody = () => {
    const header =
      mode === "shared_secret" || mode === "user_secret"
        ? { headerName: headerName.trim() || null, prefix: prefix.trim() || null }
        : {};
    return {
      mode,
      ...header,
      ...(mode === "user_secret" ? { secretLabel: secretLabel.trim() || null } : {}),
      ...(mode === "shared_secret" && secret ? { secret } : {}),
      ...(mode === "oauth"
        ? {
            oauth: {
              scope: scope.trim() || null,
              clientId: clientId.trim() || null,
              ...(clearClientSecret ? { clientSecret: null } : clientSecret ? { clientSecret } : {}),
            },
          }
        : {}),
    };
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!editing && mode === "shared_secret" && !secret) return setError("Ange den delade nyckeln.");
    setBusy(true);
    try {
      const h = headerRecord();
      if (editing) {
        // Only what changed: the hub closes sessions when url, transport or auth are sent.
        const a = connector.auth;
        const authChanged =
          mode !== a.mode ||
          (headerName.trim() || null) !== a.headerName ||
          (prefix.trim() || null) !== a.prefix ||
          (secretLabel.trim() || null) !== a.secretLabel ||
          secret !== "" ||
          (scope.trim() || null) !== (a.oauth?.scope ?? null) ||
          (clientId.trim() || null) !== (a.oauth?.clientId ?? null) ||
          clientSecret !== "" ||
          clearClientSecret;
        const body: UpdateConnectorRequest = {
          name: name.trim(),
          description: description.trim() || null,
          icon,
          enabled,
          ...(!isCommand && url.trim() !== (connector.url ?? "") ? { url: url.trim() } : {}),
          ...(!isCommand && transport !== connector.transport ? { transport } : {}),
          ...(h ? { headers: h } : {}),
          ...(authChanged ? { auth: authBody() } : {}),
        };
        const res = await api.admin.updateConnector(connector.id, body);
        onDone(res.connector);
      } else {
        const body: CreateConnectorRequest = {
          name: name.trim(),
          ...(slug.trim() ? { slug: slug.trim() } : {}),
          description: description.trim() || null,
          icon,
          kind: "remote",
          enabled,
          url: url.trim(),
          transport,
          ...(h && Object.keys(h).length ? { headers: h } : {}),
          auth: authBody(),
        };
        const res = await api.admin.createConnector(body);
        onDone(res.connector);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={submit}
      className="flex flex-col gap-4 rounded-lg border border-line bg-surface-2 p-4"
      data-testid="connector-form"
      aria-label={editing ? `Ändra ${connector.name}` : "Ny koppling"}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Namn" htmlFor={`c-name-${idp}`}>
          <TextInput id={`c-name-${idp}`} value={name} onChange={(e) => setName(e.target.value)} placeholder="t.ex. Gmail" />
        </Field>
        {editing ? (
          <Field label="Kortnamn" htmlFor={`c-slug-${idp}`} hint="Används i verktygsnamnen och kan inte ändras.">
            <TextInput id={`c-slug-${idp}`} value={slug} disabled readOnly />
          </Field>
        ) : (
          <Field label="Kortnamn (valfritt)" htmlFor={`c-slug-${idp}`} hint="2–16 tecken, a–z och siffror. Tas annars från namnet.">
            <TextInput id={`c-slug-${idp}`} value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase())} />
          </Field>
        )}
      </div>
      <Field label="Beskrivning" htmlFor={`c-desc-${idp}`} hint="Visas för alla under Koppla appar.">
        <TextArea id={`c-desc-${idp}`} rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <div className="flex flex-col gap-1.5">
        <span className="text-[13px] font-medium">Ikon</span>
        <div className="flex flex-wrap items-center gap-3">
          <ConnectorIcon icon={icon} size={34} />
          <TextInput
            aria-label="Ikonens bokstäver (1–2 tecken)"
            maxLength={2}
            className="w-16 text-center"
            value={initial}
            placeholder={icon.initial}
            onChange={(e) => setInitial(e.target.value.toUpperCase())}
          />
          <div role="radiogroup" aria-label="Ikonens färg" className="flex flex-wrap gap-1.5">
            {AVATAR_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={color.toLowerCase() === c.toLowerCase()}
                aria-label={`Färg ${c}`}
                onClick={() => setColor(c)}
                className={`size-6 rounded-full ring-offset-2 ring-offset-surface-2 ${color.toLowerCase() === c.toLowerCase() ? "ring-2 ring-accent" : ""}`}
                style={{ background: c }}
              />
            ))}
          </div>
        </div>
      </div>

      {isCommand ? (
        <p className="rounded-lg border border-line bg-surface px-3 py-2 text-[13px] text-text-2">
          Kommandokoppling: <code>{connector.command?.command}</code> {connector.command?.args.join(" ")}. Kommandot ändras
          via hubbens API.
        </p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-[1fr_200px]">
          <Field label="Serverns adress (MCP)" htmlFor={`c-url-${idp}`} hint="t.ex. https://mcp.exempel.se/mcp">
            <TextInput id={`c-url-${idp}`} value={url} onChange={(e) => setUrl(e.target.value)} inputMode="url" spellCheck={false} />
          </Field>
          <Field label="Transport" htmlFor={`c-transport-${idp}`}>
            <Select id={`c-transport-${idp}`} value={transport} onChange={(e) => setTransport(e.target.value as ConnectorTransport)}>
              {TRANSPORTS.map((t) => (
                <option key={t} value={t}>
                  {TRANSPORT_LABELS[t]}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      )}

      {!isCommand && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1.5 text-[13px] font-medium">Fasta headers</legend>
          {editing && connector.headerNames.length > 0 && !replaceHeaders ? (
            <div className="flex flex-wrap items-center gap-1.5 text-[13px]">
              {connector.headerNames.map((h) => (
                <Badge key={h}>
                  {h}: värde inlagt
                </Badge>
              ))}
              <Button size="sm" variant="ghost" onClick={() => setReplaceHeaders(true)}>
                Ersätt headers
              </Button>
            </div>
          ) : (
            <>
              {editing && connector.headerNames.length > 0 && (
                <p className="text-xs text-text-3">Värdena visas aldrig. De headers du anger här ersätter alla nuvarande.</p>
              )}
              {headers.map((h, i) => (
                <div key={i} className="flex items-center gap-2">
                  <TextInput
                    aria-label={`Header ${i + 1}, namn`}
                    placeholder="Namn"
                    className="w-40"
                    value={h.name}
                    onChange={(e) => setHeaders(headers.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
                  />
                  <TextInput
                    aria-label={`Header ${i + 1}, värde`}
                    placeholder="Värde (sparas krypterat)"
                    type="password"
                    autoComplete="off"
                    value={h.value}
                    onChange={(e) => setHeaders(headers.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
                  />
                  <IconButton label={`Ta bort header ${i + 1}`} onClick={() => setHeaders(headers.filter((_, j) => j !== i))}>
                    <Trash2 className="size-4" aria-hidden />
                  </IconButton>
                </div>
              ))}
              <div>
                <Button size="sm" onClick={() => setHeaders([...headers, { name: "", value: "" }])}>
                  <Plus className="size-3.5" aria-hidden />
                  Lägg till header
                </Button>
              </div>
            </>
          )}
        </fieldset>
      )}

      <fieldset className="flex flex-col gap-3">
        <legend className="mb-1.5 text-[13px] font-medium">Inloggning</legend>
        <Select
          aria-label="Inloggning"
          value={mode}
          onChange={(e) => setMode(e.target.value as ConnectorAuthMode)}
          data-testid="auth-mode"
          className="max-w-sm"
        >
          {AUTH_MODES.filter((m) => !isCommand || m === "none" || m === "user_secret").map((m) => (
            <option key={m} value={m}>
              {AUTH_MODE_LABELS[m]}
            </option>
          ))}
        </Select>
        {(mode === "shared_secret" || mode === "user_secret") && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Header för nyckeln" htmlFor={`c-hname-${idp}`} hint="Standard: Authorization">
              <TextInput id={`c-hname-${idp}`} value={headerName} placeholder="Authorization" onChange={(e) => setHeaderName(e.target.value)} />
            </Field>
            <Field label="Prefix" htmlFor={`c-prefix-${idp}`} hint="Standard: Bearer. Lämna tomt för standard.">
              <TextInput id={`c-prefix-${idp}`} value={prefix} placeholder="Bearer" onChange={(e) => setPrefix(e.target.value)} />
            </Field>
          </div>
        )}
        {mode === "shared_secret" && (
          <SecretInput
            id={`c-secret-${idp}`}
            label="Delad nyckel"
            hasValue={editing && connector.auth.mode === "shared_secret" && connector.auth.hasSharedSecret}
            value={secret}
            onChange={setSecret}
            hint="Används för alla. Sparas krypterad och visas aldrig igen."
          />
        )}
        {mode === "user_secret" && (
          <Field label="Vad personerna ombeds ange" htmlFor={`c-slabel-${idp}`} hint="t.ex. API-nyckel eller Personlig token">
            <TextInput id={`c-slabel-${idp}`} value={secretLabel} placeholder="API-nyckel" onChange={(e) => setSecretLabel(e.target.value)} />
          </Field>
        )}
        {mode === "oauth" && (
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <span className="text-[13px] font-medium">Omdirigeringsadress</span>
              <CopyField value={oauthRedirectUrl()} label="omdirigeringsadressen" />
              <p className="text-xs text-text-3">
                Om tjänsten inte registrerar klienter själv (dynamisk registrering): skapa en OAuth-app hos tjänsten med
                exakt den här adressen, och fyll i klient-id och hemlighet nedan.
              </p>
            </div>
            <Field label="Behörigheter (scope, valfritt)" htmlFor={`c-scope-${idp}`}>
              <TextInput id={`c-scope-${idp}`} value={scope} onChange={(e) => setScope(e.target.value)} spellCheck={false} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Klient-id (valfritt)" htmlFor={`c-cid-${idp}`} hint="Tomt: hubben registrerar sig själv hos tjänsten.">
                <TextInput id={`c-cid-${idp}`} value={clientId} onChange={(e) => setClientId(e.target.value)} spellCheck={false} />
              </Field>
              <SecretInput
                id={`c-csecret-${idp}`}
                label="Klienthemlighet (valfritt)"
                hasValue={!clearClientSecret && editing && (connector.auth.oauth?.hasClientSecret ?? false)}
                value={clientSecret}
                onChange={setClientSecret}
              />
            </div>
            {editing && connector.auth.oauth?.hasClientSecret && (
              <label className="flex items-center gap-2 text-[13px]">
                <input type="checkbox" checked={clearClientSecret} onChange={(e) => setClearClientSecret(e.target.checked)} />
                Ta bort den inlagda klienthemligheten
              </label>
            )}
          </div>
        )}
      </fieldset>

      <label className="flex items-center gap-3 text-[13.5px]">
        <Switch label="Påslagen" checked={enabled} onCheckedChange={setEnabled} />
        Påslagen – synlig under Koppla appar och användbar för bots
      </label>

      {resetsConnections && (
        <p className="rounded-lg border border-attention-line/60 bg-attention-soft px-3 py-2 text-[13px] text-text" role="status">
          När adressen eller inloggningssättet ändras kopplas alla personers konton bort. De får koppla igen.
        </p>
      )}
      <ErrorText error={error} />
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={busy || name.trim().length < 2 || (!isCommand && !url.trim())}>
          {busy && <Spinner className="size-3.5" />}
          {editing ? "Spara" : "Lägg till koppling"}
        </Button>
        <Button onClick={() => onDone(null)}>Avbryt</Button>
      </div>
    </form>
  );
}
