"use client";

import type { Bot, BotPublic } from "@redaktionen/shared";
import { Pause, Star } from "lucide-react";
import Link from "next/link";
import { BOT_STATUS_LABELS } from "@/lib/labels";
import { BotAvatar } from "../ui/avatar";
import { BotContextMenu, BotDropdown } from "./bot-menu";
import { useThreadIntent } from "./use-thread-intent";

function StatusDot({ status }: { status: Bot["status"] }) {
  // Working shows on the figure itself: its body turns (BotAvatar working).
  if (status === "error") {
    return <span className="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-surface bg-danger" aria-hidden />;
  }
  return null;
}

/** One of your own bots in the sidebar. */
export function BotRow({ bot, active, movable, onNavigate }: { bot: Bot; active: boolean; movable?: boolean; onNavigate?: () => void }) {
  const intent = useThreadIntent(active ? undefined : bot.id, "bot");
  const unread = bot.unreadCount ?? 0;
  const needsYou = bot.status === "waiting";
  const needsSignIn = (bot.connectorsNeedingAuth?.length ?? 0) > 0;
  const stateText = [
    bot.isPrimary ? "huvudbot" : null,
    needsYou ? "behöver dig" : bot.status === "working" ? "arbetar" : bot.status === "error" ? "fel" : null,
    needsSignIn ? "en app behöver ny inloggning" : null,
    bot.paused ? "pausad" : null,
    unread > 0 ? `${unread} olästa` : null,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <BotContextMenu bot={bot}>
      <li
        className={`group relative flex items-center rounded-xl ${active ? "bg-accent-soft text-accent-text" : "hover:bg-surface-2"}`}
        data-testid="bot-row"
        data-bot-name={bot.name}
      >
        <Link
          {...intent}
          href={`/bot/${bot.id}`}
          onClick={onNavigate}
          draggable={movable ? false : undefined}
          data-drag-bot={movable ? bot.id : undefined}
          aria-current={active ? "page" : undefined}
          aria-label={stateText ? `${bot.name} (${stateText})` : bot.name}
          data-bot-link
          className={`flex min-w-0 flex-1 items-center gap-3 rounded-xl py-2 pr-1 pl-2 ${movable ? "select-none active:cursor-grabbing [&_img]:pointer-events-none" : ""}`}
        >
          <span className={movable ? "relative cursor-grab touch-none active:cursor-grabbing [-webkit-touch-callout:none]" : "relative"}
            data-drag-handle={movable || undefined} data-testid={movable ? "bot-drag-handle" : undefined}
            title={movable ? "Dra till en sektion" : undefined}>
            <BotAvatar avatar={bot.avatar} size={38} working={bot.status === "working"} />
            <StatusDot status={bot.status} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1">
              <span className={`truncate text-[15.5px] ${unread > 0 ? "font-semibold" : "font-medium"} ${active ? "text-accent-text" : "text-text"}`}>
                {bot.name}
              </span>
              {bot.isPrimary && <Star className="size-3 shrink-0 fill-current text-text-3" aria-hidden />}
              {bot.paused && <Pause className="size-3 shrink-0 text-text-3" aria-hidden />}
            </span>
            {needsYou ? (
              <span className="flex items-center gap-1 text-[13px] font-semibold text-attention" data-testid="needs-you">
                <span className="size-1.5 rounded-full bg-attention" aria-hidden />
                Behöver dig
              </span>
            ) : bot.status === "error" ? (
              <span className="block truncate text-[13px] text-danger">Något gick fel</span>
            ) : needsSignIn ? (
              <span className="flex items-center gap-1 text-[13px] font-semibold text-attention" data-testid="bot-needs-sign-in">
                <span className="size-1.5 rounded-full bg-attention" aria-hidden />
                App behöver inloggning
              </span>
            ) : bot.status === "working" ? (
              <span className="flex items-center gap-1.5 truncate text-[12.5px] font-medium text-ok" data-testid="bot-working">
                <span className="size-1.5 rounded-full bg-current" aria-hidden />
                Arbetar
              </span>
            ) : (
              bot.label && <span className="block truncate text-[13px] text-text-3">{bot.label}</span>
            )}
          </span>
          {unread > 0 && (
            <span
              className="tabular min-w-5 shrink-0 rounded-full bg-accent px-1.5 text-center text-[12px] leading-5 font-semibold text-on-accent"
              aria-hidden
              data-testid="unread-count"
            >
              {unread > 99 ? "99+" : unread}
            </span>
          )}
        </Link>
        <BotDropdown
          bot={bot}
          triggerClassName="mr-1 opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100 md:data-[state=open]:opacity-100"
        />
      </li>
    </BotContextMenu>
  );
}

/** A colleague's bot: public profile only. */
export function ColleagueBotRow({
  bot,
  active,
  onNavigate,
}: {
  bot: BotPublic;
  active: boolean;
  onNavigate?: () => void;
}) {
  return (
    <li data-testid="colleague-bot-row" data-bot-name={bot.name}>
      <Link
        href={`/bot/${bot.id}`}
        onClick={onNavigate}
        aria-current={active ? "page" : undefined}
        data-bot-link
        title={bot.area ?? undefined}
        className={`flex items-center gap-3 rounded-xl px-2 py-2 ${active ? "bg-accent-soft text-accent-text" : "hover:bg-surface-2"}`}
      >
        <span className="relative">
          <BotAvatar avatar={bot.avatar} size={32} working={bot.status === "working"} />
          <StatusDot status={bot.status} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14.5px] text-text">{bot.name}</span>
          <span className="block truncate text-[12.5px] text-text-3">
            {bot.ownerName}
            {bot.label ? ` · ${bot.label}` : ""}
          </span>
        </span>
        <span className="sr-only">Status: {BOT_STATUS_LABELS[bot.status]}</span>
      </Link>
    </li>
  );
}
