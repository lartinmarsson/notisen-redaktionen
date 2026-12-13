"use client";

import type { Bot, SlackConnection } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { formatFull, formatWhen } from "@/lib/format";
import { qk, refresh } from "@/lib/queries";
import { setSlackConnection, slackStatusText, useSlackConnection, useSlackInstall } from "@/lib/slack-queries";
import { useShell } from "../shell/shell-context";
import { Button } from "../ui/button";
import { ErrorText, Field, TextInput } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { SlackExternalBots } from "./slack-external-bots";

/** The summary line under Inställningar → Slack: "Ansluten · Notisen", "Av", "Fel: …", "Ansluter …". */
export function useSlackSummary(bot: Bot): string {
  const c = useSlackConnection(bot.id);
  if (c.isPending) return "…";
  if (c.error) return "Gick inte att läsa";
  return slackStatusText(c.data);
}

const APP_TOKEN = /^xapp-[A-Za-z0-9-]+$/;
const BOT_TOKEN = /^xoxb-[A-Za-z0-9-]+$/;

/** How to create the bot's Slack app (from the hub's guide), collapsed until asked for. */
function SetupSteps({ bot }: { bot: Bot }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-lg border border-line" data-testid="slack-steps">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] font-medium hover:bg-surface-2"
        data-testid="slack-steps-toggle"
      >
        <ChevronRight className={`size-3 shrink-0 text-text-3 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
        Så skapar du Slack-appen
      </button>
      {open && (
        <ol className="flex list-decimal flex-col gap-1.5 px-3 pb-3 pl-8 text-[12.5px] leading-relaxed text-text-2" data-testid="slack-steps-list">
          <li>
            Gå till api.slack.com/apps → <b>Create New App</b> → <b>From scratch</b>. Döp appen efter {bot.name} (en app per bot) och välj er
            arbetsyta.
          </li>
          <li>
            <b>Socket Mode</b> → slå på <b>Enable Socket Mode</b>. Skapa en app-token med behörigheten <code>connections:write</code> och kopiera
            den (börjar med <code>xapp-</code>).
          </li>
          <li>
            <b>OAuth &amp; Permissions</b> → <b>Bot Token Scopes</b>: lägg till <code>app_mentions:read</code>, <code>chat:write</code>,{" "}
            <code>channels:history</code>, <code>groups:history</code>, <code>im:history</code>, <code>im:read</code>, <code>im:write</code>,{" "}
            <code>channels:read</code>, <code>groups:read</code>, <code>users:read</code> och, för att känna igen personer på e-post,{" "}
            <code>users:read.email</code>. Med <code>channels:read</code>, <code>channels:history</code>, <code>groups:read</code>,{" "}
            <code>groups:history</code> och <code>users:read</code> kan boten också läsa kanalerna den är med i när du ber den.
          </li>
          <li>
            <b>Event Subscriptions</b> → slå på och lägg till bot-händelserna <code>app_mention</code>, <code>message.channels</code>,{" "}
            <code>message.groups</code> och <code>message.im</code>.
          </li>
          <li>
            <b>Interactivity &amp; Shortcuts</b> → slå på (för knapparna på godkännanden).
          </li>
          <li>
            <b>App Home</b> → tillåt att man skickar meddelanden till appen (Messages Tab), så att man kan skriva direkt till boten.
          </li>
          <li>
            <b>Install App</b> → <b>Install to Workspace</b>. Kopiera <b>Bot User OAuth Token</b> (börjar med <code>xoxb-</code>). Byter du
            behörigheter senare måste appen installeras om.
          </li>
          <li>Klistra in båda nycklarna här och tryck Anslut.</li>
          <li>
            Bjud in boten i de kanaler där den får svara: <code>/invite @{bot.name}</code>.
          </li>
        </ol>
      )}
    </div>
  );
}

/** The two tokens: write only, never shown again (G-10). */
function TokenForm({ bot, replacing, onDone }: { bot: Bot; replacing: boolean; onDone?: () => void }) {
  const qc = useQueryClient();
  const [appToken, setAppToken] = useState("");
  const [botToken, setBotToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const appBad = appToken.trim() !== "" && !APP_TOKEN.test(appToken.trim());
  const botBad = botToken.trim() !== "" && !BOT_TOKEN.test(botToken.trim());
  const ready = APP_TOKEN.test(appToken.trim()) && BOT_TOKEN.test(botToken.trim());
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.connectSlack(bot.id, { appToken: appToken.trim(), botToken: botToken.trim() });
      setSlackConnection(qc, bot.id, res.connection);
      onDone?.();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      // The fields never keep a token once it is sent.
      setAppToken("");
      setBotToken("");
      setBusy(false);
    }
  };
  return (
    <form className="flex flex-col gap-3" onSubmit={(e) => void submit(e)} autoComplete="off" data-testid="slack-token-form">
      <Field
        label="App-token"
        htmlFor={`slack-app-${bot.id}`}
        hint="Börjar med xapp-. Från Basic Information → App-Level Tokens."
        error={appBad ? "En app-token börjar med xapp-." : null}
      >
        <TextInput
          id={`slack-app-${bot.id}`}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={appToken}
          onChange={(e) => setAppToken(e.target.value)}
          placeholder="xapp-…"
          data-testid="slack-app-token"
        />
      </Field>
      <Field
        label="Bot-token"
        htmlFor={`slack-bot-${bot.id}`}
        hint="Börjar med xoxb-. Bot User OAuth Token under OAuth & Permissions."
        error={botBad ? "En bot-token börjar med xoxb-." : null}
      >
        <TextInput
          id={`slack-bot-${bot.id}`}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={botToken}
          onChange={(e) => setBotToken(e.target.value)}
          placeholder="xoxb-…"
          data-testid="slack-bot-token"
        />
      </Field>
      <p className="text-xs text-text-3">Nycklarna sparas krypterade och visas aldrig igen.</p>
      <ErrorText error={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" size="sm" disabled={busy || !ready} data-testid="slack-connect">
          {busy && <Spinner className="size-3" />}
          {replacing ? "Byt nycklar" : "Anslut"}
        </Button>
        {onDone && (
          <Button size="sm" onClick={onDone}>
            Avbryt
          </Button>
        )}
      </div>
    </form>
  );
}

/**
 * "Anslut" with one button: the hub creates the bot's own Slack app, Slack's "Allow" page opens in a new window, and
 * the connection arrives by itself (realtime, with a slow poll as a fallback) when the owner has allowed it.
 */
function OneButton({ bot }: { bot: Bot }) {
  const qc = useQueryClient();
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const windowName = `slack-anslut-${bot.id}`;
  useEffect(() => {
    if (!url) return;
    const timer = setInterval(() => void refresh(qc, { queryKey: qk.slack(bot.id), exact: true }), 3000);
    return () => clearInterval(timer);
  }, [url, qc, bot.id]);
  const start = async () => {
    // Opened in the click itself, so the browser does not block it; Slack's address follows.
    const w = window.open("about:blank", windowName);
    setBusy(true);
    setError(null);
    try {
      const res = await api.startSlackInstall(bot.id);
      if (w) w.location.href = res.authorizationUrl;
      setUrl(res.authorizationUrl);
      void refresh(qc, { queryKey: qk.slackInstall(bot.id), exact: true });
    } catch (err) {
      w?.close();
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  if (url) {
    return (
      <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface-2 p-3" role="status" data-testid="slack-install-waiting">
        <p className="flex items-center gap-2 text-[13px] font-medium">
          <Spinner className="size-3" />
          Slutför i webbläsarfönstret som öppnades.
        </p>
        <p className="text-[12.5px] text-text-2">Tryck Tillåt i Slack. Den här rutan ändras när {bot.name} är ansluten.</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => window.open(url, windowName)} data-testid="slack-install-reopen">
            Öppna igen
          </Button>
          <Button size="sm" onClick={() => setUrl(null)} data-testid="slack-install-cancel">
            Avbryt
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <div>
        <Button variant="primary" size="sm" disabled={busy} onClick={() => void start()} data-testid="slack-install">
          {busy && <Spinner className="size-3" />}
          Anslut
        </Button>
      </div>
      <ErrorText error={error} />
    </div>
  );
}

function Fact({ label, children, testId }: { label: string; children: React.ReactNode; testId?: string }) {
  return (
    <>
      <dt className="text-text-3">{label}</dt>
      <dd className="min-w-0 [overflow-wrap:anywhere]" data-testid={testId}>
        {children}
      </dd>
    </>
  );
}

/** Connected (or turned off, or failing): what it is, on/off, the conversations, Koppla från. */
function Connected({ bot, c, hubApp }: { bot: Bot; c: SlackConnection; hubApp: boolean }) {
  const qc = useQueryClient();
  const { openDetails } = useShell();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [replace, setReplace] = useState(false);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const tone = c.status === "error" ? "text-danger" : c.status === "connected" && c.enabled ? "text-ok" : "text-text-2";
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start gap-3">
        <p className={`min-w-0 flex-1 text-[13px] font-medium ${tone}`} role="status" data-testid="slack-status" data-status={c.status} data-enabled={c.enabled}>
          {slackStatusText(c)}
        </p>
        <Switch
          label={`Slack för ${bot.name}`}
          checked={c.enabled}
          disabled={busy}
          onCheckedChange={(v) => void run(async () => setSlackConnection(qc, bot.id, (await api.setSlackEnabled(bot.id, v)).connection))}
        />
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12.5px]" data-testid="slack-facts">
        {c.teamName && <Fact label="Arbetsyta" testId="slack-team">{c.teamName}</Fact>}
        {c.botUserName && (
          <Fact label="Namn i Slack" testId="slack-bot-name">
            @{c.botUserName}
          </Fact>
        )}
        <Fact label="Personer" testId="slack-email">
          {c.canReadEmail
            ? "Känns igen på e-post, eller på Slack-id."
            : "Känns bara igen på Slack-id (appen får inte läsa e-post). Var och en anger sitt Slack-id under Inställningar → Allmänt."}
        </Fact>
        {hubApp && (
          <Fact label="Bild" testId="slack-icon">
            Byt bild i Slack under appens inställningar (api.slack.com/apps → appen → Basic Information).
          </Fact>
        )}
        <Fact label="Senast" testId="slack-last-event">
          {c.lastEventAt ? <span title={formatFull(c.lastEventAt)}>{formatWhen(c.lastEventAt)}</span> : "Inget från Slack än"}
        </Fact>
      </dl>
      <ErrorText error={error} />
      {replace ? (
        <TokenForm bot={bot} replacing onDone={() => setReplace(false)} />
      ) : confirm ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface-2 p-3" data-testid="slack-disconnect-confirm">
          <span className="text-[13px]">
            {hubApp
              ? "Koppla från Slack? Appen tas bort ur Slack. Samtalen från Slack finns kvar i Redaktionen."
              : "Koppla från Slack? Nycklarna raderas. Samtalen från Slack finns kvar i Redaktionen."}
          </span>
          <Button
            size="sm"
            variant="danger"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await api.removeSlack(bot.id);
                setSlackConnection(qc, bot.id, null);
                setConfirm(false);
              })
            }
            data-testid="slack-disconnect-yes"
          >
            Koppla från
          </Button>
          <Button size="sm" onClick={() => setConfirm(false)}>
            Avbryt
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px]">
          <button type="button" className="font-medium text-accent-text hover:underline" onClick={() => openDetails("slack")} data-testid="slack-open-threads">
            Visa samtalen
          </button>
          <button type="button" className="font-medium text-accent-text hover:underline" onClick={() => setReplace(true)} data-testid="slack-replace">
            Byt nycklar
          </button>
          <button type="button" className="font-medium text-danger hover:underline" onClick={() => setConfirm(true)} data-testid="slack-disconnect">
            Koppla från
          </button>
        </div>
      )}
      <SlackExternalBots bot={bot} />
    </div>
  );
}

/** Inställningar → Slack (X-02): one Slack app per bot, connected with its two tokens. Owner only. */
export function SlackSettingsSection({ bot }: { bot: Bot }) {
  const connection = useSlackConnection(bot.id);
  const install = useSlackInstall(bot.id);
  const [manual, setManual] = useState(false);
  if (connection.isPending || install.isPending) return <Spinner className="size-4 text-text-3" label="Laddar" />;
  if (connection.error) return <ErrorText error={errorMessage(connection.error)} />;
  const c = connection.data;
  const oneButton = install.data?.available === true;
  return (
    <div className="flex flex-col gap-4" data-testid="slack-settings">
      {c && c.hasTokens ? (
        <Connected bot={bot} c={c} hubApp={!!install.data?.appId} />
      ) : (
        <>
          <p className="text-[12.5px] text-text-2">
            Med en egen Slack-app svarar {bot.name} när någon nämner den i en kanal eller skriver direkt till den, med dina verktyg och dina
            regler. Godkännanden kommer till dig.
            {oneButton && ` Anslut skapar appen ${bot.name} i ${install.data?.teamName ?? "Slack"}.`}
          </p>
          {oneButton ? (
            <>
              <OneButton bot={bot} />
              <button
                type="button"
                className="self-start text-[12.5px] font-medium text-text-3 hover:underline"
                onClick={() => setManual(!manual)}
                data-testid="slack-manual-toggle"
              >
                {manual ? "Dölj egna nycklar" : "Har du redan en Slack-app? Använd egna nycklar"}
              </button>
              {manual && (
                <>
                  <SetupSteps bot={bot} />
                  <TokenForm bot={bot} replacing={false} />
                </>
              )}
            </>
          ) : (
            <>
              <p className="text-[12.5px] text-text-3" data-testid="slack-install-unavailable">
                När en admin har kopplat Slack-arbetsytan (Inställningar → Admin) räcker det att trycka Anslut.
              </p>
              <SetupSteps bot={bot} />
              <TokenForm bot={bot} replacing={false} />
            </>
          )}
        </>
      )}
    </div>
  );
}
