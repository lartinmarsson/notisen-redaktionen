"use client";

import type { Bot } from "@redaktionen/shared";
import { ChevronLeft, ChevronRight, Inbox, Plus, StickyNote } from "lucide-react";
import Link from "next/link";
import { useParams, usePathname } from "next/navigation";
import { useState } from "react";
import { botIdInPath } from "@/lib/bot-path";
import { useBots, useColleagueBots, useGroups, useInbox, useSections } from "@/lib/queries";
import { useShell } from "../shell/shell-context";
import { Button, IconButton } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { StringerMark } from "../ui/stringer-mark";
import { AccountMenu } from "./account-menu";
import { NotificationBell } from "./notification-bell";
import { QuickSwitch } from "./quick-switch";
import { BotRow, ColleagueBotRow } from "./bot-row";
import { BotSections, CreateSectionArea } from "./bot-sections";
import { GroupRow } from "./group-row";

/** Arrow keys move between bot links (the lists are also plain tab stops). */
function onListKeyDown(e: React.KeyboardEvent<HTMLElement>) {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  const links = Array.from(e.currentTarget.querySelectorAll<HTMLAnchorElement>("a[data-bot-link]"));
  const i = links.findIndex((l) => l === document.activeElement);
  if (i === -1) return;
  e.preventDefault();
  links[(i + (e.key === "ArrowDown" ? 1 : -1) + links.length) % links.length]?.focus();
}

function ownOrder(a: Bot, b: Bot): number {
  if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  return 0;
}

function Section({
  title,
  count,
  defaultOpen,
  children,
  testId,
}: {
  title: string;
  count: number;
  defaultOpen: boolean;
  children: React.ReactNode;
  testId: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="mt-4" data-testid={testId}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-1 rounded-md px-2 py-1 text-[12px] font-semibold tracking-wide text-text-3 uppercase hover:text-text-2"
      >
        <ChevronRight className={`size-3.5 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
        {title}
        <span className="tabular ml-auto font-medium normal-case">{count}</span>
      </button>
      {open && children}
    </section>
  );
}

export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const shell = useShell();
  const params = useParams<{ id?: string }>();
  const pathname = usePathname();
  const bots = useBots();
  const colleagues = useColleagueBots();
  const inbox = useInbox();
  // /bot/[id] and /grupp/[id] share the param name.
  const inGroup = pathname.startsWith("/grupp/");
  const activeId = botIdInPath(pathname);
  const groupId = inGroup ? (params.id ?? null) : null;
  const groups = useGroups();
  const activeGroups = (groups.data ?? []).filter((g) => !g.archived);
  const archivedGroups = (groups.data ?? []).filter((g) => g.archived);

  const all = (bots.data ?? []).slice().sort(ownOrder);
  const visible = all.filter((b) => !b.hidden && !b.archived);
  const hidden = all.filter((b) => b.hidden && !b.archived);
  const archived = all.filter((b) => b.archived);
  // Sections: the person's own headings. A bot in none (or in one that is gone) is listed first, without a heading.
  const sections = useSections().data ?? [];
  // Follows inbox.updated: approvals, colleagues' questions and apps needing a new sign-in.
  const pendingCount = inbox.data?.count ?? 0;

  return (
    <div className="@container flex h-full w-full flex-col">
      <div className="grid shrink-0 grid-cols-[auto_auto_auto_1fr] items-center gap-x-0.5 px-2 pt-3 pb-2 @min-[300px]:gap-x-1 @min-[300px]:px-4">
        {onNavigate ? (
          <button type="button" aria-label="Stäng sidopanel" onClick={onNavigate}
            className="-my-2 -ml-2 flex min-h-11 items-center gap-1.5 rounded-lg text-[19px] font-bold tracking-[-0.045em]">
            <ChevronLeft className="size-4 text-text-2" aria-hidden />
            <StringerMark />
            Stringer
          </button>
        ) : (
          <span className="flex items-center gap-2 pl-1 text-[19px] font-bold tracking-[-0.045em]">
            <StringerMark />
            Stringer
          </span>
        )}
        <QuickSwitch onNavigate={onNavigate} />
        <NotificationBell onNavigate={onNavigate} />
        <Button size="sm" variant="secondary" className="justify-self-end @max-[300px]:px-1.5 @max-[268px]:size-8" aria-label="Ny bot" title="Ny bot" onClick={shell.openCreateBot} data-testid="new-bot">
          <Plus className="size-3.5" aria-hidden />
          <span className="@max-[268px]:hidden">Ny bot</span>
        </Button>
      </div>

      {/* Keep absolutely positioned status labels (sr-only) inside the scrolling list. */}
      <nav className="scroll-thin relative flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-y-contain px-2 pb-3 lg:px-3" aria-label="Bots" onKeyDown={onListKeyDown}>
        <div className="flex shrink-0 items-center gap-1 border-b border-line pb-2 text-[13px] font-medium whitespace-nowrap @max-[300px]:text-[12px]">
          <Link
            href="/anslagstavla"
            onClick={onNavigate}
            aria-current={pathname.startsWith("/anslagstavla") ? "page" : undefined}
            data-testid="board-link"
            title="Anslagstavla"
            className="flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-lg text-text-2 hover:bg-surface-2 hover:text-text aria-[current=page]:bg-accent-soft aria-[current=page]:text-accent-text"
          >
            <StickyNote className="size-4 shrink-0" aria-hidden />
            <span className="@max-[260px]:sr-only">Anslagstavla</span>
          </Link>
          <Link
            href="/vantar"
            onClick={onNavigate}
            aria-current={pathname === "/vantar" ? "page" : undefined}
            data-testid="pending-link"
            title="Väntar på dig"
            className="flex min-h-10 flex-[1.2] items-center justify-center gap-1.5 rounded-lg text-text-2 hover:bg-surface-2 hover:text-text aria-[current=page]:bg-accent-soft aria-[current=page]:text-accent-text"
          >
            <Inbox className="size-4 shrink-0" aria-hidden />
            <span className="@max-[260px]:sr-only">Väntar på dig</span>
            <span
              data-testid="pending-count"
              aria-label={`${pendingCount} väntar`}
              className={`tabular min-w-5 shrink-0 rounded-full px-1 text-center text-[11px] leading-5 font-semibold ${
                pendingCount > 0 ? "bg-attention text-white dark:text-[#1c1405]" : "bg-surface-3 text-text-2"
              }`}
            >
              {pendingCount}
            </span>
          </Link>
        </div>

        <CreateSectionArea testId="own-bots-area" className="pt-2">
          {bots.isPending ? (
            <div className="px-2 py-3 text-text-3">
              <Spinner label="Laddar bots" />
            </div>
          ) : bots.error ? (
            <p role="alert" className="px-2 text-[13.5px] text-danger">Kunde inte ladda dina bots.</p>
          ) : (
            <BotSections sections={sections} bots={visible} activeId={activeId} onNavigate={onNavigate} />
          )}
        </CreateSectionArea>

        <div className="mt-4 flex items-center justify-between pr-1 pl-2">
          <h2 className="text-[12px] font-semibold tracking-wide text-text-3 uppercase">Grupper</h2>
          <IconButton size="sm" label="Ny grupp" onClick={shell.openCreateGroup} data-testid="new-group">
            <Plus className="size-3.5" aria-hidden />
          </IconButton>
        </div>
        {groups.isPending ? null : groups.error ? (
          <p role="alert" className="px-2 text-[13.5px] text-danger">
            Kunde inte ladda dina grupper.
          </p>
        ) : (
          <ul className="flex flex-col gap-px" data-testid="groups">
            {activeGroups.map((g) => (
              <GroupRow key={g.id} group={g} bots={all} active={g.id === groupId} onNavigate={onNavigate} />
            ))}
            {activeGroups.length === 0 && (
              <li className="px-2 py-1.5 text-[13px] text-text-3">
                <button type="button" onClick={shell.openCreateGroup} className="text-left hover:text-text-2">
                  Samla flera bots i en tråd …
                </button>
              </li>
            )}
          </ul>
        )}
        {archivedGroups.length > 0 && (
          <Section
            title="Arkiverade grupper"
            count={archivedGroups.length}
            defaultOpen={archivedGroups.some((g) => g.id === groupId)}
            testId="archived-groups"
          >
            <ul className="flex flex-col gap-px">
              {archivedGroups.map((g) => (
                <GroupRow key={g.id} group={g} bots={all} active={g.id === groupId} onNavigate={onNavigate} />
              ))}
            </ul>
          </Section>
        )}

        {hidden.length > 0 && (
          <Section title="Dolda bots" count={hidden.length} defaultOpen={hidden.some((b) => b.id === activeId)} testId="hidden-bots">
            <ul className="flex flex-col gap-px">
              {hidden.map((b) => (
                <BotRow key={b.id} bot={b} active={b.id === activeId} onNavigate={onNavigate} />
              ))}
            </ul>
          </Section>
        )}

        {archived.length > 0 && (
          <Section title="Arkiverade" count={archived.length} defaultOpen={archived.some((b) => b.id === activeId)} testId="archived-bots">
            <ul className="flex flex-col gap-px">
              {archived.map((b) => (
                <BotRow key={b.id} bot={b} active={b.id === activeId} onNavigate={onNavigate} />
              ))}
            </ul>
          </Section>
        )}

        {(colleagues.data?.length ?? 0) > 0 && (
          <Section title="Kollegors bots" count={colleagues.data!.length} defaultOpen testId="colleague-bots">
            <ul className="flex flex-col gap-px">
              {colleagues.data!.map((b) => (
                <ColleagueBotRow key={b.id} bot={b} active={b.id === activeId} onNavigate={onNavigate} />
              ))}
            </ul>
          </Section>
        )}
        {/* The empty part of the menu: right-click here too gives Skapa sektion. */}
        <CreateSectionArea className="min-h-10 flex-1" testId="sidebar-empty-area" />
      </nav>

      <AccountMenu onNavigate={onNavigate} />
    </div>
  );
}
