"use client";

import type { Bot } from "@redaktionen/shared";
import { ChevronRight, Inbox, Plug, Plus } from "lucide-react";
import Link from "next/link";
import { useParams, usePathname } from "next/navigation";
import { useState } from "react";
import { useBots, useColleagueBots, useConnectors, useInbox } from "@/lib/queries";
import { useShell } from "../shell/shell-context";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { AccountMenu } from "./account-menu";
import { BotRow, ColleagueBotRow } from "./bot-row";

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
        className="flex w-full items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-semibold tracking-wide text-text-3 uppercase hover:text-text-2"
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
  const connectors = useConnectors();
  const needsSignIn = (connectors.data ?? []).filter((c) => c.status === "needs_auth").length;
  const activeId = params.id ?? null;

  const all = (bots.data ?? []).slice().sort(ownOrder);
  const visible = all.filter((b) => !b.hidden && !b.archived);
  const hidden = all.filter((b) => b.hidden && !b.archived);
  const archived = all.filter((b) => b.archived);
  // Follows inbox.updated: approvals, colleagues' questions and apps needing a new sign-in.
  const pendingCount = inbox.data?.count ?? 0;

  return (
    <div className="flex h-full w-full flex-col">
      <div className="flex items-center justify-between gap-2 px-3 pt-3 pb-2">
        <span className="pl-1 text-[15px] font-semibold tracking-tight">Redaktionen</span>
        <Button size="sm" variant="secondary" onClick={shell.openCreateBot} data-testid="new-bot">
          <Plus className="size-3.5" aria-hidden />
          Ny bot
        </Button>
      </div>

      <nav className="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 pb-3" aria-label="Bots" onKeyDown={onListKeyDown}>
        <Link
          href="/vantar"
          onClick={onNavigate}
          aria-current={pathname === "/vantar" ? "page" : undefined}
          data-testid="pending-link"
          className={`mb-3 flex items-center gap-2.5 rounded-lg px-2 py-2 text-[13.5px] font-medium ${
            pathname === "/vantar" ? "bg-surface-3" : "hover:bg-surface-2"
          }`}
        >
          <Inbox className="size-4 text-text-2" aria-hidden />
          Väntar på dig
          <span
            data-testid="pending-count"
            aria-label={`${pendingCount} väntar`}
            className={`tabular ml-auto min-w-5 rounded-full px-1.5 text-center text-[11px] leading-5 font-semibold ${
              pendingCount > 0 ? "bg-attention text-white dark:text-[#1c1405]" : "text-text-3"
            }`}
          >
            {pendingCount}
          </span>
        </Link>

        <Link
          href="/kopplingar"
          onClick={onNavigate}
          aria-current={pathname === "/kopplingar" ? "page" : undefined}
          data-testid="connectors-link"
          className={`-mt-2 mb-3 flex items-center gap-2.5 rounded-lg px-2 py-2 text-[13.5px] font-medium ${
            pathname === "/kopplingar" ? "bg-surface-3" : "hover:bg-surface-2"
          }`}
        >
          <Plug className="size-4 text-text-2" aria-hidden />
          Koppla appar
          {needsSignIn > 0 && (
            <span
              className="ml-auto flex items-center gap-1 text-xs font-semibold text-attention"
              data-testid="connectors-needs-auth"
            >
              <span className="size-1.5 rounded-full bg-attention" aria-hidden />
              {needsSignIn === 1 ? "Behöver inloggning" : `${needsSignIn} behöver inloggning`}
            </span>
          )}
        </Link>

        <h2 className="px-2 pb-1 text-[11.5px] font-semibold tracking-wide text-text-3 uppercase">Mina bots</h2>
        {bots.isPending ? (
          <div className="px-2 py-3 text-text-3">
            <Spinner label="Laddar bots" />
          </div>
        ) : bots.error ? (
          <p role="alert" className="px-2 text-[13px] text-danger">
            Kunde inte ladda dina bots.
          </p>
        ) : (
          <ul className="flex flex-col gap-px" data-testid="own-bots">
            {visible.map((b) => (
              <BotRow key={b.id} bot={b} active={b.id === activeId} onNavigate={onNavigate} />
            ))}
            {visible.length === 0 && <li className="px-2 py-2 text-[13px] text-text-3">Inga synliga bots.</li>}
          </ul>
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
      </nav>

      <AccountMenu />
    </div>
  );
}
