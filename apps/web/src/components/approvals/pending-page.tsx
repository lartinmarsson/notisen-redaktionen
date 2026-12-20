"use client";

import { IdSchema, type Bot, type InboxItem } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, CalendarX, Check, ClipboardCheck, ChevronRight, Hash, Inbox, MessagesSquare, Play, RefreshCw, UserRoundCheck, UsersRound, Wrench, X } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { formatWhen } from "@/lib/format";
import { upsertRoutine, useBotSuggestions, useSuggestion } from "@/lib/proactive-queries";
import { SUGGESTION_STATUS_LABELS } from "@/lib/labels";
import { useBots, useInbox, useMeId } from "@/lib/queries";
import { SuggestionCard } from "../proactive/suggestion-card";
import { ImprovementCard, OutsideNote } from "../improvement/improvement-card";
import { clearKeptDecided, upsertToolWish, useKeptDecided } from "@/lib/improvement-queries";
import { Button } from "../ui/button";
import { ErrorText } from "../ui/field";
import { ApprovalCard } from "../chat/approval-card";
import { Markdown } from "../chat/markdown";
import { ReportDecisionCard } from "../chat/report-decision-card";
import { SlackRequestCard } from "../slack/slack-request-card";
import { slackConversationHref, slackOrigin } from "../slack/slack-parts";
import { LoginRequestCard } from "../browser/login-request-card";
import { AskPermissionCard } from "../exchanges/ask-permission-card";
import { ConnectorTriggerPausedCard } from "../proactive/connector-trigger-parts";
import { MenuButton } from "../shell/mobile-top-bar";
import { BotAvatar } from "../ui/avatar";
import { Spinner } from "../ui/spinner";

function itemKey(item: InboxItem): string {
  switch (item.kind) {
    case "report_decision":
      return `d-${item.messageId}`;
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
    case "improvement":
      return `i-${item.proposal.id}`;
    case "tool_wish":
      return `w-${item.wish.id}`;
    case "slack_request":
      return `k-${item.request.id}`;
    case "trigger_paused":
      return `t-${item.trigger.id}`;
    case "task_review":
      return `b-${item.post.id}`;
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
  const slack = slackOrigin(approval);
  const askerName = asker ? (asker.ownerId === meId ? asker.botName : `${asker.botName} (${asker.ownerName}s bot)`) : null;
  return (
    <Link
      href={
        slack
          ? slackConversationHref(approval.botId, slack.slackThreadId)
          : inExchange
            ? `/fraga/${approval.exchangeId}`
            : inGroup
              ? `/grupp/${approval.groupId}`
              : `/bot/${approval.botId}`
      }
      className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-line px-4 py-2 text-[13.5px] hover:bg-surface-2"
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
      {slack && (
        <span className="inline-flex items-center gap-1 text-text-2" data-testid="inbox-slack">
          <Hash className="size-3.5" aria-hidden />
          Från Slack · {slack.place}
        </span>
      )}
      <span className="text-text-3">· {formatWhen(approval.createdAt)}</span>
      <span className="ml-auto text-accent-text">{slack ? "Öppna samtalet" : inExchange ? "Öppna frågan" : inGroup ? "Öppna gruppen" : "Öppna chatten"}</span>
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
      <p className="flex items-center gap-2 text-[14.5px] font-semibold">
        <RefreshCw className="size-4 text-attention" aria-hidden />
        {item.connectorName} behöver loggas in igen
      </p>
      {item.statusMessage && <p className="text-[13.5px] text-text-2">{item.statusMessage}</p>}
      {names.length > 0 && (
        <p className="text-[13px] text-text-3">
          Används av {names.join(", ")}. Tills du loggar in kan {names.length > 1 ? "de" : "den"} inte använda appen.
        </p>
      )}
      <Link
        href={`/kopplingar/${item.connectorId}`}
        className="inline-flex h-9 items-center gap-1.5 self-start rounded-lg border border-attention-line bg-attention-soft px-3 text-[13.5px] font-medium text-attention hover:opacity-90"
      >
        Koppla om under Appar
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
      className="flex flex-col gap-2 rounded-xl border border-attention-line bg-surface px-4 py-3.5"
      data-testid="inbox-routine-paused"
      data-routine-id={routine.id}
      aria-label={`Rutinen ${routine.name} pausades`}
    >
      <p className="flex items-center gap-2 text-[14.5px] font-semibold">
        <CalendarX className="size-4 text-attention" aria-hidden />
        Rutinen ”{routine.name}” pausades efter tre misslyckade körningar
      </p>
      <p className="text-[13.5px] text-text-2">
        {item.botName} · {routine.description}
      </p>
      {item.lastError && <p className="text-[13.5px] text-text-2">Senaste felet: {item.lastError}</p>}
      <ErrorText error={error} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void resume()} data-testid="inbox-routine-resume">
          <Play className="size-3.5" aria-hidden />
          Återuppta
        </Button>
        <Link
          href={`/bot/${routine.botId}?flik=automatik`}
          className="inline-flex h-7 items-center gap-1 rounded-lg px-2.5 text-[13.5px] font-medium text-accent-text hover:bg-surface-2"
        >
          Visa rutinen
          <ArrowUpRight className="size-3.5" aria-hidden />
        </Link>
      </div>
    </section>
  );
}

/** A task ("ärende") you created waits for your check; you decide on the task's page. */
function TaskReviewCard({ item }: { item: Extract<InboxItem, { kind: "task_review" }> }) {
  const { post } = item;
  const task = post.task;
  return (
    <section
      className="flex flex-col gap-2 rounded-xl border border-line bg-surface px-4 py-3.5"
      data-testid="inbox-task-review"
      data-post-id={post.id}
      aria-label={`Ärende ${task ? `#${task.number} ` : ""}väntar på din kontroll`}
    >
      <p className="flex items-center gap-2 text-[14.5px] font-semibold [overflow-wrap:anywhere]">
        <ClipboardCheck className="size-4 text-accent-text" aria-hidden />
        {task ? `#${task.number} ` : ""}
        {post.title}
      </p>
      <p className="text-[13.5px] text-text-2">
        {post.takenBy?.botName ?? "Boten"} har lämnat in ärendet och väntar på din kontroll.
      </p>
      {task && (
        <p className="line-clamp-2 text-[13.5px] text-text-2">
          <span className="font-medium text-text">Klart när:</span> {task.expected}
        </p>
      )}
      {task?.evidence && (
        <p className="line-clamp-3 text-[13.5px] text-text-2">
          <span className="font-medium text-text">Bevis:</span> {task.evidence}
        </p>
      )}
      <Link
        href={`/anslagstavla/${post.id}`}
        className="inline-flex h-7 items-center gap-1 self-start rounded-lg px-2.5 text-[13.5px] font-medium text-accent-text hover:bg-surface-2"
        data-testid="inbox-task-open"
      >
        Kontrollera ärendet
        <ArrowUpRight className="size-3.5" aria-hidden />
      </Link>
    </section>
  );
}

/** For admins: a person accepted a bot's förslag about a missing tool (önskat verktyg). */
function ToolWishCard({ item }: { item: Extract<InboxItem, { kind: "tool_wish" }> }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { wish } = item;
  const done = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.admin.toolWishDone(wish.id);
      upsertToolWish(qc, res.wish);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      className="flex flex-col gap-2 rounded-xl border border-line bg-surface px-4 py-3.5"
      data-testid="inbox-tool-wish"
      data-wish-id={wish.id}
      aria-label={`Önskat verktyg: ${wish.tool}`}
    >
      <p className="flex items-center gap-2 text-[14.5px] font-semibold">
        <Wrench className="size-4 text-accent-text" aria-hidden />
        Önskat verktyg: {wish.tool}
      </p>
      <p className="text-[13.5px] text-text-2 [overflow-wrap:anywhere]">{wish.why}</p>
      <p className="text-[13px] text-text-3">
        {wish.botName} ({wish.ownerName}s bot) · {formatWhen(wish.createdAt)}
      </p>
      <ErrorText error={error} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void done()} data-testid="inbox-tool-wish-done">
          <Check className="size-3.5" aria-hidden />
          Klar
        </Button>
        <Link
          href="/?installningar=admin"
          className="inline-flex h-7 items-center gap-1 rounded-lg px-2.5 text-[13.5px] font-medium text-accent-text hover:bg-surface-2"
        >
          Alla önskade verktyg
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
type Section = "decide" | "fix" | "suggest";

const SECTIONS: { id: Section; title: string }[] = [
  { id: "decide", title: "Behöver ditt beslut" },
  { id: "fix", title: "Att åtgärda" },
  { id: "suggest", title: "Förslag" },
];

function sectionOf(item: InboxItem): Section {
  switch (item.kind) {
    case "approval":
    case "ask_permission":
    case "browser_login":
    case "slack_request":
    case "task_review":
    case "report_decision":
      return "decide";
    case "routine_paused":
    case "trigger_paused":
    case "connector_auth":
    case "tool_wish":
      return "fix";
    case "suggestion":
    case "improvement":
      return "suggest";
  }
}

/** The bot an item belongs to (for grouping); null when it is not one bot's. */
function botOf(item: InboxItem): string | null {
  switch (item.kind) {
    case "report_decision":
      return item.botId;
    case "approval":
      // A colleague's card you decide as their substitute is not one of your bots'.
      return item.substituteFor ? null : item.approval.botId;
    case "ask_permission":
      return item.exchange.target.botId;
    case "browser_login":
      return item.login.botId;
    case "routine_paused":
      return item.routine.botId;
    case "trigger_paused":
      return item.trigger.botId;
    case "suggestion":
      return item.suggestion.botId;
    case "improvement":
      return item.proposal.botId;
    case "slack_request":
      return item.request.botId;
    case "tool_wish":
    case "connector_auth":
    case "task_review":
      return null;
  }
}

const KIND_PLURAL: Record<InboxItem["kind"], string> = {
  report_decision: "beslut",
  approval: "godkännanden",
  ask_permission: "frågor från kollegors bots",
  browser_login: "inloggningar",
  routine_paused: "pausade rutiner",
  trigger_paused: "pausade bevakningar",
  suggestion: "förslag",
  connector_auth: "appar",
  improvement: "förbättringsförslag",
  tool_wish: "önskade verktyg",
  slack_request: "frågor i Slack",
  task_review: "ärenden att kontrollera",
};

/** From this many items of one kind from one bot, they collapse into one group that opens. */
const COLLAPSE_AT = 3;

type Entry = { type: "item"; item: InboxItem } | { type: "group"; key: string; kind: InboxItem["kind"]; botId: string; items: InboxItem[] };

function entriesOf(items: InboxItem[]): Entry[] {
  const counts = new Map<string, number>();
  for (const it of items) {
    const b = botOf(it);
    if (b) counts.set(`${it.kind}:${b}`, (counts.get(`${it.kind}:${b}`) ?? 0) + 1);
  }
  const out: Entry[] = [];
  const groups = new Map<string, Extract<Entry, { type: "group" }>>();
  for (const it of items) {
    const b = botOf(it);
    const k = b ? `${it.kind}:${b}` : null;
    // Keep decision buttons visible and an open free-text answer mounted as the count changes.
    if (it.kind !== "report_decision" && k && b && (counts.get(k) ?? 0) >= COLLAPSE_AT) {
      const g = groups.get(k);
      if (g) g.items.push(it);
      else {
        const ng = { type: "group" as const, key: k, kind: it.kind, botId: b, items: [it] };
        groups.set(k, ng);
        out.push(ng);
      }
    } else out.push({ type: "item", item: it });
  }
  return out;
}

/**
 * Förslag of one reflection share whether its material held outside content: when two or more of
 * them are open here with the mark, the note is said once, above the first of them.
 */
type SharedNotes = Map<string, { firstId: string; note: string | null }>;
function sharedOutsideNotes(items: InboxItem[]): SharedNotes {
  const byReflection = new Map<string, { firstId: string; note: string | null; count: number }>();
  for (const it of items) {
    if (it.kind !== "improvement" || it.proposal.status !== "open" || !it.proposal.fromOutsideContent || !it.proposal.reflectionId) continue;
    const r = byReflection.get(it.proposal.reflectionId);
    if (r) r.count++;
    else byReflection.set(it.proposal.reflectionId, { firstId: it.proposal.id, note: it.proposal.outsideContentNote, count: 1 });
  }
  const out: SharedNotes = new Map();
  for (const [id, r] of byReflection) if (r.count >= 2) out.set(id, { firstId: r.firstId, note: r.note });
  return out;
}

function ItemCard({ item, own, shared }: { item: InboxItem; own: Bot[]; shared: SharedNotes }) {
  const key = itemKey(item);
  if (item.kind === "report_decision") {
    const bot = own.find(b => b.id === item.botId);
    return (
      <article className="min-w-0 rounded-2xl border border-line bg-surface [overflow-wrap:anywhere]" data-testid="inbox-report-decision">
        <Link
          href={`/bot/${item.botId}?meddelande=${item.messageId}`}
          className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-t-2xl border-b border-line px-4 py-2 text-[13.5px] hover:bg-surface-2"
        >
          {bot && <BotAvatar avatar={bot.avatar} size={20} />}
          <span className="font-medium">{bot?.name ?? "Din bot"}</span>
          <span className="text-text-3">{formatWhen(item.createdAt)}</span>
          <span className="ml-auto text-accent-text">Visa i chatten</span>
        </Link>
        <div className="px-4 py-3 text-[14.5px]">
          <Markdown text={item.text} compactUrls />
          <ReportDecisionCard botId={item.botId} messageId={item.messageId} decision={item.decision} inInbox />
        </div>
      </article>
    );
  }
  if (item.kind === "approval" && item.substituteFor) {
    const sf = item.substituteFor;
    return (
      <ApprovalCard
        key={key}
        approval={item.approval}
        substituteFor={sf}
        context={
          <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-line px-4 py-2 text-[13.5px]" data-testid="inbox-substitute-for">
            <UserRoundCheck className="size-3.5 text-text-3" aria-hidden />
            <span className="font-medium">{sf.botName}</span>
            <span className="text-text-2">som ersättare för {sf.ownerName}</span>
            <span className="text-text-3">· {formatWhen(item.approval.createdAt)}</span>
          </p>
        }
      />
    );
  }
  if (item.kind === "approval") {
    return <ApprovalCard key={key} approval={item.approval} context={<ApprovalContext item={item} bot={own.find((b) => b.id === item.approval.botId)} />} />;
  }
  if (item.kind === "ask_permission") {
    const bot = own.find((b) => b.id === item.exchange.target.botId);
    return (
      <AskPermissionCard
        exchange={item.exchange}
        context={
          <Link
            href={item.exchange.kind === "handoff" ? `/bot/${item.exchange.target.botId}` : `/fraga/${item.exchange.id}`}
            className="flex items-center gap-2 border-b border-line px-4 py-2 text-[13.5px] hover:bg-surface-2"
            data-testid="inbox-item-link"
          >
            {bot && <BotAvatar avatar={bot.avatar} size={20} />}
            <span className="font-medium">{item.exchange.target.botName}</span>
            <span className="text-text-3">· {item.exchange.kind === "handoff" ? "överlämning från en kollegas bot" : "fråga från en kollegas bot"}</span>
            <span className="ml-auto text-accent-text">{item.exchange.kind === "handoff" ? "Öppna tråden" : "Öppna frågan"}</span>
          </Link>
        }
      />
    );
  }
  if (item.kind === "routine_paused") return <RoutinePausedCard item={item} />;
  if (item.kind === "trigger_paused") return <ConnectorTriggerPausedCard trigger={item.trigger} botName={item.botName} reason={item.reason} />;
  if (item.kind === "browser_login") {
    const bot = own.find((b) => b.id === item.login.botId);
    return (
      <LoginRequestCard
        login={item.login}
        botName={item.botName}
        context={
          <Link
            href={`/bot/${item.login.botId}?inloggning=${item.login.id}`}
            className="flex items-center gap-2 border-b border-line px-4 py-2 text-[13.5px] hover:bg-surface-2"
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
        suggestion={item.suggestion}
        context={
          <Link
            href={`/bot/${item.suggestion.botId}`}
            className="flex items-center gap-2 border-b border-line px-4 py-2 text-[13.5px] hover:bg-surface-2"
            data-testid="inbox-item-link"
          >
            {bot && <BotAvatar avatar={bot.avatar} size={20} />}
            <span className="font-medium">{item.suggestion.botName}</span>
            <span className="text-text-3">· förslag</span>
            <span className="ml-auto text-accent-text">Öppna chatten</span>
          </Link>
        }
      />
    );
  }
  if (item.kind === "improvement") {
    const bot = own.find((b) => b.id === item.proposal.botId);
    const sharedNote = item.proposal.reflectionId ? shared.get(item.proposal.reflectionId) : undefined;
    const card = (
      <ImprovementCard
        proposal={item.proposal}
        outsideNoteAbove={!!sharedNote}
        context={
          <Link
            href={`/bot/${item.proposal.botId}`}
            className="flex items-center gap-2 border-b border-line px-4 py-2 text-[13.5px] hover:bg-surface-2"
            data-testid="inbox-item-link"
          >
            {bot && <BotAvatar avatar={bot.avatar} size={20} />}
            <span className="font-medium">{item.proposal.botName}</span>
            <span className="text-text-3">· från veckoreflektionen</span>
            <span className="ml-auto text-accent-text">Öppna chatten</span>
          </Link>
        }
      />
    );
    if (sharedNote?.firstId !== item.proposal.id) return card;
    return (
      <>
        <div className="px-1" data-testid="improvement-outside-shared" data-reflection-id={item.proposal.reflectionId}>
          <OutsideNote note={sharedNote.note} />
        </div>
        {card}
      </>
    );
  }
  if (item.kind === "tool_wish") return <ToolWishCard item={item} />;
  if (item.kind === "task_review") return <TaskReviewCard item={item} />;
  if (item.kind === "slack_request") return <SlackRequestCard request={item.request} />;
  return <ConnectorAuthCard item={item} bots={own} />;
}

function Group({ entry, own, shared }: { entry: Extract<Entry, { type: "group" }>; own: Bot[]; shared: SharedNotes }) {
  const [open, setOpen] = useState(false);
  const bot = own.find((b) => b.id === entry.botId);
  return (
    <div className="flex flex-col gap-3" data-testid="inbox-group" data-kind={entry.kind}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-h-14 items-center gap-3 rounded-xl border border-line bg-surface px-4 py-2.5 text-left hover:bg-surface-2"
        data-testid="inbox-group-toggle"
      >
        {bot && <BotAvatar avatar={bot.avatar} size={24} />}
        <span className="min-w-0 flex-1">
          <span className="block text-[14.5px] font-semibold">
            {bot?.name ?? "Din bot"}: {entry.items.length} {KIND_PLURAL[entry.kind]}
          </span>
          <span className="block text-[13px] text-text-3">{open ? "Dölj" : "Visa alla"}</span>
        </span>
        <ChevronRight className={`size-4 shrink-0 text-text-3 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
      </button>
      {open && (
        <div className="ml-3 flex flex-col gap-3 border-l-2 border-line pl-3">
          {entry.items.map((it) => (
            <ItemCard key={itemKey(it)} item={it} own={own} shared={shared} />
          ))}
        </div>
      )}
    </div>
  );
}

/** Today's top five come in the inbox; the rest of a bot's open suggestions are here, on request. */
function MoreSuggestions({ bot, shown }: { bot: Bot; shown: Set<string> }) {
  const query = useBotSuggestions(bot.id);
  const rest = (query.data?.pages ?? []).flatMap((p) => p.suggestions).filter((s) => !shown.has(s.id) && (s.status === "open" || s.status === "snoozed"));
  if (query.isPending) return <Spinner className="size-4 text-text-3" label="Laddar förslag" />;
  if (rest.length === 0) return null;
  return (
    <div className="flex flex-col gap-3" data-testid="suggestions-rest" data-bot-id={bot.id}>
      {rest.map((s) => (
        <SuggestionCard key={s.id} suggestion={s} />
      ))}
      {query.hasNextPage && (
        <Button size="sm" className="self-start" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
          Visa äldre förslag från {bot.name}
        </Button>
      )}
    </div>
  );
}

function LinkedSuggestion({ id }: { id: string }) {
  const query = useSuggestion(id);
  const s = query.data?.suggestion;
  if (query.isPending) return <Spinner label="Hämtar förslaget" />;
  if (!s) return <p role="status">Förslaget kunde inte hämtas.</p>;
  if (s.status === "open" || s.status === "snoozed") return <SuggestionCard suggestion={s} />;
  return (
    <div className="rounded-xl border border-line bg-surface px-4 py-3 text-sm [overflow-wrap:anywhere]" data-testid="past-suggestion">
      <p className="font-medium">{s.title}</p>
      <p className="mt-1 text-text-2">{SUGGESTION_STATUS_LABELS[s.status]}{s.decidedAt && ` · ${formatWhen(s.decidedAt)}`}</p>
      <Link className="mt-2 inline-block text-accent-text" href={s.runId ? `/bot/${s.botId}?flik=aktivitet&uppdrag=${s.runId}` : `/bot/${s.botId}`}>
        {s.runId ? "Visa uppdraget" : "Visa chatten"} · {s.botName}
      </Link>
    </div>
  );
}

export function PendingPage() {
  const inbox = useInbox();
  const bots = useBots();
  const router = useRouter();
  const params = useSearchParams();
  const [more, setMore] = useState(false);
  const own = bots.data ?? [];
  // ?bot=<id>: only that bot's items (from "N förslag från <bot>" in its Översikt, or a notification).
  const botFilter = params.get("bot");
  const messageId = IdSchema.safeParse(params.get("beslut")).data;
  const chatId = IdSchema.safeParse(params.get("chatt")).data;
  const suggestionId = !messageId && IdSchema.safeParse(params.get("forslag")).data;
  const linkedId = messageId || suggestionId;
  const filterBot = botFilter ? own.find((b) => b.id === botFilter) : undefined;
  // Förslag answered here stay in place (with Ångra) until the page is left.
  const decided = useKeptDecided();
  useEffect(() => () => clearKeptDecided(), []);
  const inboxItems = inbox.data?.items ?? [];
  const inInbox = new Set(inboxItems.flatMap((i) => (i.kind === "improvement" ? [i.proposal.id] : [])));
  const items = [
    ...inboxItems,
    ...decided.filter((p) => !inInbox.has(p.id)).map((proposal) => ({ kind: "improvement" as const, proposal })),
  ].filter((i) => !botFilter || botOf(i) === botFilter);
  const waitingCount = items.filter((i) => i.kind !== "improvement" || i.proposal.status === "open").length;
  const linked = items.find(i => (i.kind === "report_decision" && i.messageId === messageId) ||
    (i.kind === "suggestion" && i.suggestion.id === suggestionId));
  const scanning = own.filter((b) => !b.archived && b.scanEnabled);
  const ongoing = own.filter((b) => !b.archived && !b.hidden && (b.status === "working" || b.status === "error" || b.unreadCount));
  const shownSuggestions = new Set(items.flatMap((i) => (i.kind === "suggestion" ? [i.suggestion.id] : [])));
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-16 shrink-0 items-center gap-2 border-b border-line bg-surface/75 px-2 sm:px-4">
        <MenuButton />
        <Inbox className="hidden size-4 text-text-2 sm:block" aria-hidden />
        <h1 className="text-[15px] font-semibold">Väntar på dig</h1>
        <span className="tabular text-[13.5px] text-text-3" data-testid="pending-header-count">
          {waitingCount}
        </span>
        {botFilter && (
          <span className="ml-2 inline-flex items-center gap-1 rounded-full border border-line bg-surface-2 py-0.5 pr-1 pl-2.5 text-[13px]" data-testid="pending-filter">
            {filterBot?.name ?? "En bot"}
            <button
              type="button"
              aria-label="Visa allt som väntar"
              title="Visa allt som väntar"
              className="inline-flex size-5 items-center justify-center rounded-full text-text-3 hover:bg-surface-3 hover:text-text"
              onClick={() => router.replace("/vantar")}
              data-testid="pending-filter-clear"
            >
              <X className="size-3" aria-hidden />
            </button>
          </span>
        )}
      </header>
      <div key={linkedId || "all"} className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-6 px-3 py-5 sm:px-6" data-testid="pending-list">
          {inbox.isPending ? (
            <div className="flex justify-center py-8 text-text-3">
              <Spinner className="size-5" label="Laddar" />
            </div>
          ) : inbox.error && !inbox.data ? (
            <p role="alert" className="text-sm text-danger">
              {errorMessage(inbox.error)}
            </p>
          ) : (
            <>
              {/* A failed background refetch keeps the loaded list; a note says it may be out of date. */}
              {inbox.error && (
                <div
                  role="alert"
                  className="flex items-center gap-3 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[13.5px] text-danger"
                  data-testid="pending-refetch-error"
                >
                  <span className="min-w-0 flex-1">Listan kunde inte uppdateras: {errorMessage(inbox.error)}</span>
                  <Button size="sm" variant="secondary" disabled={inbox.isFetching} onClick={() => void inbox.refetch()}>
                    Försök igen
                  </Button>
                </div>
              )}
              {linkedId && (
                <section className="flex min-w-0 flex-col gap-2" data-testid="linked-notification">
                  <div className="flex items-center justify-between gap-2 px-1 text-sm">
                    <h2 className="font-semibold">{linked ? "Behöver ditt beslut" : "Från notisen"}</h2>
                    <Link href="/vantar" className="text-accent-text">Visa hela listan</Link>
                  </div>
                  {linked ? <ItemCard key={itemKey(linked)} item={linked} own={own} shared={new Map()} /> :
                    suggestionId ? <LinkedSuggestion id={suggestionId} /> :
                    <div className="rounded-xl border border-line bg-surface px-4 py-3 text-sm" role="status">
                      Det här beslutet finns inte längre i väntelistan.
                      {chatId && <Link className="ml-2 text-accent-text" href={`/bot/${chatId}?meddelande=${messageId}`}>Visa i chatten</Link>}
                    </div>}
                </section>
              )}
              {!linkedId && waitingCount === 0 && items.length === 0 && (
                <>
                  <div className="flex flex-col items-center rounded-2xl border border-line bg-surface px-5 py-10 text-center" data-testid="pending-empty">
                    <span className="mb-3 grid size-11 place-items-center rounded-full bg-ok/10 text-ok"><Check className="size-6" aria-hidden /></span>
                    <p className="text-lg font-semibold">{filterBot ? `Inget från ${filterBot.name} väntar på dig.` : "Inget väntar på dig."}</p>
                    <p className="mt-1 text-sm text-text-2">Här ser du förslag och uppdrag som behöver ditt beslut.</p>
                  </div>
                  {!botFilter && ongoing.length > 0 && (
                    <section>
                      <h2 className="mb-3 text-sm font-semibold">Aktuellt i dina samtal</h2>
                      <div className="divide-y divide-line rounded-2xl border border-line bg-surface">
                        {ongoing.map((b) => (
                          <Link key={b.id} href={`/bot/${b.id}`} prefetch={false}
                            className="flex items-center gap-3 px-4 py-3 text-sm first:rounded-t-2xl last:rounded-b-2xl hover:bg-surface-2">
                            <BotAvatar avatar={b.avatar} size={30} working={b.status === "working"} />
                            <span className="min-w-0 flex-1 truncate font-medium">{b.name}</span>
                            {b.status === "error" ? <span className="text-danger">Något gick fel</span> :
                              b.status === "working" ? <span className="text-ok">Arbetar</span> : null}
                            {!!b.unreadCount && <span className="text-text-2">{b.unreadCount} olästa</span>}
                            <ChevronRight className="size-4 text-text-3" aria-hidden />
                          </Link>
                        ))}
                      </div>
                    </section>
                  )}
                </>
              )}
              {SECTIONS.map((sec) => {
                const list = items.filter((i) => i !== linked && sectionOf(i) === sec.id);
                const shared = sharedOutsideNotes(list);
                const showMore = sec.id === "suggest" && scanning.length > 0 && !botFilter;
                if (list.length === 0 && !showMore) return null;
                return (
                  <section key={sec.id} className="flex flex-col gap-3" data-testid="pending-section" data-section={sec.id} aria-labelledby={`pending-${sec.id}`}>
                    <h2 id={`pending-${sec.id}`} className="flex items-baseline gap-2 px-1 text-[12.5px] font-semibold tracking-wide text-text-3 uppercase">
                      {sec.title}
                      <span className="tabular font-medium" data-testid="pending-section-count">
                        {list.filter((i) => i.kind !== "improvement" || i.proposal.status === "open").length}
                      </span>
                    </h2>
                    {entriesOf(list).map((e) =>
                      e.type === "group" ? <Group key={e.key} entry={e} own={own} shared={shared} /> : <ItemCard key={itemKey(e.item)} item={e.item} own={own} shared={shared} />,
                    )}
                    {showMore && (
                      <>
                        <Button size="sm" variant="ghost" className="self-start" aria-expanded={more} onClick={() => setMore(!more)} data-testid="suggestions-more">
                          <ChevronRight className={`size-3 transition-transform ${more ? "rotate-90" : ""}`} aria-hidden />
                          {more ? "Dölj övriga förslag" : "Övriga förslag"}
                        </Button>
                        {more &&
                          scanning.map((b) => <MoreSuggestions key={b.id} bot={b} shown={shownSuggestions} />)}
                      </>
                    )}
                  </section>
                );
              })}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
