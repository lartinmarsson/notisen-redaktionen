"use client";

import { GOOGLE_WORKSPACE_SERVICES, type Connector, type GoogleWorkspaceKey } from "@redaktionen/shared";
import { CheckCircle2, ChevronRight, CircleAlert, Plug, Plus, Search, X } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { errorMessage } from "@/lib/api";
import { type App, appAccount, appStatus, canChooseSignIn, freeSlot, groupApps, matchesSearch } from "@/lib/apps";
import { cn } from "@/lib/cn";
import type { ConnectorPreset } from "@/lib/connector-presets";
import { OAUTH_ERROR_LABELS } from "@/lib/labels";
import { presetForHost, presetsNotAdded } from "@/lib/preset-match";
import { useConnectors } from "@/lib/queries";
import { MenuButton } from "../shell/mobile-top-bar";
import { useShell } from "../shell/shell-context";
import { Button, IconButton } from "../ui/button";
import { ErrorText, TextInput } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { ConnectionStatusBadge } from "./connection-status";
import { ConnectorIcon } from "./connector-icon";
import { GoogleWorkspaceDialog, GoogleWorkspaceRow, googleMatches, googleOffer } from "./google-workspace";
import { useConnectActions } from "./use-connect";

type Notice = { tone: "ok" | "error"; text: string };

const GOOGLE_ERRORS: Record<string, string> = {
  incomplete_scopes: "Google gav inte alla behörigheter. Välj färre tjänster eller ge åtkomst till alla du valt.",
  workspace_changed: "Google-inställningarna ändrades under inloggningen. Öppna Google Workspace igen och välj tjänster.",
  google_setup: "Be en admin kontrollera klienten, omdirigeringsadressen och tjänsternas API:er i Google Cloud.",
};

/** The result of an OAuth sign-in, from the URL the hub sends the browser back to. Cleans the URL. */
function useReturnNotice(connectors: Connector[] | undefined): [Notice | null, () => void] {
  const params = useSearchParams();
  const router = useRouter();
  const [notice, setNotice] = useState<Notice | null>(null);
  const connectorId = params.get("connector");
  const result = params.get("connection");
  const reason = params.get("reason");
  const google = params.get("workspace") === "google";

  useEffect(() => {
    if ((!connectorId && !google) || !result) return;
    if (connectors === undefined) return; // wait for the name
    const name = google ? "Google Workspace" : connectors.find((c) => c.id === connectorId)?.name ?? "Appen";
    if (result === "connected") {
      setNotice({ tone: "ok", text: google ? "Google Workspace är anslutet. Du hittar tjänsterna under Dina appar."
        : `${name} är ansluten. Dina bots kan använda den direkt.` });
    } else {
      const why = (reason && ((google && Object.hasOwn(GOOGLE_ERRORS, reason) && GOOGLE_ERRORS[reason]) ||
        (Object.hasOwn(OAUTH_ERROR_LABELS, reason) && OAUTH_ERROR_LABELS[reason]))) || "Inloggningen misslyckades. Försök igen.";
      setNotice({ tone: "error", text: `${name} kunde inte anslutas. ${why}` });
    }
    router.replace("/kopplingar");
  }, [connectorId, result, reason, connectors, router, google]);

  return [notice, () => setNotice(null)];
}

/**
 * One app, one row: icon, name and a line about it. An app you have no account in has a plus
 * (sign-in starts at once; an app with a key of your own asks for it on its page); an app you
 * have added shows its status and leads on. The whole row opens the app's page.
 */
function AppRow({ app }: { app: App }) {
  const router = useRouter();
  const status = appStatus(app);
  const slot = freeSlot(app) ?? app.first;
  const { connect, busy, error } = useConnectActions(slot);
  const href = `/kopplingar/${app.id}`;
  const { name, icon, description } = app.first;
  const { toolCount } = appAccount(app);
  const choose = canChooseSignIn(app);
  const add = () => {
    if (choose) router.push(href);
    else if (slot.authMode === "oauth") void connect();
    else router.push(`/kopplingar/${slot.id}?anslut=1`);
  };

  return (
    <li className="flex min-w-0 flex-col gap-1.5" data-testid="connector-card" data-connector-name={name} data-status={status}>
      <div className="relative">
        <Link
          href={href}
          className={cn(
            "flex min-h-16 items-center gap-3 rounded-xl border bg-surface px-3 py-2.5 transition-colors hover:bg-surface-2",
            status === "needs_auth" ? "border-attention-line" : "border-line",
            status === "not_connected" && "pr-16",
          )}
        >
          <ConnectorIcon icon={icon} host={app.first.host} size={36} className={status === "disabled" ? "opacity-60" : undefined} />
          <span className="min-w-0 flex-1">
            <span className={cn("block truncate text-[14.5px] font-semibold", status === "disabled" && "text-text-2")}>{name}</span>
            <span className="block truncate text-[13px] text-text-2">
              {choose && status === "not_connected" ? "API-nyckel eller OAuth"
                : description || (toolCount === 1 ? "1 verktyg" : `${toolCount} verktyg`)}
            </span>
          </span>
          {status !== "not_connected" && (
            <>
              <ConnectionStatusBadge status={status} />
              <ChevronRight className="size-4 shrink-0 text-text-3" aria-hidden />
            </>
          )}
        </Link>
        {status === "not_connected" && (
          <button
            type="button"
            onClick={add}
            disabled={busy !== null}
            aria-label={`Anslut ${name}`}
            title={`Anslut ${name}`}
            data-testid="connect"
            className="absolute top-1/2 right-3 inline-flex size-10 -translate-y-1/2 items-center justify-center rounded-full border border-line-strong bg-surface text-text transition-colors hover:bg-surface-3 disabled:opacity-50"
          >
            {busy === "connect" ? <Spinner className="size-4" /> : <Plus className="size-5" aria-hidden />}
          </button>
        )}
      </div>
      <ErrorText error={error} />
    </li>
  );
}

/**
 * A ready-made app no admin has added yet. An admin adds it here (the add form in Inställningar →
 * Kopplingar opens filled in); everyone else sees that an admin can.
 */
function PresetRow({ preset, isAdmin, onAdd }: { preset: ConnectorPreset; isAdmin: boolean; onAdd: () => void }) {
  return (
    <li
      className="flex min-h-16 min-w-0 items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2.5"
      data-testid="preset-card"
      data-preset={preset.key}
    >
      <ConnectorIcon icon={{ initial: preset.initial, color: preset.color }} brand={preset.key} size={36} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14.5px] font-semibold">{preset.name}</span>
        <span className="block truncate text-[13px] text-text-2" title={preset.description}>
          {preset.description}
        </span>
        {!isAdmin && <span className="block truncate text-[12.5px] text-text-3">En admin kan lägga till den</span>}
      </span>
      {isAdmin && (
        <Button size="sm" onClick={onAdd} data-testid="add-preset" aria-label={`Lägg till ${preset.name}`}>
          <Plus className="size-3.5" aria-hidden />
          Lägg till
        </Button>
      )}
    </li>
  );
}

function presetMatches(p: ConnectorPreset, search: string): boolean {
  const q = search.trim().toLowerCase();
  return !q || `${p.name} ${p.description}`.toLowerCase().includes(q);
}

const GROUPS = [
  { key: "mine", title: "Dina appar" },
  { key: "more", title: "Fler appar" },
  { key: "off", title: "Avstängda av admin" },
] as const;

function groupOf(app: App): (typeof GROUPS)[number]["key"] {
  const status = appStatus(app);
  return status === "disabled" ? "off" : status === "not_connected" ? "more" : "mine";
}

function AppList() {
  const connectors = useConnectors();
  const [notice, clearNotice] = useReturnNotice(connectors.data);
  const { me, openSettings } = useShell();
  const isAdmin = me.role === "admin";
  const [search, setSearch] = useState("");
  const params = useSearchParams();
  const router = useRouter();
  const [workspace, setWorkspace] = useState<{ preferred?: GoogleWorkspaceKey } | null>(null);
  useEffect(() => {
    if (params.get("workspace") !== "google" || params.has("connection")) return;
    const preferred = GOOGLE_WORKSPACE_SERVICES.find((s) => s.key === params.get("service"))?.key;
    setWorkspace({ preferred });
    router.replace("/kopplingar");
  }, [params, router]);
  const apps = groupApps(connectors.data ?? []).sort((a, b) => a.first.name.localeCompare(b.first.name, "sv"));
  const shown = apps.filter((a) => matchesSearch(a, search) || googleMatches(presetForHost(a.first.host)?.key, search));
  // Ready-made apps whose server no connector is on yet (on or off), in the presets' order.
  const addable = presetsNotAdded((connectors.data ?? []).map((c) => c.host));
  const addableShown = addable.filter((p) => p.group !== "Google" && presetMatches(p, search));
  const google = googleOffer(addable, connectors.data ?? [], search);

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4 px-3 py-5 sm:px-6">
      <p className="text-[14px] text-text-2">
        Anslut dina konton, så kan dina bots använda dem direkt – alltid med ditt eget konto. Det som skickar, betalar
        eller raderar frågar dig först.
      </p>
      {notice && (
        <div
          role={notice.tone === "error" ? "alert" : "status"}
          data-testid="connect-notice"
          data-tone={notice.tone}
          className={`flex items-start gap-2 rounded-lg border px-3 py-2.5 text-[14px] ${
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
      ) : apps.length === 0 && addable.length === 0 ? (
        <div className="py-16 text-center">
          <p className="text-[15px] font-medium">Inga appar att ansluta än.</p>
          <p className="mt-1 text-[13.5px] text-text-3">När en admin lägger till en app dyker den upp här.</p>
        </div>
      ) : (
        <>
          <label className="relative block">
            <span className="sr-only">Sök appar</span>
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-text-3" aria-hidden />
            <TextInput
              type="search"
              className="h-10 pl-9"
              placeholder="Sök appar"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              data-testid="app-search"
            />
          </label>
          <div className="flex flex-col gap-5" data-testid="connector-list">
            {GROUPS.map((g) => {
              const list = shown.filter((a) => groupOf(a) === g.key);
              if (list.length === 0) return null;
              return (
                <section key={g.key} aria-labelledby={`appar-${g.key}`} data-testid="app-group" data-group={g.key}>
                  <h2 id={`appar-${g.key}`} className="mb-2 text-[13px] font-semibold text-text-3">
                    {g.title}
                  </h2>
                  <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {list.map((a) => (
                      <AppRow key={a.id} app={a} />
                    ))}
                  </ul>
                </section>
              );
            })}
            {(google || addableShown.length > 0) && (
              <section aria-labelledby="appar-add" data-testid="app-group" data-group="add">
                <h2 id="appar-add" className="mb-2 text-[13px] font-semibold text-text-3">
                  Kan läggas till
                </h2>
                <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {google && <GoogleWorkspaceRow preferred={google.preferred} onOpen={() => setWorkspace(google)} />}
                  {addableShown.map((p) => (
                    <PresetRow key={p.key} preset={p} isAdmin={isAdmin} onAdd={() => openSettings("connectors", p.key)} />
                  ))}
                </ul>
              </section>
            )}
            {search.trim() !== "" && !google && shown.length === 0 && addableShown.length === 0 && (
              <p className="py-8 text-center text-[14px] text-text-3" data-testid="app-search-empty">
                Ingen app matchar sökningen.
              </p>
            )}
          </div>
        </>
      )}
      {workspace && <GoogleWorkspaceDialog preferred={workspace.preferred} isAdmin={isAdmin} onClose={() => setWorkspace(null)} />}
    </div>
  );
}

/** "Appar": every app with your own status; each one has its own page with your accounts. */
export function ConnectorsPage() {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-2 sm:px-4">
        <MenuButton />
        <Plug className="hidden size-4 text-text-2 sm:block" aria-hidden />
        <h1 className="text-[15px] font-semibold">Appar</h1>
      </header>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <Suspense>
          <AppList />
        </Suspense>
      </div>
    </div>
  );
}
