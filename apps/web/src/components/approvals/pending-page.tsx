"use client";

import type { Bot, InboxItem } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, CalendarX, Inbox, MessagesSquare, Play, RefreshCw, UsersRound } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { formatWhen } from "@/lib/format";
import { upsertRoutine } from "@/lib/proactive-queries";
import { useBots, useInbox, useMeId } from "@/lib/queries";
import { SuggestionCard } from "../proactive/suggestion-card";
import { Button } from "../ui/button";
import { ErrorText } from "../ui/field";
import { ApprovalCard } from "../chat/approval-card";
import { LoginRequestCard } from "../browser/login-request-card";
import { AskPermissionCard } from "../exchanges/ask-permission-card";
import { MenuButton } from "../shell/mobile-top-bar";
import { BotAvatar } from "../ui/avatar";
import { Spinner } from "../ui/spinner";

function itemKey(item: InboxItem): string {
  switch (item.kind) {
    case "approval":
      return `a-${item.approval.id}`;
    case "ask_permission":
      return `x-${item.exchange.id}`;
    case "connector_auth":
      return `c-${item.connectorId}`;
    case "routine_paused":
      return `r-${item.routine.id}`;
    case "suggestion":
      return `s-${item.suggestion.id}`;
    case "browser_login":
      return `l-${item.login.id}`;
  }
}

/**
 * Above an approval: the bot, and where the card lives — its chat, the exchange view (with who
 * asked or handed over) or the group (by name).
 */
function ApprovalContext({ item, bot }: { item: Extract<InboxItem, { kind: "approval" }>; bot: Bot | undefined }) {
  const { approval, asker, group } = item;
  const meId = useMeId();
  const inExchange = approval.exchangeId !== null;
  const inGroup = approval.groupId !== null;
  const askerName = asker ? (asker.ownerId === meId ? asker.botName : `${asker.botName} (${asker.ownerName}s bot)`) : null;
  return (
    <Link
      href={inExchange ? `/fraga/${approval.exchangeId}` : inGroup ? `/grupp/${approval.groupId}` : `/bot/${approval.botId}`}
      className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-line px-4 py-2 text-[13px] hover:bg-surface-2"
      data-testid="inbox-item-link"
    >
      {bot && <BotAvatar avatar={bot.avatar} size={20} />}
      <span className="font-medium">{bot?.name ?? "Din bot"}</span>
      {inExchange && (
        <span className="inline-flex items-center gap-1 text-text-2" data-testid="inbox-asker">
          <MessagesSquare className="size-3.5" aria-hidden />
          {askerName ? `arbetar åt ${askerName}` : "arbetar åt en annan bot"}
        </span>
      )}
      {inGroup && (
        <span className="inline-flex items-center gap-1 text-text-2" data-testid="inbox-group">
          <UsersRound className="size-3.5" aria-hidden />
          {group ? `i gruppen ${group.name}` : "i en grupp"}
        </span>
      )}
      <span className="text-text-3">· {formatWhen(approval.createdAt)}</span>
      <span className="ml-auto text-accent-text">{inExchange ? "Öppna frågan" : inGroup ? "Öppna gruppen" : "Öppna chatten"}</span>
    </Link>
  );
}

function ConnectorAuthCard({ item, bots }: { item: Extract<InboxItem, { kind: "connector_auth" }>; bots: Bot[] }) {
  const names = item.botIds.map((id) => bots.find((b) => b.id === id)?.name).filter((n): n is string => !!n);
  return (
    <section
      className="flex flex-col gap-2 rounded-xl border border-attention-line bg-surface px-4 py-3.5"
      data-testid="inbox-connector-auth"
      data-connector-id={item.connectorId}
      aria-label={`${item.connectorName} behöver ny inloggning`}
    >
      <p className="flex items-center gap-2 text-[14px] font-semibold">
        <RefreshCw className="size-4 text-attention" aria-hidden />
        {item.connectorName} behöver loggas in igen
      </p>
      {item.statusMessage && <p className="text-[13px] text-text-2">{item.statusMessage}</p>}
      {names.length > 0 && (
        <p className="text-[12.5px] text-text-3">
          Används av {names.join(", ")}. Tills du loggar in kan {names.length > 1 ? "de" : "den"} inte använda appen.
        </p>
      )}
      <Link
        href={`/kopplingar#koppling-${item.connectorId}`}
        className="inline-flex h-9 items-center gap-1.5 self-start rounded-lg border border-attention-line bg-attention-soft px-3 text-[13px] font-medium text-attention hover:opacity-90"
      >
        Koppla om i Koppla appar
        <ArrowUpRight className="size-3.5" aria-hidden />
      </Link>
    </section>
  );
}

/** A routine paused after three failed runs in a row (R-05): resume it here or open it. */
function RoutinePausedCard({ item }: { item: Extract<InboxItem, { kind: "routine_paused" }> }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { routine } = item;
  const resume = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.resumeRoutine(routine.id);
      upsertRoutine(qc, res.routine);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      className="flex flex-col gap-2 rounded-xl border border-danger/40 bg-surface px-4 py-3.5"
      data-testid="inbox-routine-paused"
      data-routine-id={routine.id}
      aria-label={`Rutinen ${routine.name} pausades`}
    >
      <p className="flex items-center gap-2 text-[14px] font-semibold">
        <CalendarX className="size-4 text-danger" aria-hidden />
        Rutinen ”{routine.name}” pausades efter tre misslyckade körningar
      </p>
      <p className="text-[13px] text-text-2">
        {item.botName} · {routine.description}
      </p>
      {item.lastError && <p className="text-[13px] text-danger">Senaste felet: {item.lastError}</p>}
      <ErrorText error={error} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void resume()} data-testid="inbox-routine-resume">
          <Play className="size-3.5" aria-hidden />
          Återuppta
        </Button>
        <Link
          href={`/bot/${routine.botId}?flik=rutiner`}
          className="inline-flex h-7 items-center gap-1 rounded-lg px-2.5 text-[13px] font-medium text-accent-text hover:bg-surface-2"
        >
          Visa rutinen
          <ArrowUpRight className="size-3.5" aria-hidden />
        </Link>
      </div>
    </section>
  );
}

/**
 * Everything waiting for you (GET /inbox): approval cards (those in an exchange link to the
 * exchange view), questions from colleagues' bots, and apps that need a new sign-in.
 */
export function PendingPage() {
  const inbox = useInbox();
  const bots = useBots();
  const items = inbox.data?.items ?? [];
  const own = bots.data ?? [];
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-2 sm:px-4">
        <MenuButton />
        <Inbox className="hidden size-4 text-text-2 sm:block" aria-hidden />
        <h1 className="text-[15px] font-semibold">Väntar på dig</h1>
        <span className="tabular text-[13px] text-text-3">{items.length}</span>
      </header>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-4 px-3 py-5 sm:px-6" data-testid="pending-list">
          {inbox.isPending ? (
            <div className="flex justify-center py-8 text-text-3">
              <Spinner className="size-5" label="Laddar" />
            </div>
          ) : inbox.error ? (
            <p role="alert" className="text-sm text-danger">
              {errorMessage(inbox.error)}
            </p>
          ) : items.length === 0 ? (
            <div className="py-16 text-center">
              <p className="text-[15px] font-medium">Inget väntar på dig.</p>
              <p className="mt-1 text-[13px] text-text-3">
                Godkännanden, frågor från kollegors bots, förslag från dina bots, pausade rutiner, appar som behöver ny
                inloggning och bots som ber dig logga in hamnar här.
              </p>
            </div>
          ) : (
            items.map((item) => {
              const key = itemKey(item);
              if (item.kind === "approval") {
                return (
                  <ApprovalCard
                    key={key}
                    approval={item.approval}
                    context={<ApprovalContext item={item} bot={own.find((b) => b.id === item.approval.botId)} />}
                  />
                );
              }
              if (item.kind === "ask_permission") {
                const bot = own.find((b) => b.id === item.exchange.target.botId);
                return (
                  <AskPermissionCard
                    key={key}
                    exchange={item.exchange}
                    context={
                      <Link
                        href={item.exchange.kind === "handoff" ? `/bot/${item.exchange.target.botId}` : `/fraga/${item.exchange.id}`}
                        className="flex items-center gap-2 border-b border-line px-4 py-2 text-[13px] hover:bg-surface-2"
                        data-testid="inbox-item-link"
                      >
                        {bot && <BotAvatar avatar={bot.avatar} size={20} />}
                        <span className="font-medium">{item.exchange.target.botName}</span>
                        <span className="text-text-3">
                          · {item.exchange.kind === "handoff" ? "överlämning från en kollegas bot" : "fråga från en kollegas bot"}
                        </span>
                        <span className="ml-auto text-accent-text">
                          {item.exchange.kind === "handoff" ? "Öppna tråden" : "Öppna frågan"}
                        </span>
                      </Link>
                    }
                  />
                );
              }
              if (item.kind === "routine_paused") return <RoutinePausedCard key={key} item={item} />;
              if (item.kind === "browser_login") {
                const bot = own.find((b) => b.id === item.login.botId);
                return (
                  <LoginRequestCard
                    key={key}
                    login={item.login}
                    botName={item.botName}
                    context={
                      <Link
                        href={`/bot/${item.login.botId}?inloggning=${item.login.id}`}
                        className="flex items-center gap-2 border-b border-line px-4 py-2 text-[13px] hover:bg-surface-2"
                        data-testid="inbox-item-link"
                      >
                        {bot && <BotAvatar avatar={bot.avatar} size={20} />}
                        <span className="font-medium">{item.botName}</span>
                        <span className="text-text-3">· vill att du loggar in · {formatWhen(item.login.createdAt)}</span>
                        <span className="ml-auto text-accent-text">Öppna chatten</span>
                      </Link>
                    }
                  />
                );
              }
              if (item.kind === "suggestion") {
                const bot = own.find((b) => b.id === item.suggestion.botId);
                return (
                  <SuggestionCard
                    key={key}
                    suggestion={item.suggestion}
                    context={
                      <Link
                        href={`/bot/${item.suggestion.botId}?flik=forslag`}
                        className="flex items-center gap-2 border-b border-line px-4 py-2 text-[13px] hover:bg-surface-2"
                        data-testid="inbox-item-link"
                      >
                        {bot && <BotAvatar avatar={bot.avatar} size={20} />}
                        <span className="font-medium">{item.suggestion.botName}</span>
                        <span className="text-text-3">· förslag</span>
                        <span className="ml-auto text-accent-text">Alla förslag</span>
                      </Link>
                    }
                  />
                );
              }
              return <ConnectorAuthCard key={key} item={item} bots={own} />;
            })
          )}
        </div>
      </div>
    </div>
  );
}
