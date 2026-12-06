"use client";

import type { Bot, Run } from "@redaktionen/shared";
import { CircleAlert, MessagesSquare, PanelRight, Search } from "lucide-react";
import Link from "next/link";
import { useConnectors, useInbox } from "@/lib/queries";
import { RUN_STATUS_LABELS } from "@/lib/labels";
import { MenuButton } from "../shell/mobile-top-bar";
import { useShell } from "../shell/shell-context";
import { BotDropdown } from "../sidebar/bot-menu";
import { BotAvatar } from "../ui/avatar";
import { IconButton } from "../ui/button";
import { Spinner } from "../ui/spinner";

function statusLine(bot: Bot, run: Run | undefined): { text: string; tone: "work" | "attention" | "error" | "muted" } | null {
  // bot.status is the most recent truth for "needs you" (it also arrives on every reconnect).
  if (bot.status === "waiting") return { text: "Väntar på ditt godkännande", tone: "attention" };
  if (run) {
    // Parked on another bot's answer (ask_bot): working, not waiting for you.
    if (run.waitingForExchangeId) return { text: run.statusLine ?? "Väntar på svar från en annan bot", tone: "work" };
    if (run.status === "waiting_approval") return { text: run.statusLine ?? "Väntar på ditt godkännande", tone: "attention" };
    return { text: run.statusLine ?? RUN_STATUS_LABELS[run.status], tone: "work" };
  }
  if (bot.status === "error") return { text: bot.errorMessage ?? "Senaste uppdraget misslyckades", tone: "error" };
  if (bot.archived) return { text: "Arkiverad", tone: "muted" };
  if (bot.paused) return { text: "Pausad", tone: "muted" };
  return null;
}

export function ChatHeader({
  bot,
  activeRun,
  onToggleSearch,
  searchOpen,
}: {
  bot: Bot;
  activeRun: Run | undefined;
  onToggleSearch: () => void;
  searchOpen: boolean;
}) {
  const { detailsOpen, setDetailsOpen } = useShell();
  const line = statusLine(bot, activeRun);
  return (
    <>
    <header className="flex h-14 shrink-0 items-center gap-1 border-b border-line px-2 sm:px-3">
      <MenuButton />
      <button
        type="button"
        onClick={() => setDetailsOpen(!detailsOpen)}
        aria-expanded={detailsOpen}
        aria-controls="details-panel"
        aria-label={`${bot.name}: visa detaljer`}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-1.5 py-1 text-left hover:bg-surface-2"
        data-testid="chat-header"
      >
        <BotAvatar avatar={bot.avatar} size={32} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className="truncate text-[15px] font-semibold" data-testid="chat-title">
              {bot.name}
            </span>
            {bot.label && <span className="hidden truncate text-[13px] text-text-3 sm:inline">{bot.label}</span>}
          </span>
          {/* Fixed height so the header never shifts when the status line appears. */}
          <span className="flex h-4 items-center gap-1.5 text-xs" aria-live="polite" data-testid="status-line">
            {line ? (
              <>
                {line.tone === "work" && <Spinner className="size-3 text-accent" />}
                {line.tone === "attention" && <span className="size-1.5 rounded-full bg-attention" aria-hidden />}
                <span
                  className={`truncate ${
                    line.tone === "attention"
                      ? "font-medium text-attention"
                      : line.tone === "error"
                        ? "text-danger"
                        : line.tone === "work"
                          ? "text-text-2"
                          : "text-text-3"
                  }`}
                >
                  {line.text}
                </span>
              </>
            ) : (
              <span className="truncate text-text-3">Ledig</span>
            )}
          </span>
        </span>
      </button>
      <IconButton label="Sök i tråden" aria-pressed={searchOpen} onClick={onToggleSearch} data-testid="search-toggle">
        <Search className="size-4" aria-hidden />
      </IconButton>
      <span className="hidden sm:contents">
        <IconButton
          label={detailsOpen ? "Stäng detaljer" : "Visa detaljer"}
          aria-pressed={detailsOpen}
          onClick={() => setDetailsOpen(!detailsOpen)}
        >
          <PanelRight className="size-4" aria-hidden />
        </IconButton>
      </span>
      <BotDropdown bot={bot} triggerClassName="size-9" />
    </header>
    <SignInNeeded bot={bot} />
    <ExchangeApprovalWaiting bot={bot} />
    </>
  );
}

/** A connector this bot may use needs its owner to sign in again (Bot.connectorsNeedingAuth). */
function SignInNeeded({ bot }: { bot: Bot }) {
  const connectors = useConnectors();
  const ids = bot.connectorsNeedingAuth ?? [];
  if (ids.length === 0) return null;
  const names = ids.map((id) => connectors.data?.find((c) => c.id === id)?.name).filter((n): n is string => !!n);
  const what = names.length > 0 ? names.join(", ") : "En app";
  return (
    <div
      role="status"
      data-testid="chat-needs-sign-in"
      className="flex shrink-0 items-center gap-2 border-b border-attention-line/60 bg-attention-soft px-3 py-1.5 text-[13px] text-attention sm:px-4"
    >
      <CircleAlert className="size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">
        {what} behöver loggas in igen innan {bot.name} kan använda {names.length > 1 ? "dem" : "den"}.
      </span>
      <Link href="/kopplingar" className="shrink-0 font-semibold underline-offset-2 hover:underline">
        Koppla om
      </Link>
    </div>
  );
}

/**
 * The bot waits for your approval in an exchange (it answers another bot's question): the card
 * is in the exchange view and in Väntar på dig, never in this DM, so point there.
 */
function ExchangeApprovalWaiting({ bot }: { bot: Bot }) {
  const inbox = useInbox();
  const waiting = (inbox.data?.items ?? []).find(
    (i) => i.kind === "approval" && i.approval.botId === bot.id && i.approval.exchangeId !== null,
  );
  if (!waiting || waiting.kind !== "approval") return null;
  return (
    <div
      role="status"
      data-testid="chat-exchange-waiting"
      className="flex shrink-0 items-center gap-2 border-b border-attention-line/60 bg-attention-soft px-3 py-1.5 text-[13px] text-attention sm:px-4"
    >
      <MessagesSquare className="size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">{bot.name} svarar på en fråga från en annan bot och väntar på ditt godkännande.</span>
      <Link href={`/fraga/${waiting.approval.exchangeId}`} className="shrink-0 font-semibold underline-offset-2 hover:underline">
        Öppna frågan
      </Link>
    </div>
  );
}
