"use client";

import type { Bot, Group } from "@redaktionen/shared";
import Link from "next/link";
import { BotAvatar } from "../ui/avatar";
import { useThreadIntent } from "./use-thread-intent";

/** A group in the sidebar: the members' avatars, who is answering right now, and unread messages. */
export function GroupRow({ group, bots, active, onNavigate }: { group: Group; bots: Bot[]; active: boolean; onNavigate?: () => void }) {
  const unread = group.unreadCount;
  const intent = useThreadIntent(active ? undefined : group.id, "group");
  const speaking = group.activeBotId ? group.members.find((m) => m.botId === group.activeBotId)?.name : undefined;
  const avatars = group.members
    .slice(0, 3)
    .map((m) => bots.find((b) => b.id === m.botId))
    .filter((b) => b !== undefined);
  const stateText = [speaking ? `${speaking} svarar` : null, unread > 0 ? `${unread} olästa` : null].filter(Boolean).join(", ");

  return (
    <li
      className={`relative flex items-center rounded-xl ${active ? "bg-accent-soft text-accent-text" : "hover:bg-surface-2"}`}
      data-testid="group-row"
      data-group-name={group.name}
      data-group-id={group.id}
    >
      <Link
        {...intent}
        href={`/grupp/${group.id}`}
        onClick={onNavigate}
        aria-current={active ? "page" : undefined}
        aria-label={stateText ? `${group.name} (${stateText})` : group.name}
        data-bot-link
        className="flex min-w-0 flex-1 items-center gap-3 rounded-xl py-2 pr-2 pl-2"
      >
        {/* Two members' avatars, overlapping corner to corner. */}
        <span className="relative size-[38px] shrink-0" aria-hidden>
          {avatars.slice(0, 2).map((b, i) => (
            <span key={b.id} className={`absolute ${i === 0 ? "top-0 left-0" : "right-0 bottom-0"}`}>
              <BotAvatar avatar={b.avatar} size={25} className="rounded-lg ring-2 ring-surface" />
            </span>
          ))}
        </span>
        <span className="min-w-0 flex-1">
          <span className={`block truncate text-[15.5px] ${unread > 0 ? "font-semibold" : "font-medium"}`}>{group.name}</span>
          {speaking ? (
            <span className="flex items-center gap-1 text-[13px] text-accent-text" data-testid="group-speaking">
              <span className="pulse-dot size-1.5 rounded-full bg-accent" />
              <span className="truncate">{speaking} svarar …</span>
            </span>
          ) : (
            <span className="block truncate text-[13px] text-text-3">{group.members.length} bots</span>
          )}
        </span>
        {unread > 0 && (
          <span
            className="tabular min-w-5 shrink-0 rounded-full bg-accent px-1.5 text-center text-[12px] leading-5 font-semibold text-on-accent"
            aria-hidden
            data-testid="group-unread"
          >
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </Link>
    </li>
  );
}
