"use client";

import type { Bot, User } from "@redaktionen/shared";
import { createContext, useContext, type RefObject } from "react";
import type { SectionDialogTarget } from "../sidebar/section-dialog";

export type SettingsSection =
  | "general"
  | "app"
  | "design"
  | "about"
  | "notifications"
  | "substitutes"
  | "vault"
  | "people"
  | "bots"
  | "usage"
  | "admin"
  | "connectors"
  | "outbox";

/** The tabs of a bot's details panel. */
export type DetailsTabId = "overview" | "automation" | "knowledge" | "settings" | "activity" | "slack";

export type Shell = {
  me: User;
  /** One-shot focus request from an explicit desktop sidebar navigation. */
  focusComposerFor: RefObject<string | null>;
  openCreateBot: () => void;
  openCreateGroup: () => void;
  openReleases: () => void;
  /** `preset` (Kopplingar only): a ready-made connector's key; the add form opens filled in from it. */
  openSettings: (section?: SettingsSection, preset?: string) => void;
  openRename: (bot: Bot) => void;
  openDelete: (bot: Bot) => void;
  /** Sections (the person's own headings for their bots): the dialog that names a new one or renames one. */
  openSectionDialog: (target: SectionDialogTarget) => void;
  /** Phone/tablet: the sidebar drawer. */
  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
  /** The details panel next to the chat. */
  detailsOpen: boolean;
  setDetailsOpen: (open: boolean) => void;
  detailsTab: DetailsTabId;
  setDetailsTab: (tab: DetailsTabId) => void;
  /** Opens the panel on a tab; `runId` shows that run first in Logg. */
  openDetails: (tab: DetailsTabId, runId?: string) => void;
  /** The run Logg shows first (a link from a routine's or trigger's history). */
  focusRunId: string | null;
};

export const ShellContext = createContext<Shell | null>(null);

export function useShell(): Shell {
  const ctx = useContext(ShellContext);
  if (!ctx) throw new Error("useShell outside AppShell");
  return ctx;
}
