"use client";

import { pendingHref, type InboxItem, type Notification } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Bell, Settings } from "lucide-react";
import Link from "next/link";
import { Popover } from "radix-ui";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { formatWhen } from "@/lib/format";
import { markReadInCache, useNotifications, useUnreadCount } from "@/lib/proactive-queries";
import { qk, refresh, useBots, useInbox } from "@/lib/queries";
import { useShell } from "../shell/shell-context";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { useToast } from "../ui/toast";

/** Where a notification leads: the place in the app where you act on it. */
function hrefFor(n: Notification, primaryBotId: string | null, inbox: InboxItem[]): string {
  const bot = n.botId;
  switch (n.link?.type) {
    case "approval":
    case "suggestion":
    case "report_decision":
      return pendingHref(n.link, bot);
    case "routine":
    case "connector_trigger":
      return bot ? `/bot/${bot}?flik=automatik` : "/vantar";
    case "run":
      return bot ? `/bot/${bot}?flik=aktivitet&uppdrag=${n.link.id}` : "/vantar";
    case "connector":
      // The app's own page, where the account is signed in again.
      return `/kopplingar/${n.link.id}`;
    case "brief":
      return bot ? `/bot/${bot}` : primaryBotId ? `/bot/${primaryBotId}` : "/vantar";
    case "bot": {
      // Older decision notices only linked to the bot. Resolve a unique open card
      // from the same bot and time, never infer an action from notification text.
      if (n.kind === "suggestion" && bot && n.link.id === bot) {
        const ids = inbox.flatMap(i => i.kind === "report_decision" && i.botId === bot && i.decision.question === n.body &&
          Math.abs(Date.parse(n.createdAt) - Date.parse(i.createdAt)) < 60_000 ? [i.messageId] : []);
        if (ids.length === 1) return pendingHref({ type: "report_decision", id: ids[0]! }, bot);
      }
      return `/bot/${n.link.id}`;
    }
    case "improvement":
      // Proposals are decided in one place: Väntar på dig, filtered on the bot.
      return bot ? `/vantar?bot=${bot}` : "/vantar";
    case "browser_login":
      // The login card in the bot's thread (it scrolls into view there).
      return bot ? `/bot/${bot}?inloggning=${n.link.id}` : "/vantar";
    case undefined:
      return bot ? `/bot/${bot}` : "/vantar";
  }
}

function NotificationList({ onNavigate }: { onNavigate: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const list = useNotifications();
  const inbox = useInbox().data?.items ?? [];
  const bots = useBots();
  const primary = (bots.data ?? []).find((b) => b.isPrimary)?.id ?? null;
  const items = (list.data?.pages ?? []).flatMap((p) => p.notifications);
  const unread = items.some((n) => !n.read);

  const markRead = async (ids: string[] | null) => {
    try {
      await api.markNotificationsRead(ids ?? undefined);
      // The answer's count may already be older than a notification.created that came meanwhile.
      markReadInCache(qc, ids, null);
      void refresh(qc, { queryKey: qk.unreadCount, exact: true });
    } catch (err) {
      toast.error(err);
    }
  };

  if (list.isPending) return <Spinner className="m-4 size-4 text-text-3" label="Laddar notiser" />;
  if (list.error)
    return (
      <p role="alert" className="p-4 text-sm text-danger">
        {errorMessage(list.error)}
      </p>
    );
  return (
    <div className="flex min-h-0 flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
        <span className="text-[14px] font-semibold">Notiser</span>
        {unread && (
          <button
            type="button"
            className="text-[13px] font-medium text-accent-text hover:underline"
            onClick={() => void markRead(null)}
            data-testid="notifications-read-all"
          >
            Markera alla som lästa
          </button>
        )}
      </div>
      {items.length === 0 ? (
        <p className="px-3 py-6 text-center text-[13.5px] text-text-3">Inga notiser än.</p>
      ) : (
        <ul className="scroll-thin min-h-0 flex-1 divide-y divide-line overflow-y-auto" data-testid="notification-list">
          {items.map((n) => (
            <li key={n.id} data-testid="notification" data-kind={n.kind} data-read={n.read}>
              <Link
                href={hrefFor(n, primary, inbox)}
                onClick={() => {
                  if (!n.read) void markRead([n.id]);
                  onNavigate();
                }}
                className={`flex gap-2.5 px-3 py-2.5 hover:bg-surface-2 ${n.read ? "" : "bg-accent-soft/30"}`}
                data-testid="notification-link"
              >
                <span
                  className={`mt-1.5 size-2 shrink-0 rounded-full ${n.read ? "bg-transparent" : n.urgent ? "bg-attention" : "bg-accent"}`}
                  aria-hidden
                />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-[13.5px] font-medium" data-testid="notification-title">
                    {n.title}
                    {!n.read && <span className="sr-only"> (oläst)</span>}
                  </span>
                  {n.body && <span className="line-clamp-2 text-[13px] text-text-2">{n.body}</span>}
                  <span className="text-[12px] text-text-3">
                    {n.botName ? `${n.botName} · ` : ""}
                    {formatWhen(n.deliveredAt)}
                    {n.urgent ? " · Brådskande" : ""}
                  </span>
                </span>
              </Link>
            </li>
          ))}
          {list.hasNextPage && (
            <li className="p-2 text-center">
              <Button size="sm" variant="ghost" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
                Visa äldre
              </Button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

/** N-01: the bell in the sidebar with the unread count. */
export function NotificationBell({ onNavigate }: { onNavigate?: () => void }) {
  const [open, setOpen] = useState(false);
  const count = useUnreadCount();
  const shell = useShell();
  const n = count.data ?? 0;
  const close = () => {
    setOpen(false);
    onNavigate?.();
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={n > 0 ? `Notiser, ${n} olästa` : "Notiser"}
          title="Notiser"
          className="relative inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-text-2 hover:bg-surface-2 hover:text-text"
          data-testid="notification-bell"
        >
          <Bell className="size-4" aria-hidden />
          {n > 0 && (
            <span
              className="tabular absolute -top-0.5 -right-0.5 min-w-4 rounded-full bg-attention px-1 text-center text-[10px] leading-4 font-semibold text-white dark:text-[#1c1405]"
              data-testid="notification-count"
            >
              {n > 99 ? "99+" : n}
            </span>
          )}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          collisionPadding={8}
          className="z-50 flex max-h-[min(70dvh,520px)] w-[min(calc(100vw-16px),360px)] flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-pop"
          data-testid="notification-popover"
        >
          <NotificationList onNavigate={close} />
          <div className="border-t border-line px-3 py-2">
            <button
              type="button"
              className="inline-flex items-center gap-1.5 text-[13px] text-text-2 hover:text-text"
              onClick={() => {
                close();
                shell.openSettings("notifications");
              }}
              data-testid="notification-settings-link"
            >
              <Settings className="size-3.5" aria-hidden />
              Inställningar för notiser och brief
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
