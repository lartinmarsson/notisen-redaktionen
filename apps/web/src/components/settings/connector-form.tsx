"use client";

import type {
  AdminConnector,
  ConnectorAuthMode,
  ConnectorKind,
  ConnectorTransport,
  CreateConnectorRequest,
  CreateConnectorSync,
  UpdateConnectorRequest,
} from "@redaktionen/shared";
import { useQuery } from "@tanstack/react-query";
import { KeyRound, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import type { ConnectorPreset } from "@/lib/connector-presets";
import { AUTH_MODE_LABELS, TRANSPORT_LABELS } from "@/lib/labels";
import { useConnectorHubInfo } from "@/lib/queries";
import { hostOf, presetForAddress } from "@/lib/preset-match";
import { brandIconFor, ConnectorIcon } from "../connectors/connector-icon";
import { AVATAR_COLORS } from "../ui/avatar";
import { Badge } from "../ui/badge";
import { Button, IconButton } from "../ui/button";
import { ErrorText, Field, Select, TextArea, TextInput } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { Segmented } from "../ui/segmented";
import { Switch } from "../ui/switch";
import { ConnectorUsage } from "./connector-usage";

type Row = { name: string; value: string };

const AUTH_MODES: ConnectorAuthMode[] = ["none", "shared_secret", "user_secret", "oauth"];
const TRANSPORTS: ConnectorTransport[] = ["auto", "streamable_http", "sse"];

/** The redirect URL the hub actually uses for OAuth (from GET /settings, admins only). */
export function RedirectUri() {
  const info = useConnectorHubInfo();
  if (info.isPending) return <Spinner className="size-3.5 text-text-3" label="Laddar" />;
  if (!info.data?.oauthRedirectUri) return <p className="text-[13.5px] text-danger">Hubben uppgav ingen omdirigeringsadress.</p>;
  return <CopyField value={info.data.oauthRedirectUri} label="omdirigeringsadressen" />;
}

export function CopyField({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <code
        className="min-w-0 flex-1 truncate rounded-md border border-line bg-surface-2 px-2.5 py-1.5 text-[13px]"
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
  required,
}: {
  id: string;
  label: string;
  hasValue: boolean;
  value: string;
  onChange: (v: string) => void;
  hint?: string;
  required?: boolean;
}) {
  return (
    <Field
      label={label}
      htmlFor={id}
      hint={hasValue ? "En hemlighet är inlagd. Lämna tomt för att behålla den." : hint}
    >
      <div className="flex items-center gap-2">
        <TextInput
          id={id}
          type="password"
          autoComplete="off"
          aria-required={required}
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

/** Rows of name = value pairs whose values are write-only (headers, environment variables). */
function SecretRows({
  rows,
  onChange,
  kind,
}: {
  rows: Row[];
  onChange: (rows: Row[]) => void;
  kind: "Header" | "Variabel";
}) {
  return (
    <>
      {rows.map((h, i) => (
        <div key={i} className="flex items-center gap-2">
          <TextInput
            aria-label={`${kind} ${i + 1}, namn`}
            placeholder="Namn"
            className="w-40"
            value={h.name}
            spellCheck={false}
            onChange={(e) => onChange(rows.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
          />
          <TextInput
            aria-label={`${kind} ${i + 1}, värde`}
            placeholder="Värde (sparas krypterat)"
            type="password"
            autoComplete="off"
            value={h.value}
            onChange={(e) => onChange(rows.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
          />
          <IconButton label={`Ta bort ${kind.toLowerCase()} ${i + 1}`} onClick={() => onChange(rows.filter((_, j) => j !== i))}>
            <Trash2 className="size-4" aria-hidden />
          </IconButton>
        </div>
      ))}
      <div>
        <Button size="sm" onClick={() => onChange([...rows, { name: "", value: "" }])}>
          <Plus className="size-3.5" aria-hidden />
          {kind === "Header" ? "Lägg till header" : "Lägg till variabel"}
        </Button>
      </div>
    </>
  );
}

const KIND_OPTIONS: { value: ConnectorKind; label: string }[] = [
  { value: "remote", label: "Server på nätet (URL)" },
  { value: "command", label: "Kommando på hubben (stdio)" },
];

/** Add or edit a connector: a remote MCP server, or (when the hub allows it) a local command. */
type PrefixChoice = "default" | "none" | "custom";

/** The prefix the hub reports is the one actually sent: map it back to a choice in the form. */
function prefixChoiceOf(prefix: string | null, headerName: string | null): { choice: PrefixChoice; text: string } {
  if (prefix === null) return { choice: "default", text: "" };
  const header = (headerName ?? "Authorization").toLowerCase();
  const fallback = header === "authorization" ? "Bearer" : "";
  if (prefix === fallback) return { choice: "default", text: "" };
  if (prefix === "") return { choice: "none", text: "" };
  return { choice: "custom", text: prefix };
}

export function ConnectorForm({
  connector,
  preset,
  onDone,
}: {
  connector?: AdminConnector;
  /** A new connector filled in from the ready-made list (ignored when editing). */
  preset?: ConnectorPreset;
  onDone: (saved: AdminConnector | null, sync?: CreateConnectorSync | null) => void;
}) {
  const editing = connector !== undefined;
  const [matched, setMatched] = useState<ConnectorPreset>();
  const p = editing ? undefined : preset ?? matched;
  const hubInfo = useConnectorHubInfo();
  const commandsEnabled = hubInfo.data?.commandsEnabled ?? false;
  const [kind, setKind] = useState<ConnectorKind>(connector?.kind ?? "remote");
  const [command, setCommand] = useState(connector?.command?.command ?? "");
  const [args, setArgs] = useState((connector?.command?.args ?? []).join("\n"));
  const [replaceEnv, setReplaceEnv] = useState(!editing || (connector.command?.envNames.length ?? 0) === 0);
  const [env, setEnv] = useState<Row[]>([]);
  const [userSecretEnv, setUserSecretEnv] = useState(connector?.command?.userSecretEnv ?? "");
  const idp = connector?.id ?? "new";
  const [name, setName] = useState(connector?.name ?? p?.name ?? "");
  const [slug, setSlug] = useState(connector?.slug ?? "");
  const [description, setDescription] = useState(connector?.description ?? p?.description ?? "");
  const [initial, setInitial] = useState(connector?.icon.initial ?? p?.initial ?? "");
  const [color, setColor] = useState<string>(connector?.icon.color ?? p?.color ?? AVATAR_COLORS[0]);
  const [url, setUrl] = useState(connector?.url ?? p?.url ?? "");
  const [hint, setHint] = useState<{ address: string; text: string }>();
  const [checking, setChecking] = useState(false);
  const [transport, setTransport] = useState<ConnectorTransport>(connector?.transport ?? p?.transport ?? "auto");
  const [replaceHeaders, setReplaceHeaders] = useState(!editing || connector.headerNames.length === 0);
  const [headers, setHeaders] = useState<Row[]>([]);
  const [advancedOpen, setAdvancedOpen] = useState<boolean>();
  const [mode, setMode] = useState<ConnectorAuthMode>(connector?.auth.mode ?? p?.mode ?? "none");
  const [headerName, setHeaderName] = useState(connector?.auth.headerName ?? "");
  const initialPrefix = prefixChoiceOf(connector?.auth.prefix ?? null, connector?.auth.headerName ?? null);
  const [prefixChoice, setPrefixChoice] = useState<PrefixChoice>(initialPrefix.choice);
  const [prefix, setPrefix] = useState(initialPrefix.text);
  const [secretLabel, setSecretLabel] = useState(connector?.auth.secretLabel ?? p?.secretLabel ?? "");
  const [secret, setSecret] = useState("");
  const [scope, setScope] = useState(connector?.auth.oauth?.scope ?? p?.scope ?? "");
  const [clientId, setClientId] = useState(connector?.auth.oauth?.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [googleChoice, setGoogleChoice] = useState<string>();
  const changeAddress = (value: string) => {
    setUrl(value);
    setHint(undefined);
    if (editing || preset) return;
    const known = presetForAddress(value);
    if (matched && known?.key !== matched.key) {
      if (matched.transport && transport === matched.transport) setTransport("auto");
      if (scope === matched.scope) setScope("");
      if (name === matched.name) setName("");
      if (mode === matched.mode) setMode("none");
      if (secretLabel === matched.secretLabel) setSecretLabel("");
      setMatched(undefined);
    }
    if (known && !secret && !clientSecret && !clientId && !headers.length && (mode === "none" || matched)) {
      setMatched(known);
      if (known.transport && (transport === "auto" || transport === matched?.transport)) setTransport(known.transport);
      if (!name || name === matched?.name) setName(known.name);
      setMode(known.mode);
      setScope(known.scope ?? "");
      setSecretLabel(known.secretLabel ?? "");
    }
  };
  const checkSignIn = async () => {
    const address = url.trim();
    setChecking(true);
    try {
      const { hint: choice } = await api.admin.authHint(address);
      if (choice === "oauth") setMode("oauth");
      if (choice === "key") setMode("user_secret");
      setHint({ address, text: choice === "oauth" ? "Servern anger OAuth. Kontrollera behörigheterna innan du sparar."
        : choice === "key" ? "Servern anger API-nyckel. Kontrollera header och prefix i tjänstens dokumentation."
        : "Inloggningen kunde inte avgöras. Välj metod nedan enligt tjänstens dokumentation." });
    } catch { setHint({ address, text: "Kontrollen misslyckades. Du kan välja inloggning själv." }); }
    finally { setChecking(false); }
  };
  const [clearClientSecret, setClearClientSecret] = useState(false);
  const [enabled, setEnabled] = useState(connector?.enabled ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const icon = { initial: (initial.trim() || name.trim().slice(0, 1) || "?").toUpperCase(), color };
  // A ready-made app's server shows the app's logo instead of the letters, everywhere.
  const logoHost = kind === "remote" ? hostOf(url) : null;
  // Only personal connections (own key, OAuth) are dropped; none/shared_secret have none to drop.
  const resetsConnections =
    editing &&
    (connector.auth.mode === "user_secret" || connector.auth.mode === "oauth") &&
    (url.trim() !== (connector.url ?? "") || mode !== connector.auth.mode);
  /** The prefix to send: null = the hub's default, "" = no prefix, text = that prefix. */
  const prefixValue = (): string | null =>
    prefixChoice === "default" ? null : prefixChoice === "none" ? "" : prefix.trim() || null;
  const prefixToSend = (): { prefix?: string | null } => {
    const value = prefixValue();
    if (!editing) return value === null ? {} : { prefix: value };
    const initialValue = initialPrefix.choice === "default" ? null : initialPrefix.choice === "none" ? "" : initialPrefix.text;
    const headerChanged = headerName.trim() !== "" && headerName.trim() !== connector.auth.headerName;
    // An omitted prefix keeps the stored one, unless the mode or header changes (then the default applies).
    if (value !== initialValue || ((mode !== connector.auth.mode || headerChanged) && value !== null)) return { prefix: value };
    return {};
  };
  const isCommand = kind === "command";
  // Base reuse on the actual request. A preset can remain selected after its URL has changed.
  const endpoint = isCommand ? undefined : presetForAddress(url);
  const google = mode === "oauth" && endpoint?.group === "Google" && endpoint.url === url.trim() ? endpoint : undefined;
  const canReuse = !editing && !!google && (!p || p.key === google.key) && scope.trim() === google.scope &&
    transport === (google.transport ?? "auto") && !headers.length;
  const workspace = useQuery({
    queryKey: ["admin", "google-client-sources"],
    queryFn: () => api.googleWorkspace(),
    enabled: canReuse,
    retry: false,
    refetchOnWindowFocus: false,
    gcTime: 0,
  });
  const loadingSources = canReuse && workspace.isPending;
  const sources = canReuse ? workspace.data?.sources ?? [] : [];
  const googleSource = googleChoice === undefined && !clientId && !clientSecret
    ? sources[0]
    : sources.find((source) => source.id === googleChoice);
  const hasSavedClientSecret = !clearClientSecret && !!connector?.auth.oauth?.hasClientSecret;
  const argList = () => args.split("\n").map((a) => a.trim()).filter(Boolean);
  const envRecord = (): Record<string, string> | undefined => {
    if (!replaceEnv) return undefined;
    const rows = env.filter((r) => r.name.trim());
    if (editing && rows.length === 0 && (connector.command?.envNames.length ?? 0) === 0) return undefined;
    return Object.fromEntries(rows.map((r) => [r.name.trim(), r.value]));
  };

  const headerRecord = (): Record<string, string> | undefined => {
    if (!replaceHeaders) return undefined;
    const rows = headers.filter((h) => h.name.trim());
    if (editing && rows.length === 0 && connector.headerNames.length === 0) return undefined;
    return Object.fromEntries(rows.map((h) => [h.name.trim(), h.value]));
  };

  const authBody = () => {
    const header =
      mode === "shared_secret" || mode === "user_secret"
        ? // An empty header means the hub's default (Authorization), so it is left out rather than cleared.
          { ...(headerName.trim() ? { headerName: headerName.trim() } : {}), ...prefixToSend() }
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
              ...(googleSource
                ? { googleClientSourceId: googleSource.id }
                : {
                    clientId: clientId.trim() || null,
                    ...(clearClientSecret && !google ? { clientSecret: null } : clientSecret ? { clientSecret } : {}),
                  }),
            },
          }
        : {}),
    };
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (checking || busy || loadingSources) return;
    setError(null);
    if (!editing && mode === "shared_secret" && !secret) return setError("Ange den delade nyckeln.");
    if (isCommand && !command.trim()) return setError("Ange kommandot som startar servern.");
    if (google && !googleSource) {
      if (!clientId.trim()) return setError(`För att ansluta ${google.name} behöver du ange klient-id från Google Cloud.`);
      if (!hasSavedClientSecret && !clientSecret.trim()) return setError("Du behöver ange klienthemligheten från Google Cloud.");
    }
    setBusy(true);
    try {
      const h = headerRecord();
      if (editing) {
        // Only what changed: the hub closes sessions when url, transport or auth are sent.
        const a = connector.auth;
        const authChanged =
          mode !== a.mode ||
          (headerName.trim() !== "" && headerName.trim() !== a.headerName) ||
          ((mode === "shared_secret" || mode === "user_secret") && "prefix" in prefixToSend()) ||
          (secretLabel.trim() || null) !== a.secretLabel ||
          secret !== "" ||
          (scope.trim() || null) !== (a.oauth?.scope ?? null) ||
          (clientId.trim() || null) !== (a.oauth?.clientId ?? null) ||
          clientSecret !== "" ||
          clearClientSecret;
        const c = connector.command;
        const e = envRecord();
        const commandChanged =
          isCommand &&
          commandsEnabled &&
          c !== null &&
          (command.trim() !== c.command ||
            argList().join("\n") !== c.args.join("\n") ||
            e !== undefined ||
            (userSecretEnv.trim() || null) !== c.userSecretEnv);
        const body: UpdateConnectorRequest = {
          ...(commandChanged
            ? {
                command: {
                  command: command.trim(),
                  args: argList(),
                  ...(e ? { env: e } : {}),
                  userSecretEnv: mode === "user_secret" ? userSecretEnv.trim() || null : null,
                },
              }
            : {}),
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
        onDone(res.connector, null);
      } else {
        const body: CreateConnectorRequest = {
          name: name.trim(),
          ...(slug.trim() ? { slug: slug.trim() } : {}),
          description: description.trim() || null,
          icon,
          kind,
          enabled,
          ...(isCommand
            ? {
                command: {
                  command: command.trim(),
                  args: argList(),
                  env: envRecord() ?? {},
                  userSecretEnv: mode === "user_secret" ? userSecretEnv.trim() || null : null,
                },
              }
            : { url: url.trim(), transport, ...(h && Object.keys(h).length ? { headers: h } : {}) }),
          auth: authBody(),
        };
        const res = await api.admin.createConnector(body);
        onDone(res.connector, res.sync);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  // Only simplify an exact, known endpoint. A logo or a preset whose URL was changed isn't enough.
  const keyPreset = mode === "user_secret" && endpoint?.mode === "user_secret";
  const customHeaders = !!(headers.length || connector?.headerNames.length ||
    (headerName.trim() && headerName.trim().toLowerCase() !== "authorization") || prefixChoice !== "default");
  const fixedHeaders = !isCommand && (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1.5 text-[13.5px] font-medium">Fasta headers</legend>
      {editing && connector.headerNames.length > 0 && !replaceHeaders ? (
        <div className="flex flex-wrap items-center gap-1.5 text-[13.5px]">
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
          <SecretRows rows={headers} onChange={setHeaders} kind="Header" />
        </>
      )}
    </fieldset>
  );
  const keyHeaders = (mode === "shared_secret" || mode === "user_secret") && !isCommand && (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Header för nyckeln" htmlFor={`c-hname-${idp}`} hint="Standard: Authorization">
        <TextInput id={`c-hname-${idp}`} value={headerName} placeholder="Authorization" onChange={(e) => setHeaderName(e.target.value)} />
      </Field>
      <Field label="Prefix" htmlFor={`c-prefix-${idp}`} hint="Text som skickas före nyckeln.">
        <Select
          id={`c-prefix-${idp}`}
          value={prefixChoice}
          onChange={(e) => setPrefixChoice(e.target.value as PrefixChoice)}
          data-testid="prefix-choice"
        >
          <option value="default">Standard (Bearer för Authorization, annars inget)</option>
          <option value="none">Inget prefix – nyckeln skickas som den är</option>
          <option value="custom">Eget prefix</option>
        </Select>
      </Field>
      {prefixChoice === "custom" && (
        <Field label="Eget prefix" htmlFor={`c-prefixtext-${idp}`} hint="Till exempel Token eller Bearer.">
          <TextInput id={`c-prefixtext-${idp}`} value={prefix} placeholder="Token" onChange={(e) => setPrefix(e.target.value)} />
        </Field>
      )}
    </div>
  );
  const keyLabel = mode === "user_secret" && (
    <Field
      label="Vad personerna ombeds ange"
      htmlFor={`c-slabel-${idp}`}
      hint="Fältets rubrik visas för alla. Skriv aldrig själva nyckeln här."
    >
      <TextInput id={`c-slabel-${idp}`} value={secretLabel} placeholder="API-nyckel" onChange={(e) => setSecretLabel(e.target.value)} />
    </Field>
  );

  return (
    <form
      onSubmit={submit}
      className="flex flex-col gap-4 rounded-lg border border-line bg-surface-2 p-4"
      data-testid="connector-form"
      aria-label={editing ? `Ändra ${connector.name}` : "Ny koppling"}
      data-preset={p?.key}
    >
      {google && !editing ? (
        <p className="rounded-lg border border-line bg-surface px-3 py-2 text-[13.5px] text-text-2" data-testid="preset-hint">
          Enklast ansluter du {google.name} via{" "}
          <a href={`/kopplingar?workspace=google&service=${google.key}`} className="font-medium text-accent-text hover:underline">
            Appar → Google Workspace
          </a>.{" "}
          {googleSource
            ? `Här används Google-inställningarna från ${googleSource.name}. Varje person loggar in med sitt eget konto.`
            : !loadingSources && (p?.key === google.key ? p.hint : google.hint)}
        </p>
      ) : p && p.group !== "Google" && (
        <p className="rounded-lg border border-line bg-surface px-3 py-2 text-[13.5px] text-text-2" data-testid="preset-hint">
          Ifyllt för {p.name}. {p.hint}
        </p>
      )}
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
      <Field label="Beskrivning" htmlFor={`c-desc-${idp}`} hint="Visas för alla under Appar.">
        <TextArea id={`c-desc-${idp}`} rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <div className="flex flex-col gap-1.5">
        <span className="text-[13.5px] font-medium">Ikon</span>
        {logoHost && brandIconFor(logoHost) && (
          <span className="text-xs text-text-3">Appens egen logga visas. Bokstäverna och färgen används inte.</span>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <ConnectorIcon icon={icon} host={logoHost} size={34} />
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

      {!editing &&
        (commandsEnabled ? (
          <div className="flex flex-col gap-1.5">
            <span className="text-[13.5px] font-medium">Typ</span>
            <Segmented
              label="Typ av koppling"
              value={kind}
              options={KIND_OPTIONS}
              onChange={(v) => {
                if (checking) return;
                setKind(v);
                if (v === "command" && mode !== "none" && mode !== "user_secret") setMode("none");
              }}
              testId="connector-kind"
              className="self-start"
            />
          </div>
        ) : (
          <p className="text-xs text-text-3" data-testid="commands-disabled">
            Kommandokopplingar (program som hubben startar på sin egen dator) är avstängda i hubbens inställningar
            (CONNECTOR_COMMANDS_ENABLED).
          </p>
        ))}

      {isCommand ? (
        commandsEnabled ? (
          <div className="flex flex-col gap-3" data-testid="command-fields">
            <p className="rounded-lg border border-attention-line/60 bg-attention-soft px-3 py-2 text-[13.5px]">
              Kommandot körs på hubbens dator med hubbens rättigheter, en process per person. Lägg bara in program du litar på.
            </p>
            <Field label="Kommando" htmlFor={`c-cmd-${idp}`} hint="t.ex. npx eller node">
              <TextInput id={`c-cmd-${idp}`} value={command} onChange={(e) => setCommand(e.target.value)} spellCheck={false} />
            </Field>
            <Field label="Argument (ett per rad)" htmlFor={`c-args-${idp}`}>
              <TextArea
                id={`c-args-${idp}`}
                rows={3}
                className="font-mono text-[13px]"
                value={args}
                onChange={(e) => setArgs(e.target.value)}
                spellCheck={false}
              />
            </Field>
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1.5 text-[13.5px] font-medium">Miljövariabler</legend>
              {editing && (connector.command?.envNames.length ?? 0) > 0 && !replaceEnv ? (
                <div className="flex flex-wrap items-center gap-1.5 text-[13.5px]">
                  {connector.command?.envNames.map((n) => <Badge key={n}>{n}: värde inlagt</Badge>)}
                  <Button size="sm" variant="ghost" onClick={() => setReplaceEnv(true)}>
                    Ersätt variabler
                  </Button>
                </div>
              ) : (
                <>
                  {editing && (connector.command?.envNames.length ?? 0) > 0 && (
                    <p className="text-xs text-text-3">Värdena visas aldrig. De variabler du anger här ersätter alla nuvarande.</p>
                  )}
                  <SecretRows rows={env} onChange={setEnv} kind="Variabel" />
                </>
              )}
            </fieldset>
          </div>
        ) : (
          <p className="rounded-lg border border-line bg-surface px-3 py-2 text-[13.5px] text-text-2">
            Kommandokoppling: <code>{connector?.command?.command}</code> {connector?.command?.args.join(" ")}. Kommandon är
            avstängda i hubbens inställningar och kan inte ändras här.
          </p>
        )
      ) : (
        <div className="grid gap-3 sm:grid-cols-[1fr_200px]">
          <Field label="Serverns adress (MCP)" htmlFor={`c-url-${idp}`} hint="t.ex. https://mcp.exempel.se/mcp">
            <TextInput id={`c-url-${idp}`} value={url} onChange={(e) => changeAddress(e.target.value)} disabled={checking} inputMode="url" spellCheck={false} />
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

      {!keyPreset && fixedHeaders}

      <fieldset className="flex flex-col gap-3">
        <legend className="mb-1.5 text-[13.5px] font-medium">Inloggning</legend>
        {!editing && !isCommand && !p && /^https:\/\/[^?#@]+$/i.test(url.trim()) && !secret && !clientSecret && !clientId && (
          <div className="flex flex-col items-start gap-1">
            <Button type="button" size="sm" disabled={checking || busy} onClick={() => void checkSignIn()}>
              {checking ? "Kontrollerar …" : "Identifiera inloggning"}
            </Button>
            <p className="text-[13px] text-text-3" role="status">{hint?.address === url.trim() ? hint.text :
              "Gör ett anonymt MCP-anrop till adressen. Inga nycklar eller egna headers skickas."}</p>
          </div>
        )}
        <Select
          aria-label="Inloggning"
          disabled={checking}
          value={mode}
          onChange={(e) => { setHint(undefined); setMode(e.target.value as ConnectorAuthMode); }}
          data-testid="auth-mode"
          className="max-w-sm"
        >
          {AUTH_MODES.filter((m) => !isCommand || m === "none" || m === "user_secret").map((m) => (
            <option key={m} value={m}>
              {AUTH_MODE_LABELS[m]}
            </option>
          ))}
        </Select>
        {keyPreset ? (
          <>
            {!editing && enabled && (
              <div className="flex items-start gap-2 rounded-lg bg-surface px-3 py-2 text-[13.5px]" data-testid="personal-key-next">
                <KeyRound className="mt-0.5 size-4 shrink-0 text-text-2" aria-hidden />
                <p>
                  Välj <strong>Lägg till koppling</strong> och sedan <strong>Ange API-nyckel</strong>.
                  {" "}Klistra in din personliga nyckel först i det steget.
                </p>
              </div>
            )}
            <details
              className="text-[13.5px]"
              open={advancedOpen ?? customHeaders}
              onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}
            >
              <summary className="cursor-pointer font-medium text-text-2 hover:text-text">Avancerat</summary>
              <div className="mt-3 flex flex-col gap-3">
                {keyLabel}
                {keyHeaders}
                {fixedHeaders}
              </div>
            </details>
          </>
        ) : keyHeaders}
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
        {mode === "user_secret" && isCommand && (
          <Field label="Miljövariabel för personens nyckel" htmlFor={`c-senv-${idp}`} hint="t.ex. API_KEY">
            <TextInput id={`c-senv-${idp}`} value={userSecretEnv} onChange={(e) => setUserSecretEnv(e.target.value)} spellCheck={false} />
          </Field>
        )}
        {!keyPreset && keyLabel}
        {mode === "oauth" && (
          <div className="flex flex-col gap-3">
            {loadingSources && <p role="status" className="text-[13.5px] text-text-2">Hämtar Google-inställningar …</p>}
            {canReuse && workspace.isError && (
              <p role="status" className="text-[13.5px] text-text-2">
                Kunde inte hämta sparade Google-inställningar. Du kan ange dem själv eller försöka igen.
                {" "}<Button size="sm" onClick={() => void workspace.refetch()}>Försök igen</Button>
              </p>
            )}
            {sources.length > 0 && (
              <Field
                label="Google-inställningar"
                htmlFor={`c-google-source-${idp}`}
                hint={googleSource ? "Stringer använder den sparade OAuth-klienten. Inga personliga konton delas." : undefined}
              >
                <Select
                  id={`c-google-source-${idp}`}
                  data-testid="google-client-source"
                  value={googleSource?.id ?? ""}
                  onChange={(e) => {
                    setGoogleChoice(e.target.value);
                    setError(null);
                    if (e.target.value) {
                      setClientId("");
                      setClientSecret("");
                    }
                  }}
                >
                  {sources.map((source) => (
                    <option key={source.id} value={source.id}>Använd Google-inställningarna från {source.name}</option>
                  ))}
                  <option value="">Ange en egen OAuth-klient</option>
                </Select>
              </Field>
            )}
            <Field
              label={google ? "Behörigheter (scope)" : "Behörigheter (scope, valfritt)"}
              htmlFor={`c-scope-${idp}`}
              hint={google && !editing && !canReuse
                ? "Sparade Google-inställningar kan bara användas med standardadressen, automatiskt transportval, ordinarie behörigheter och utan egna headers."
                : undefined}
            >
              <TextInput id={`c-scope-${idp}`} value={scope} onChange={(e) => setScope(e.target.value)} spellCheck={false} />
            </Field>
            {!googleSource && !loadingSources && (
              <>
                <div className="flex flex-col gap-1.5">
                  <span className="text-[13.5px] font-medium">Omdirigeringsadress</span>
                  <RedirectUri />
                  <p className="text-xs text-text-3">
                    {google
                      ? "Ange exakt den här omdirigeringsadressen för webbapplikationen i Google Cloud."
                      : "Om tjänsten saknar dynamisk registrering skapar du en OAuth-app där med den här adressen och fyller i klientuppgifterna nedan."}
                  </p>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field
                    label={google ? "Klient-id" : "Klient-id (valfritt)"}
                    htmlFor={`c-cid-${idp}`}
                    hint={google ? "Hämta klient-id från Google Cloud." : "Lämna tomt för dynamisk registrering."}
                  >
                    <TextInput
                      id={`c-cid-${idp}`}
                      aria-required={!!google}
                      value={clientId}
                      onChange={(e) => setClientId(e.target.value)}
                      spellCheck={false}
                    />
                  </Field>
                  <SecretInput
                    id={`c-csecret-${idp}`}
                    label={google ? "Klienthemlighet" : "Klienthemlighet (valfritt)"}
                    hasValue={hasSavedClientSecret}
                    required={!!google && !hasSavedClientSecret}
                    value={clientSecret}
                    onChange={setClientSecret}
                    hint={google ? "Ange hemligheten för samma klient i Google Cloud." : undefined}
                  />
                </div>
              </>
            )}
            {!google && editing && connector.auth.oauth?.hasClientSecret && (
              <label className="flex items-center gap-2 text-[13.5px]">
                <input type="checkbox" checked={clearClientSecret} onChange={(e) => setClearClientSecret(e.target.checked)} />
                Ta bort den inlagda klienthemligheten
              </label>
            )}
          </div>
        )}
      </fieldset>

      <label className="flex items-center gap-3 text-[14px]">
        <Switch label="Påslagen" checked={enabled} onCheckedChange={setEnabled} />
        Påslagen – synlig under Appar och användbar för bots
      </label>

      {resetsConnections && (
        <div
          className="flex flex-col gap-1 rounded-lg border border-attention-line/60 bg-attention-soft px-3 py-2 text-[13.5px] text-text"
          role="status"
          data-testid="reset-warning"
        >
          <p>När adressen eller inloggningssättet ändras kopplas alla personers konton bort. De får koppla igen.</p>
          <p>
            <ConnectorUsage connectorId={connector.id} verb="change" />
          </p>
        </div>
      )}
      <ErrorText error={error} />
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={busy || checking || loadingSources || name.trim().length < 2 || (isCommand ? !command.trim() : !url.trim())}>
          {busy && <Spinner className="size-3.5" />}
          {editing ? "Spara" : "Lägg till koppling"}
        </Button>
        <Button onClick={() => onDone(null)}>Avbryt</Button>
      </div>
    </form>
  );
}
