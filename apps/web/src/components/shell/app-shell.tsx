"use client";

import type { Bot } from "@redaktionen/shared";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ApiError } from "@/lib/api";
import { useMe } from "@/lib/queries";
import { useRealtime } from "@/lib/realtime";
import { CreateBotDialog } from "../dialogs/create-bot-dialog";
import { DeleteBotDialog } from "../dialogs/delete-bot-dialog";
import { CreateGroupDialog } from "../groups/create-group-dialog";
import { ProviderNotice } from "../dialogs/provider-notice";
import { RenameBotDialog } from "../dialogs/rename-bot-dialog";
import { SettingsDialog } from "../settings/settings-dialog";
import { Sidebar } from "../sidebar/sidebar";
import { Sheet } from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { ConnectionBanner, EmergencyBanner } from "./banners";
import { type SettingsSection, type Shell, ShellContext } from "./shell-context";

const DETAILS_KEY = "redaktionen:details-open";

export function AppShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const me = useMe();
  const unauthorized = me.error instanceof ApiError && me.error.status === 401;

  useEffect(() => {
    if (unauthorized) router.replace("/logga-in");
  }, [unauthorized, router]);

  const onUnauthorized = useCallback(() => router.replace("/logga-in"), [router]);
  const connection = useRealtime(me.data !== undefined, onUnauthorized);

  const [createOpen, setCreateOpen] = useState(false);
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [settings, setSettings] = useState<SettingsSection | null>(null);
  const [renameBot, setRenameBot] = useState<Bot | null>(null);
  const [deleteBot, setDeleteBot] = useState<Bot | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [detailsOpen, setDetailsOpenState] = useState(false);

  useEffect(() => {
    // Remember the panel only on wide screens, where it sits next to the chat.
    if (window.matchMedia("(min-width: 1280px)").matches && localStorage.getItem(DETAILS_KEY) === "1") {
      setDetailsOpenState(true);
    }
  }, []);

  // Settings can be opened by link: ?installningar=<section> (e.g. kopplingar). Sections a
  // person may not see (admin ones for members) fall back to Allmänt in the dialog.
  useEffect(() => {
    if (!me.data) return;
    const params = new URLSearchParams(window.location.search);
    const wanted = params.get("installningar");
    if (!wanted) return;
    const map: Record<string, SettingsSection> = {
      allmant: "general",
      "om-dig": "about",
      admin: "admin",
      kopplingar: "connectors",
      utkorg: "outbox",
    };
    setSettings(map[wanted] ?? "general");
    params.delete("installningar");
    const rest = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${rest ? `?${rest}` : ""}`);
  }, [me.data]);

  const setDetailsOpen = useCallback((open: boolean) => {
    setDetailsOpenState(open);
    if (window.matchMedia("(min-width: 1280px)").matches) localStorage.setItem(DETAILS_KEY, open ? "1" : "0");
  }, []);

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
            openSettings: (section = "general") => {
              setSidebarOpen(false);
              setSettings(section);
            },
            openRename: setRenameBot,
            openDelete: setDeleteBot,
            sidebarOpen,
            setSidebarOpen,
            detailsOpen,
            setDetailsOpen,
          }
        : null,
    [me.data, sidebarOpen, detailsOpen, setDetailsOpen],
  );

  if (!shell) {
    return (
      <div className="flex h-dvh items-center justify-center text-text-2">
        {me.error && !unauthorized ? (
          <p role="alert" className="max-w-sm text-center text-sm">
            {me.error instanceof ApiError ? me.error.message : "Kunde inte ladda Redaktionen."}
          </p>
        ) : (
          <Spinner className="size-5" label="Laddar" />
        )}
      </div>
    );
  }

  return (
    <ShellContext.Provider value={shell}>
      <div className="flex h-dvh flex-col overflow-hidden">
        <EmergencyBanner />
        <ConnectionBanner state={connection} />
        <div className="flex min-h-0 flex-1">
          <aside className="hidden w-[272px] shrink-0 border-r border-line bg-surface md:flex" aria-label="Sidopanel">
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
      <SettingsDialog section={settings} onSectionChange={setSettings} />
      {renameBot && <RenameBotDialog bot={renameBot} onClose={() => setRenameBot(null)} />}
      {deleteBot && <DeleteBotDialog bot={deleteBot} onClose={() => setDeleteBot(null)} />}
      <ProviderNotice userId={shell.me.id} />
    </ShellContext.Provider>
  );
}
