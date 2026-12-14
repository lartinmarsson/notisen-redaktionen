"use client";

import type { Bot } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter } from "next/navigation";
import { api } from "@/lib/api";
import { qk, upsertBot, useSections } from "@/lib/queries";
import { useShell } from "../shell/shell-context";
import { useToast } from "../ui/toast";

export type BotAction = {
  key: string;
  label: string;
  onSelect: () => void;
  danger?: boolean;
  separatorBefore?: boolean;
  /** The choice that is the current one (a tick in the menu). */
  checked?: boolean;
  /** A submenu: the row opens these instead of doing something itself. */
  children?: BotAction[];
};

/** The bot menu (right-click and "…"), shared by the sidebar rows and the chat header. */
export function useBotActions(bot: Bot): BotAction[] {
  const shell = useShell();
  const qc = useQueryClient();
  const toast = useToast();
  const router = useRouter();
  const pathname = usePathname();
  const sections = useSections().data ?? [];

  const run = (fn: () => Promise<unknown>, done?: string) => {
    fn()
      .then(() => {
        if (done) toast.info(done);
      })
      .catch((err: unknown) => toast.error(err))
      .finally(() => void qc.invalidateQueries({ queryKey: qk.bots }));
  };
  const patch = (body: Parameters<typeof api.updateBot>[1]) =>
    run(async () => upsertBot(qc, (await api.updateBot(bot.id, body)).bot));

  const actions: BotAction[] = [
    {
      key: "activity",
      label: "Aktivitet",
      onSelect: () => (pathname === `/bot/${bot.id}` ? shell.openDetails("activity") : router.push(`/bot/${bot.id}?flik=aktivitet`)),
    },
    { key: "rename", separatorBefore: true, label: "Byt namn och utseende", onSelect: () => shell.openRename(bot) },
    { key: "pin", label: bot.pinned ? "Lossa" : "Fäst", onSelect: () => patch({ pinned: !bot.pinned }) },
    { key: "hide", label: bot.hidden ? "Visa" : "Dölj", onSelect: () => patch({ hidden: !bot.hidden }) },
  ];
  // Sections: the person's own headings in the sidebar. Sorting only.
  actions.push({
    key: "section",
    label: "Flytta till sektion",
    onSelect: () => undefined,
    children: [
      ...sections.map((s) => ({
        key: s.id,
        label: s.name,
        checked: bot.sectionId === s.id,
        onSelect: () => patch({ sectionId: s.id }),
      })),
      ...(bot.sectionId && sections.some((s) => s.id === bot.sectionId)
        ? [{ key: "none", label: "Ingen sektion", separatorBefore: true, onSelect: () => patch({ sectionId: null }) }]
        : []),
      {
        key: "new",
        label: "Ny sektion …",
        separatorBefore: sections.length > 0,
        onSelect: () => shell.openSectionDialog({ create: true, botId: bot.id }),
      },
    ],
  });
  if (!bot.isPrimary) {
    actions.push({ key: "primary", label: "Gör till huvudbot", onSelect: () => patch({ isPrimary: true }) });
  }
  actions.push({
    key: "pause",
    label: bot.paused ? "Återuppta" : "Pausa",
    separatorBefore: true,
    onSelect: () =>
      run(() => (bot.paused ? api.resumeBot(bot.id) : api.pauseBot(bot.id)), bot.paused ? `${bot.name} är igång igen.` : `${bot.name} är pausad.`),
  });
  actions.push({
    key: "archive",
    label: bot.archived ? "Ta fram ur arkivet" : "Arkivera",
    onSelect: () =>
      run(async () => upsertBot(qc, (await (bot.archived ? api.unarchiveBot(bot.id) : api.archiveBot(bot.id))).bot)),
  });
  actions.push({ key: "delete", label: "Radera …", danger: true, onSelect: () => shell.openDelete(bot) });
  return actions;
}
