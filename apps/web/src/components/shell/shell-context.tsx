"use client";

import type { Bot, User } from "@redaktionen/shared";
import { createContext, useContext } from "react";

export type SettingsSection = "general" | "about" | "admin" | "connectors" | "outbox";

export type Shell = {
  me: User;
  openCreateBot: () => void;
  openCreateGroup: () => void;
  openSettings: (section?: SettingsSection) => void;
  openRename: (bot: Bot) => void;
  openDelete: (bot: Bot) => void;
  /** Phone/tablet: the sidebar drawer. */
  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
  /** The details panel next to the chat. */
  detailsOpen: boolean;
  setDetailsOpen: (open: boolean) => void;
};

export const ShellContext = createContext<Shell | null>(null);

export function useShell(): Shell {
  const ctx = useContext(ShellContext);
  if (!ctx) throw new Error("useShell outside AppShell");
  return ctx;
}
