"use client";

import type { Bot, BrowserProfileStatus, Run } from "@redaktionen/shared";
import { CircleAlert, Hash, MessagesSquare, MonitorPlay, PanelRight, Search, UsersRound } from "lucide-react";
import { useBrowserStatus } from "@/lib/browser-queries";
import Link from "next/link";
import { Fragment } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { dmThreadId, slackThreadIdOf, useConnectors, useInbox, useMeId, useRuns } from "@/lib/queries";
import { formatWhen } from "@/lib/format";
import { RUN_STATUS_LABELS } from "@/lib/labels";
import { MenuButton } from "../shell/mobile-top-bar";
import { useShell } from "../shell/shell-context";
import { BotDropdown } from "../sidebar/bot-menu";
import { ApprovalCard } from "./approval-card";
import { BotAvatar } from "../ui/avatar";
import { IconButton } from "../ui/button";
import { Spinner } from "../ui/spinner";

/** Where the bot waits for its owner, from Väntar på dig (Bot.status counts every thread). */
type WaitingPlace =
  | { where: "dm" }
  | { where: "exchange"; exchangeId: string; askerName: string | null }
  | { where: "group"; groupId: string; groupName: string | null }
  | { where: "permission" }
  | { where: "slack" };

function useWaitingPlaces(bot: Bot): WaitingPlace[] | undefined {
  const inbox = useInbox();
  const meId = useMeId();
  const qc = useQueryClient();
  const runs = useRuns(bot.id);
  if (!inbox.data) return undefined;
  // The DM's own thread, as its loaded messages say: a card in another thread of the bot (not an
  // exchange or a group) is in one of its Slack conversations.
  const dm = dmThreadId(qc, bot.id);
  const places: WaitingPlace[] = [];
  for (const i of inbox.data.items) {
    if (i.kind === "approval" && i.approval.botId === bot.id) {
      const a = i.approval;
      if (a.exchangeId) {
        const askerName = i.asker ? (i.asker.ownerId === meId ? i.asker.botName : `${i.asker.botName} (${i.asker.ownerName}s bot)`) : null;
        places.push({ where: "exchange", exchangeId: a.exchangeId, askerName });
      } else if (a.groupId) {
        places.push({ where: "group", groupId: a.groupId, groupName: i.group?.name ?? null });
      } else if (
        a.slack ||
        slackThreadIdOf({ threadId: a.threadId, runId: a.runId }) ||
        runs.data?.some((r) => r.id === a.runId && r.slackThreadId) ||
        (dm !== null && a.threadId !== dm)
      ) {
        places.push({ where: "slack" });
      } else {
        places.push({ where: "dm" });
      }
    } else if (i.kind === "ask_permission" && i.exchange.target.botId === bot.id) {
      places.push({ where: "permission" });
    } else if (i.kind === "slack_request" && i.request.botId === bot.id) {
      places.push({ where: "slack" });
    }
  }
  return places;
}

function elsewhereText(place: Exclude<WaitingPlace, { where: "dm" }>): string {
  switch (place.where) {
    case "exchange":
      return place.askerName ? `Väntar på dig i en fråga från ${place.askerName}` : "Väntar på dig i en fråga från en annan bot";
    case "group":
      return place.groupName ? `Väntar på dig i gruppen ${place.groupName}` : "Väntar på dig i en grupp";
    case "permission":
      return "En kollegas bot väntar på ditt tillstånd";
    case "slack":
      return "Väntar på dig i Slack";
  }
}

/** The failure in one plain line: when it happened, and the explanation without the provider's raw answer (it is on the run). */
export function errorLine(bot: Pick<Bot, "errorMessage" | "errorAt">): string {
  const text = (bot.errorMessage ?? "").split(" Svar: ")[0]!.trim();
  const when = bot.errorAt ? `Misslyckades ${formatWhen(bot.errorAt)}` : "Senaste uppdraget misslyckades";
  return text ? `${when}: ${text}` : when;
}

function statusLine(
  bot: Bot,
  run: Run | undefined,
  places: WaitingPlace[] | undefined,
  browser: BrowserProfileStatus | undefined,
): { text: string; tone: "work" | "attention" | "error" | "muted" } | null {
  // You steer the browser this bot's task holds: its browser tools wait until you hand back.
  if (run && browser?.takeover && browser.holder?.botId === bot.id) return { text: "Pausad – du styr webbläsaren", tone: "attention" };
  // bot.status is the most recent truth for "needs you"; it counts cards in every thread, so
  // say "your approval" only for a card in this DM, and otherwise where it waits.
  const elsewhere = places?.find((p): p is Exclude<WaitingPlace, { where: "dm" }> => p.where !== "dm");
  if (bot.status === "waiting") {
    if (!places) return { text: "Väntar på dig", tone: "attention" };
    if (places.some((p) => p.where === "dm")) return { text: "Väntar på ditt godkännande", tone: "attention" };
    if (!run && elsewhere) return { text: elsewhereText(elsewhere), tone: "attention" };
  }
  if (run) {
    // Parked on another bot's answer (ask_bot): working, not waiting for you.
    if (run.waitingForExchangeId) return { text: run.statusLine ?? "Väntar på svar från en annan bot", tone: "work" };
    if (run.status === "waiting_approval") return { text: run.statusLine ?? "Väntar på ditt godkännande", tone: "attention" };
    if (run.status === "queued") return { text: "I kö", tone: "muted" };
    return { text: run.statusLine ?? RUN_STATUS_LABELS[run.status], tone: "work" };
  }
  if (bot.status === "waiting") return { text: "Väntar på dig", tone: "attention" };
  if (bot.status === "error") return { text: errorLine(bot), tone: "error" };
  if (bot.archived) return { text: "Arkiverad", tone: "muted" };
  if (bot.paused) return { text: "Pausad", tone: "muted" };
  if (bot.status === "working") return { text: "Arbetar", tone: "work" };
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
  const places = useWaitingPlaces(bot);
  const browser = useBrowserStatus(bot.browserEnabled);
  const line = statusLine(bot, activeRun, places, bot.browserEnabled ? browser.data : undefined);
  return (
    <>
    <header className="flex h-16 shrink-0 items-center gap-1 border-b border-line bg-surface/75 px-2 sm:px-4">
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
        <BotAvatar avatar={bot.avatar} size={32} working={bot.status === "working"} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className="truncate text-[15px] font-semibold" data-testid="chat-title">
              {bot.name}
            </span>
            {bot.label && <span className="hidden truncate text-[13.5px] text-text-3 sm:inline">{bot.label}</span>}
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
              <span className="flex items-center gap-1.5 text-text-2">
                <span aria-hidden className="size-1.5 rounded-full bg-ok" />Ledig
              </span>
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
      <BotDropdown bot={bot} triggerClassName="size-9" testId="chat-bot-menu" />
    </header>
    <SignInNeeded bot={bot} />
    {bot.browserEnabled && browser.data && <BrowserInUse bot={bot} browser={browser.data} />}
    <WaitingElsewhere bot={bot} places={places} />
    </>
  );
}

function hostOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).host || null;
  } catch {
    return null;
  }
}

/** The bot's task holds your browser: where it is, and the way to the live view (W-03). */
function BrowserInUse({ bot, browser }: { bot: Bot; browser: BrowserProfileStatus }) {
  if (browser.holder?.botId !== bot.id) return null;
  const host = hostOf(browser.url);
  return (
    <div
      role="status"
      data-testid="chat-browser-in-use"
      data-takeover={browser.takeover ? "true" : "false"}
      className="flex shrink-0 items-center gap-2 border-b border-line bg-surface-2 px-3 py-1.5 text-[13.5px] text-text-2 sm:px-4"
    >
      <MonitorPlay className="size-3.5 shrink-0 text-text-3" aria-hidden />
      <span className="min-w-0 flex-1 truncate">
        {browser.takeover
          ? `Du styr webbläsaren. ${bot.name} är pausad tills du lämnar tillbaka.`
          : `${bot.name} använder webbläsaren${host ? ` · ${host}` : ""}`}
      </span>
      <Link href="/webblasare" className="shrink-0 font-semibold text-accent-text underline-offset-2 hover:underline" data-testid="chat-open-live-view">
        {browser.takeover ? "Till live-vyn" : "Visa live"}
      </Link>
    </div>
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
      className="flex shrink-0 items-center gap-2 border-b border-attention-line/60 bg-attention-soft px-3 py-1.5 text-[13.5px] text-attention sm:px-4"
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
 * The cards this bot waits on in an exchange (it works for another bot): the same items and
 * ApprovalCard as Väntar på dig, so a decision in either place shows in both (approval.resolved
 * and inbox.updated keep the inbox current). Only the owner's own inbox holds them (S-12); a
 * card decided as someone's substitute is never shown in the bot's chat.
 */
function ExchangeApprovals({ bot, exchangeId }: { bot: Bot; exchangeId: string }) {
  const inbox = useInbox();
  const meId = useMeId();
  const qc = useQueryClient();
  if (!meId || bot.ownerId !== meId) return null;
  // A hand-over's run works in this DM, so its cards are in the transcript already: only the
  // cards of a run in the exchange's own thread (bot asks bot) are shown here.
  const dm = dmThreadId(qc, bot.id);
  const approvals = (inbox.data?.items ?? []).flatMap((i) =>
    i.kind === "approval" &&
    !i.substituteFor &&
    i.approval.botId === bot.id &&
    i.approval.exchangeId === exchangeId &&
    (dm === null || i.approval.threadId !== dm)
      ? [i.approval]
      : [],
  );
  if (approvals.length === 0) return null;
  return (
    <div
      className="scroll-thin flex max-h-[55dvh] shrink-0 flex-col gap-3 overflow-y-auto border-b border-attention-line/60 bg-attention-soft/40 px-3 py-3 sm:px-4"
      data-testid="chat-exchange-approvals"
      data-exchange-id={exchangeId}
    >
      {approvals.map((a) => (
        <div key={a.id} className="mx-auto w-full max-w-3xl">
          <ApprovalCard approval={a} />
        </div>
      ))}
    </div>
  );
}

/**
 * Cards in an exchange or a group (and colleagues' questions) are never in this DM: one line
 * per place points there. An exchange's cards are shown under its line, to decide here too.
 */
function WaitingElsewhere({ bot, places }: { bot: Bot; places: WaitingPlace[] | undefined }) {
  const elsewhere = (places ?? []).filter((p): p is Exclude<WaitingPlace, { where: "dm" }> => p.where !== "dm");
  // One line per place (several cards in one group are one place).
  const seen = new Set<string>();
  const unique = elsewhere.filter((p) => {
    const key = p.where === "exchange" ? `x-${p.exchangeId}` : p.where === "group" ? `g-${p.groupId}` : p.where;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return unique.map((p) => {
    const href = p.where === "exchange" ? `/fraga/${p.exchangeId}` : p.where === "group" ? `/grupp/${p.groupId}` : "/vantar";
    const text =
      p.where === "exchange"
        ? `${bot.name} arbetar åt ${p.askerName ?? "en annan bot"} och väntar på ditt godkännande.`
        : p.where === "group"
          ? `${bot.name} väntar på ditt godkännande i gruppen ${p.groupName ?? ""}.`.replace(" .", ".")
          : p.where === "slack"
            ? `${bot.name} väntar på ditt beslut i Slack.`
            : `En kollegas bot vill fråga ${bot.name} och väntar på ditt tillstånd.`;
    const linkText = p.where === "exchange" ? "Öppna frågan" : p.where === "group" ? "Öppna gruppen" : "Öppna Väntar på dig";
    return (
      <Fragment key={p.where === "exchange" ? p.exchangeId : p.where === "group" ? p.groupId : p.where}>
        <div
          role="status"
          data-testid={
            p.where === "exchange" ? "chat-exchange-waiting" : p.where === "group" ? "chat-group-waiting" : p.where === "slack" ? "chat-slack-waiting" : "chat-permission-waiting"
          }
          className="flex shrink-0 items-center gap-2 border-b border-attention-line/60 bg-attention-soft px-3 py-1.5 text-[13.5px] text-attention sm:px-4"
        >
          {p.where === "group" ? (
            <UsersRound className="size-3.5 shrink-0" aria-hidden />
          ) : p.where === "slack" ? (
            <Hash className="size-3.5 shrink-0" aria-hidden />
          ) : (
            <MessagesSquare className="size-3.5 shrink-0" aria-hidden />
          )}
          <span className="min-w-0 flex-1">{text}</span>
          <Link href={href} className="shrink-0 font-semibold underline-offset-2 hover:underline">
            {linkText}
          </Link>
        </div>
        {p.where === "exchange" && <ExchangeApprovals bot={bot} exchangeId={p.exchangeId} />}
      </Fragment>
    );
  });
}
