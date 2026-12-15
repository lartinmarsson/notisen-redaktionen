"use client";

import type { Bot, BotToolsResponse, Connector } from "@redaktionen/shared";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CircleAlert, KeyRound, Plug, Plus, RefreshCw, Unplug } from "lucide-react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { createContext, Suspense, useContext, useEffect, useId, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { type App, appAccount, appStatus, canChooseSignIn, freeSlot, groupApps, isShared } from "@/lib/apps";
import { formatWhen } from "@/lib/format";
import { APP_ACCESS_CHOICES, APP_ACCESS_LABELS, type AppAccessChoice, appAccessChoice, appAccessRequest } from "@/lib/labels";
import { qk, refresh, upsertConnector, useBots, useConnectors, useMe } from "@/lib/queries";
import { MenuButton } from "../shell/mobile-top-bar";
import { BotAvatar } from "../ui/avatar";
import { Button } from "../ui/button";
import { ErrorText, Select, TextInput } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { AppAcceptLabels } from "../settings/accept-labels";
import { ConnectionStatusBadge } from "./connection-status";
import { ConnectorIcon } from "./connector-icon";
import { openGoogleAccountInBrowser, useConnectActions } from "./use-connect";

/** The key a person enters for an app with a key of their own. Write-only: never shown again. */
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
  const isRelay = connector.host === "relay.notisen.se";
  return (
    <form
      className="flex flex-col gap-2 rounded-lg border border-line bg-surface-2 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (secret.trim()) onSubmit(secret.trim());
      }}
    >
      <label htmlFor={id} className="text-[13.5px] font-medium">
        {label}
      </label>
      {isRelay && (
        <p className="text-[13px] text-text-2">
          I Relay → Inställningar → API-nycklar skapar du en nyckel för boten. Klistra in den här utan Bearer.
          Välj sedan vilken bot som får använda kontot.
        </p>
      )}
      <TextInput
        id={id}
        type="password"
        placeholder={isRelay ? "nr_live_…" : "Klistra in din nyckel"}
        autoComplete="off"
        spellCheck={false}
        autoFocus
        className="h-10 sm:h-9"
        value={secret}
        onChange={(e) => setSecret(e.target.value)}
      />
      <p className="text-xs text-text-3">
        {connector.host === "hub.notisen.se" && "Klistra bara in själva nyckeln, utan Bearer. "}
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

/**
 * Your bots with what each may use from this account slot: Av, Läs or Läs och skriv. A bot's
 * current access comes from its tool list (the same data its Verktyg tab shows).
 */
function BotAccessList({ connector }: { connector: Connector }) {
  const qc = useQueryClient();
  const bots = useBots();
  const active = (bots.data ?? []).filter((b) => !b.archived);
  const results = useQueries({
    queries: active.map((b) => ({ queryKey: qk.tools(b.id), queryFn: () => api.tools(b.id) })),
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const baseId = useId();

  const setAccess = async (bot: Bot, choice: AppAccessChoice) => {
    setBusy(bot.id);
    setError(null);
    try {
      const { access, writeRule } = appAccessRequest(choice);
      const res = await api.setBotConnectorAccess(bot.id, connector.id, access, writeRule);
      qc.setQueryData<BotToolsResponse>(qk.tools(bot.id), (old) =>
        old ? { ...old, connectors: old.connectors.map((c) => (c.connector.id === connector.id ? res.connector : c)) } : old,
      );
      void refresh(qc, { queryKey: qk.tools(bot.id) });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  if (bots.isPending) return null;
  return (
    <div className="flex flex-col gap-1 border-t border-line pt-3" data-testid="connector-bots">
      <h3 className="text-[13px] font-semibold text-text-3">Dina bots</h3>
      {active.length === 0 ? (
        <p className="text-[13.5px] text-text-3">Du har inga bots än.</p>
      ) : (
        <ul className="divide-y divide-line">
          {active.map((b, i) => {
            const group = results[i]?.data?.connectors.find((c) => c.connector.id === connector.id);
            const selectId = `${baseId}-${b.id}`;
            return (
              <li key={b.id} className="flex min-h-12 items-center gap-2.5 py-1">
                <BotAvatar avatar={b.avatar} size={24} />
                <Link href={`/bot/${b.id}`} className="min-w-0 flex-1 truncate text-[14px] hover:underline">
                  {b.name}
                </Link>
                <label htmlFor={selectId} className="sr-only">
                  Åtkomst för {b.name}
                </label>
                <Select
                  id={selectId}
                  className="h-10 w-auto shrink-0 pr-8 text-[13.5px] sm:h-9"
                  value={group ? appAccessChoice(group.access, group.writeRule) : "off"}
                  disabled={!group || busy === b.id}
                  onChange={(e) => void setAccess(b, e.target.value as AppAccessChoice)}
                  data-testid="bot-access"
                  data-bot-name={b.name}
                >
                  {APP_ACCESS_CHOICES.map((a) => (
                    <option key={a} value={a}>
                      {APP_ACCESS_LABELS[a]}
                    </option>
                  ))}
                </Select>
              </li>
            );
          })}
        </ul>
      )}
      <p className="text-xs text-text-3">
        Läsa går utan att fråga. Med »fråga först« frågar boten innan den ändrar något. Även utan att fråga frågar boten först
        när något raderas, betalas eller signeras, och för det en admin inte har godkänt. En bot som är inställd på Kör fritt
        kan skicka själv även med »fråga först«. Efter att boten läst innehåll utifrån i uppdraget behöver du godkänna varje utskick.
      </p>
      <ErrorText error={error} />
    </div>
  );
}

/** The account's own name, typed by the person (the service is never asked which account it is). Saved on Enter or when the field is left. */
function AccountLabel({ slot }: { slot: Connector }) {
  const qc = useQueryClient();
  const stored = slot.accountLabel ?? "";
  const [value, setValue] = useState(stored);
  const [error, setError] = useState<string | null>(null);
  // Changed in another tab: follow it.
  useEffect(() => setValue(stored), [stored]);

  const save = async () => {
    const next = value.trim();
    setValue(next);
    if (next === stored) return;
    setError(null);
    try {
      const res = await api.setAccountLabel(slot.id, next || null);
      upsertConnector(qc, res.connector);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <>
      <input
        aria-label="Kontots namn"
        placeholder="Ge kontot ett namn, t.ex. Jobbet"
        maxLength={80}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        data-testid="account-label"
        data-saved={value.trim() === stored}
        className="-mx-2 h-10 w-[calc(100%+1rem)] rounded-lg border border-transparent bg-transparent px-2 text-[15px] font-semibold text-text placeholder:font-normal placeholder:text-text-3 hover:border-line focus:border-accent focus:bg-surface focus:outline-none"
      />
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
    </>
  );
}

/** One of your accounts in the app: its name, status, Koppla om / Koppla från and what each bot may use. */
function AccountRow({ slot, showSlotName, openKey }: { slot: Connector; showSlotName: boolean; openKey?: boolean }) {
  const { connect, disconnect, busy, error } = useConnectActions(slot);
  const [askSecret, setAskSecret] = useState(!!openKey && slot.status === "needs_auth" && slot.authMode === "user_secret");
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const { status } = slot;
  const reconnect = () => {
    if (slot.authMode === "user_secret") setAskSecret(true);
    else void connect();
  };
  const facts = [showSlotName ? slot.name : null, slot.connectedAt ? `Ansluten ${formatWhen(slot.connectedAt)}` : null].filter(Boolean);

  return (
    <li
      className={`flex flex-col gap-3 rounded-xl border bg-surface p-3 sm:p-4 ${status === "needs_auth" ? "border-attention-line" : "border-line"}`}
      data-testid="account-row"
      data-connector-name={slot.name}
    >
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <div className="min-w-0 flex-1 basis-52">
          {status === "connected" ? (
            <AccountLabel slot={slot} />
          ) : (
            // The name can be changed again once the account is signed in.
            <p className="flex h-10 items-center truncate text-[15px] font-semibold">{slot.accountLabel ?? slot.name}</p>
          )}
          {facts.length > 0 && <p className="text-[13px] text-text-3">{facts.join(" · ")}</p>}
        </div>
        <div className="flex h-10 items-center">
          <ConnectionStatusBadge status={status} />
        </div>
      </div>
      {status === "needs_auth" && (
        <p className="flex items-start gap-1.5 text-[13.5px] text-attention" data-testid="connection-reason">
          <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          {slot.statusMessage ?? "Inloggningen behöver förnyas."}
        </p>
      )}

      {askSecret ? (
        <SecretForm
          connector={slot}
          busy={busy === "connect"}
          onCancel={() => setAskSecret(false)}
          onSubmit={(secret) => void connect(secret).then((ok) => ok && setAskSecret(false))}
        />
      ) : confirmDisconnect ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface-2 p-3">
          <span className="basis-full text-[13.5px] sm:basis-auto">
            Koppla från {slot.accountLabel ?? slot.name}? Dina bots slutar kunna använda kontot tills du ansluter det igen.
          </span>
          <Button
            variant="danger"
            className="h-10 sm:h-9"
            disabled={busy !== null}
            onClick={() => void disconnect().then(() => setConfirmDisconnect(false))}
            data-testid="confirm-disconnect"
          >
            Koppla från
          </Button>
          <Button className="h-10 sm:h-9" onClick={() => setConfirmDisconnect(false)}>
            Avbryt
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            variant={status === "needs_auth" ? "primary" : "secondary"}
            className="h-10 sm:h-9"
            onClick={reconnect}
            disabled={busy !== null}
            data-testid="reconnect"
          >
            {busy === "connect" ? <Spinner className="size-3.5" /> : <RefreshCw className="size-4" aria-hidden />}
            Koppla om
          </Button>
          <Button variant="ghost" className="h-10 sm:h-9" onClick={() => setConfirmDisconnect(true)} disabled={busy !== null} data-testid="disconnect">
            <Unplug className="size-4" aria-hidden />
            Koppla från
          </Button>
        </div>
      )}
      <ErrorText error={error} />
      <BotAccessList connector={slot} />
    </li>
  );
}

/**
 * The slot whose key is being tried right now. The hub briefly marks a refused key as "needs a new
 * sign-in" before it removes the row; without this the slot would jump to the account list and
 * back, and the form with its error would start over empty.
 */
const ConnectingContext = createContext<(id: string | null) => void>(() => undefined);

/**
 * Connects an account into a slot you have none in. Sign-in at the service starts at once; an
 * app with a key of your own asks for the key here (`openForm`: straight away).
 */
function ConnectSlot({
  slot,
  label,
  primary = false,
  testId,
  openForm = false,
  onConnected,
}: {
  slot: Connector;
  label: string;
  primary?: boolean;
  testId: string;
  openForm?: boolean;
  /** The key was accepted: the page stops asking for the form to be open. */
  onConnected?: () => void;
}) {
  const { connect, busy, error } = useConnectActions(slot);
  const setConnecting = useContext(ConnectingContext);
  const byKey = slot.authMode === "user_secret";
  const [askSecret, setAskSecret] = useState(openForm && byKey);
  // A slot that was just added may be listed before the page is told to open its form.
  useEffect(() => {
    if (openForm && byKey) setAskSecret(true);
  }, [openForm, byKey]);
  const start = () => {
    if (byKey) setAskSecret(true);
    else void connect();
  };

  return (
    <div className="flex flex-col gap-2">
      {askSecret ? (
        <SecretForm
          connector={slot}
          busy={busy === "connect"}
          onCancel={() => setAskSecret(false)}
          onSubmit={(secret) => {
            setConnecting(slot.id);
            void connect(secret)
              .then((ok) => ok && onConnected?.())
              .finally(() => setConnecting(null));
          }}
        />
      ) : (
        <Button
          variant={primary ? "primary" : "secondary"}
          className="h-10 self-start"
          onClick={start}
          disabled={busy !== null}
          data-testid={testId}
        >
          {busy === "connect" ? <Spinner className="size-3.5" /> : byKey ? <KeyRound className="size-4" aria-hidden /> : primary ? <Plug className="size-4" aria-hidden /> : <Plus className="size-4" aria-hidden />}
          {label}
        </Button>
      )}
      <ErrorText error={error} />
    </div>
  );
}

/**
 * Admin, when every slot of the app holds an account of yours: names one more slot (the hub
 * copies the app's configuration and tool reviews into it) and goes on to connect it.
 */
function NewSlotForm({ app, onCreated }: { app: App; onCreated: (connectorId: string) => void }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(`${app.first.name} ${app.slots.length + 1}`.slice(0, 40));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.admin.duplicateConnector(app.first.id, name.trim());
      // A key of your own: the new slot shows with its key form open.
      if (app.first.authMode !== "oauth") onCreated(res.connector.id);
      void qc.invalidateQueries({ queryKey: qk.admin.connectors });
      await qc.invalidateQueries({ queryKey: qk.connectors });
      if (app.first.authMode === "oauth") {
        if (openGoogleAccountInBrowser(app.first, res.connector.id)) {
          setBusy(false);
          setOpen(false);
          return;
        }
        const started = await api.connect(res.connector.id);
        if (started.authorizationUrl) {
          window.location.assign(started.authorizationUrl);
          return;
        }
      }
    } catch (err) {
      setError(errorMessage(err));
    }
    setBusy(false);
  };

  if (!open) {
    return (
      <Button className="h-10 self-start" onClick={() => setOpen(true)} data-testid="add-account">
        <Plus className="size-4" aria-hidden />
        Anslut ett annat konto
      </Button>
    );
  }
  return (
    <form
      className="flex flex-col gap-2 rounded-lg border border-line bg-surface-2 p-3"
      data-testid="new-account-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim().length >= 2) void create();
      }}
    >
      <label htmlFor={id} className="text-[13.5px] font-medium">
        Namn på det nya kontot
      </label>
      <TextInput
        id={id}
        autoFocus
        maxLength={40}
        className="h-10 sm:h-9"
        placeholder={`t.ex. ${app.first.name} privat`}
        value={name}
        onChange={(e) => setName(e.target.value)}
        data-testid="new-account-name"
      />
      <p className="text-xs text-text-3">
        Kontot får en egen plats i {app.first.name} med samma inställningar. Alla i teamet kan ansluta ett eget konto där.
      </p>
      <div className="flex gap-2">
        <Button type="submit" variant="primary" className="h-10 sm:h-9" disabled={busy || name.trim().length < 2}>
          {busy && <Spinner className="size-3" />}
          Lägg till och anslut
        </Button>
        <Button className="h-10 sm:h-9" onClick={() => setOpen(false)} disabled={busy}>
          Avbryt
        </Button>
      </div>
      <ErrorText error={error} />
    </form>
  );
}

type AccountOptions = { app: App; requestedId: string | null; onConnected: () => void };

/** A link to a specific slot must never submit a key to another one, even at the same URL. */
function SignInOptions({ app, requestedId, primary, onConnected }: AccountOptions & { primary: boolean }) {
  const requested = app.slots.find((s) => s.id === requestedId && s.status === "not_connected" && !isShared(s));
  const choose = canChooseSignIn(app);
  const key = requested?.authMode === "user_secret" ? requested : freeSlot(app, "user_secret");
  const oauth = requested?.authMode === "oauth" ? requested : freeSlot(app, "oauth");
  const options = choose ? [key, oauth] : [requested ?? freeSlot(app)];
  return (
    <div className="flex flex-col gap-2.5">
      {options.map((slot) => {
        if (!slot) return null;
        const byKey = slot.authMode === "user_secret";
        const label = choose ? (byKey ? "Anslut med API-nyckel" : "Logga in med OAuth")
          : primary ? "Anslut" : "Anslut ett annat konto";
        return (
          <ConnectSlot
            key={slot.id}
            slot={slot}
            label={label}
            primary={primary && (!choose || byKey)}
            testId={choose && !byKey ? "connect-oauth" : primary ? "connect" : "add-account"}
            openForm={byKey && requested?.id === slot.id}
            onConnected={onConnected}
          />
        );
      })}
    </div>
  );
}

/** "Anslut ett annat konto": into a free slot when there is one, otherwise an admin makes room. */
function AddAccount({ app, requestedId, onConnected }: AccountOptions) {
  const me = useMe().data?.user;
  const [createdId, setCreatedId] = useState<string | null>(null);
  const free = freeSlot(app);
  if (free) {
    return (
      <SignInOptions
        app={app}
        primary={false}
        requestedId={createdId ?? requestedId}
        onConnected={() => { setCreatedId(null); onConnected(); }}
      />
    );
  }
  // Slots are grouped by server address, so only an app with an address can get another one.
  if (app.first.kind !== "remote") return null;
  if (me?.role !== "admin") {
    return (
      <p className="text-[13.5px] text-text-3" data-testid="add-account-ask-admin">
        Vill du ansluta ett konto till? En admin kan lägga till plats för det.
      </p>
    );
  }
  return <NewSlotForm app={app} onCreated={setCreatedId} />;
}

function countTools(n: number): string {
  return n === 1 ? "1 verktyg" : `${n} verktyg`;
}

function AppView({ app, requestedId, onConnected }: AccountOptions) {
  const status = appStatus(app);
  const { first } = app;
  const account = appAccount(app);
  const choose = status === "not_connected" && canChooseSignIn(app);
  const on = app.slots.filter((s) => s.status !== "disabled");
  const shared = on.filter(isShared);
  const personal = on.filter((s) => !isShared(s));
  const accounts = personal.filter((s) => s.status === "connected" || s.status === "needs_auth");
  const free = freeSlot(app);

  return (
    <div className="flex flex-col gap-6" data-testid="app-page" data-connector-name={first.name}>
      <div className="flex items-start gap-3.5">
        <ConnectorIcon icon={first.icon} host={first.host} size={56} className={status === "disabled" ? "opacity-60" : undefined} />
        <div className="min-w-0 flex-1">
          <h1 className="text-[20px] leading-tight font-semibold [overflow-wrap:anywhere]">{first.name}</h1>
          {first.description && <p className="mt-1 text-[14.5px] text-text-2">{first.description}</p>}
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-3">
            {/* The accounts below carry their own status. */}
            {accounts.length === 0 && status !== "not_connected" && <ConnectionStatusBadge status={status} />}
            <span data-testid="app-tool-count">{countTools(account.toolCount)}</span>
            {!choose && account.authMode === "oauth" && <span>Du loggar in hos tjänsten</span>}
            {!choose && account.authMode === "user_secret" && (
              <span className="flex items-center gap-1">
                <KeyRound className="size-3" aria-hidden />
                Egen nyckel
              </span>
            )}
          </div>
        </div>
      </div>

      <AppAcceptLabels appId={app.id} />

      {status === "disabled" && (
        <p className="rounded-lg border border-line bg-surface-2 px-3 py-2.5 text-[14px] text-text-2" data-testid="app-disabled">
          En admin har stängt av den här appen. Dina bots kan inte använda den.
        </p>
      )}

      {shared.map((s) => (
        <section key={s.id} className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-3 sm:p-4">
          <p className="text-[14px] text-text-2" data-testid="connector-shared">
            {app.slots.length > 1 && <span className="font-semibold text-text">{s.name}: </span>}
            Gemensam app – ansluten för alla, inget att logga in på.
          </p>
          <BotAccessList connector={s} />
        </section>
      ))}

      {personal.length > 0 && (
        <section className="flex flex-col gap-3" aria-labelledby="anslutna-konton">
          <h2 id="anslutna-konton" className="text-[14.5px] font-semibold">
            {accounts.length ? "Anslutna konton" : choose ? "Välj hur du vill ansluta" : "Anslut ditt konto"}
          </h2>
          {accounts.length === 0 ? (
            <>
              <p className="text-[14px] text-text-2">
                {choose ? "Har du en API-nyckel? Då kan du ansluta direkt utan klient-id."
                  : `När du ansluter kan dina bots använda ${first.name} med ditt konto.`}
              </p>
              {free && (
                <SignInOptions app={app} primary requestedId={requestedId} onConnected={onConnected} />
              )}
            </>
          ) : (
            <>
              <ul className="flex flex-col gap-3">
                {accounts.map((s) => (
                  <AccountRow key={s.id} slot={s} showSlotName={app.slots.length > 1} openKey={requestedId === s.id} />
                ))}
              </ul>
              <AddAccount app={app} requestedId={requestedId} onConnected={onConnected} />
            </>
          )}
        </section>
      )}
    </div>
  );
}

function AppLoader() {
  const { id } = useParams<{ id: string }>();
  // The plus in the list leads here with ?anslut=1 for an app with a key of your own: the key form is open at once.
  const asked = useSearchParams().get("anslut") === "1";
  const [finishedId, setFinishedId] = useState<string | null>(null);
  const connectors = useConnectors();
  // Any slot's id leads to its app (links from a bot's tools and from notices name the slot).
  const slot = connectors.data?.find((c) => c.id === id);
  const found = slot ? groupApps(connectors.data ?? []).find((a) => a.id === slot.appId) : undefined;
  const [connecting, setConnecting] = useState<string | null>(null);
  // While a key is tried, a slot the hub marks "needs a new sign-in" stays where it was (see ConnectingContext).
  const app =
    found && connecting
      ? { ...found, slots: found.slots.map((s) => (s.id === connecting && s.status === "needs_auth" ? { ...s, status: "not_connected" as const } : s)) }
      : found;

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-5 px-3 py-5 sm:px-6">
      <Link href="/kopplingar" className="-mb-1 inline-flex min-h-10 items-center gap-1 self-start text-[13.5px] text-text-2 hover:text-text" data-testid="app-back">
        <ArrowLeft className="size-3.5" aria-hidden />
        Alla appar
      </Link>
      {connectors.isPending ? (
        <div className="flex justify-center py-8 text-text-3">
          <Spinner className="size-5" label="Laddar appen" />
        </div>
      ) : connectors.error ? (
        <p role="alert" className="text-sm text-danger">
          {errorMessage(connectors.error)}
        </p>
      ) : !app ? (
        <p className="py-8 text-center text-[15px]" data-testid="app-gone">
          Appen finns inte längre.
        </p>
      ) : (
        <ConnectingContext.Provider value={setConnecting}>
          <AppView app={app} requestedId={asked && finishedId !== id ? id : null} onConnected={() => setFinishedId(id)} />
        </ConnectingContext.Provider>
      )}
    </div>
  );
}

/** One app's page: what it is, your accounts in it and what each of your bots may use. */
export function AppPage() {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-2 sm:px-4">
        <MenuButton />
        <Plug className="hidden size-4 text-text-2 sm:block" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">Appar</span>
      </header>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <Suspense>
          <AppLoader />
        </Suspense>
      </div>
    </div>
  );
}
