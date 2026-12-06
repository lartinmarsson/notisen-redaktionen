"use client";

import type { Bot, InboxItem } from "@redaktionen/shared";
import { ArrowUpRight, Inbox, MessagesSquare, RefreshCw, UsersRound } from "lucide-react";
import Link from "next/link";
import { errorMessage } from "@/lib/api";
import { formatWhen } from "@/lib/format";
import { useBots, useInbox, useMeId } from "@/lib/queries";
import { ApprovalCard } from "../chat/approval-card";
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
                Godkännanden, frågor från kollegors bots och appar som behöver ny inloggning hamnar här.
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
              return <ConnectorAuthCard key={key} item={item} bots={own} />;
            })
          )}
        </div>
      </div>
    </div>
  );
}
