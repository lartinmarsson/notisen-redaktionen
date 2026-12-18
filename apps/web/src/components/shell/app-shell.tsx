"use client";

import type { Bot } from "@redaktionen/shared";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "@/lib/api";
import { useBots, useGroups, useInbox, useMe } from "@/lib/queries";
import { useRealtime } from "@/lib/realtime";
import { isSigningOut, loginHref } from "@/lib/return-to";
import { CreateBotDialog } from "../dialogs/create-bot-dialog";
import { DeleteBotDialog } from "../dialogs/delete-bot-dialog";
import { CreateGroupDialog } from "../groups/create-group-dialog";
import { ProviderNotice } from "../dialogs/provider-notice";
import { RenameBotDialog } from "../dialogs/rename-bot-dialog";
import { SectionDialog, type SectionDialogTarget } from "../sidebar/section-dialog";
import { SettingsDialog } from "../settings/settings-dialog";
import { InstallHint } from "../pwa/install-hint";
import { UpdateNotice } from "../pwa/update-notice";
import { SkillSheetHost } from "../skills/skill-sheet";
import { Sidebar } from "../sidebar/sidebar";
import { Sheet } from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { ConnectionBanner, EmergencyBanner } from "./banners";
import { type DetailsTabId, type SettingsSection, type Shell, ShellContext } from "./shell-context";

const DETAILS_KEY = "redaktionen:details-open";

export function AppShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const me = useMe();
  const unauthorized = me.error instanceof ApiError && me.error.status === 401;

  useEffect(() => {
    if (unauthorized) router.replace(loginHref());
  }, [unauthorized, router]);

  // The hub closed the socket with 4401: the session is gone (signed out elsewhere, or the account
  // was deactivated). A full page load to the login page drops every cached query, so nothing
  // signed-in lingers and no reconnect is attempted.
  // Signing out here closes the socket the same way: the sign-out itself goes to the login page.
  const onUnauthorized = useCallback(() => {
    if (!isSigningOut()) window.location.replace(loginHref("session"));
  }, []);
  const connection = useRealtime(me.data !== undefined, onUnauthorized);

  const [createOpen, setCreateOpen] = useState(false);
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [settings, setSettings] = useState<SettingsSection | null>(null);
  // Kopplingar's add form, filled in from this ready-made connector; gone once the dialog moves on.
  const [settingsPreset, setSettingsPreset] = useState<string | null>(null);
  const [renameBot, setRenameBot] = useState<Bot | null>(null);
  const [deleteBot, setDeleteBot] = useState<Bot | null>(null);
  const [sectionDialog, setSectionDialog] = useState<SectionDialogTarget | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [detailsOpen, setDetailsOpenState] = useState(false);
  const [releasesOpen, setReleasesOpen] = useState(false);
  const [detailsTab, setDetailsTabState] = useState<DetailsTabId>("overview");
  const [focusRunId, setFocusRunId] = useState<string | null>(null);
  const focusComposerFor = useRef<string | null>(null);

  useEffect(() => {
    // Remember the panel only on wide screens, where it sits next to the chat.
    if (window.matchMedia("(min-width: 1280px)").matches && localStorage.getItem(DETAILS_KEY) === "1") {
      setDetailsOpenState(true);
    }
  }, []);

  // Settings can be opened by link: ?installningar=<section> (e.g. kopplingar). Sections a
  // person may not see (admin ones for members) fall back to Allmänt in the dialog.
  // ?installningar=kopplingar&preset=<key> opens the add form filled in from a ready-made connector.
  useEffect(() => {
    if (!me.data) return;
    const params = new URLSearchParams(window.location.search);
    const wanted = params.get("installningar");
    if (!wanted) return;
    const map: Record<string, SettingsSection> = {
      allmant: "general",
      app: "app",
      design: "design",
      "om-dig": "about",
      notiser: "notifications",
      ersattare: "substitutes",
      valv: "vault",
      personer: "people",
      botar: "bots",
      usage: "usage",
      admin: "admin",
      kopplingar: "connectors",
      utkorg: "outbox",
    };
    setSettings(map[wanted] ?? "general");
    setSettingsPreset(map[wanted] === "connectors" ? params.get("preset") : null);
    params.delete("installningar");
    params.delete("preset");
    const rest = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${rest ? `?${rest}` : ""}`);
  }, [me.data]);

  const setDetailsOpen = useCallback((open: boolean) => {
    setDetailsOpenState(open);
    // Like a freshly opened panel: closing it goes back to Detaljer.
    if (!open) {
      setDetailsTabState("overview");
      setFocusRunId(null);
    }
    if (window.matchMedia("(min-width: 1280px)").matches) localStorage.setItem(DETAILS_KEY, open ? "1" : "0");
  }, []);

  const setDetailsTab = useCallback((tab: DetailsTabId) => {
    setDetailsTabState(tab);
    setFocusRunId(null);
  }, []);
  const openDetails = useCallback(
    (tab: DetailsTabId, runId?: string) => {
      setDetailsTabState(tab);
      setFocusRunId(runId ?? null);
      setDetailsOpen(true);
    },
    [setDetailsOpen],
  );

  const shell = useMemo<Shell | null>(
    () =>
      me.data
        ? {
            me: me.data.user,
            openCreateBot: () => {
              setSidebarOpen(false);
              setCreateOpen(true);
            },
            openCreateGroup: () => {
              setSidebarOpen(false);
              setCreateGroupOpen(true);
            },
            openSettings: (section = "general", preset) => {
              setSidebarOpen(false);
              setSettings(section);
              setSettingsPreset(section === "connectors" ? (preset ?? null) : null);
            },
            openRename: setRenameBot,
            openReleases: () => {
              setSidebarOpen(false);
              setReleasesOpen(true);
            },
            openDelete: setDeleteBot,
            openSectionDialog: setSectionDialog,
            sidebarOpen,
            setSidebarOpen,
            detailsOpen,
            setDetailsOpen,
            detailsTab,
            setDetailsTab,
            openDetails,
            focusRunId,
            focusComposerFor,
          }
        : null,
    [me.data, sidebarOpen, detailsOpen, setDetailsOpen, detailsTab, setDetailsTab, openDetails, focusRunId],
  );

  if (!shell) {
    return (
      <div className="flex h-dvh items-center justify-center text-text-2">
        {me.error && !unauthorized ? (
          <p role="alert" className="max-w-sm text-center text-sm">
            {me.error instanceof ApiError ? me.error.message : "Kunde inte ladda Stringer."}
          </p>
        ) : (
          <Spinner className="size-5" label="Laddar" />
        )}
      </div>
    );
  }

  return (
    <ShellContext.Provider value={shell}>
      {/* Safe areas: the installed app on a phone with a notch or home bar (viewport-fit=cover). */}
      <div className="relative flex h-dvh flex-col overflow-clip pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]">
        <PendingTitle />
        <EmergencyBanner />
        <ConnectionBanner state={connection} />
        <UpdateNotice connection={connection} historyOpen={releasesOpen} setHistoryOpen={setReleasesOpen} />
        <InstallHint />
        <div className="flex min-h-0 flex-1">
          <aside
            className="hidden w-[272px] shrink-0 lg:w-[320px] border-r border-line bg-surface pb-[env(safe-area-inset-bottom)] md:flex"
            aria-label="Sidopanel"
          >
            <Sidebar />
          </aside>
          <Sheet open={sidebarOpen} onOpenChange={setSidebarOpen} side="left" title="Sidopanel">
            <Sidebar onNavigate={() => setSidebarOpen(false)} />
          </Sheet>
          <main className="flex min-w-0 flex-1 flex-col">{children}</main>
        </div>
      </div>
      <CreateBotDialog open={createOpen} onOpenChange={setCreateOpen} />
      <CreateGroupDialog open={createGroupOpen} onOpenChange={setCreateGroupOpen} />
      <SettingsDialog
        section={settings}
        preset={settingsPreset}
        onSectionChange={(s) => {
          setSettings(s);
          setSettingsPreset(null);
        }}
      />
      <SkillSheetHost />
      {renameBot && <RenameBotDialog bot={renameBot} onClose={() => setRenameBot(null)} />}
      {deleteBot && <DeleteBotDialog bot={deleteBot} onClose={() => setDeleteBot(null)} />}
      {sectionDialog && <SectionDialog target={sectionDialog} onClose={() => setSectionDialog(null)} />}
      <ProviderNotice userId={shell.me.id} />
    </ShellContext.Provider>
  );
}

/** The tab's title carries how many things wait for you: "(3) Stringer" (seen from another tab, and on a phone). */
function PendingTitle() {
  const count = useInbox().data?.count ?? 0;
  const bots = useBots().data;
  const groups = useGroups().data;
  const unread = (bots ?? []).reduce((n, b) => b.archived || b.hidden ? n : n + b.unreadCount, 0)
    + (groups ?? []).reduce((n, g) => g.archived ? n : n + g.unreadCount, 0);
  useEffect(() => {
    window.stringerBadge?.setUnread(unread);
  }, [unread]);
  useEffect(() => () => window.stringerBadge?.setUnread(0), []);
  const pathname = usePathname();
  useEffect(() => {
    // Set again on navigation: the page's metadata may have put the plain title back.
    document.title = count > 0 ? `(${count}) Stringer` : "Stringer";
  }, [count, pathname]);
  // The installed web app keeps its decision count. Electron owns the Windows overlay.
  useEffect(() => {
    if (window.stringerBadge) return;
    const nav = navigator as Navigator & { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (count > 0) nav.setAppBadge?.(count).catch(() => undefined);
    else nav.clearAppBadge?.().catch(() => undefined);
  }, [count]);
  useEffect(() => () => void (document.title = "Stringer"), []);
  return null;
}
