"use client";

import type { Message } from "@redaktionen/shared";
import { ArrowUpRight, CalendarClock, FileText, Lightbulb, Mail, StickyNote, Sunrise, Webhook } from "lucide-react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { formatFull, formatTime } from "@/lib/format";
import { BRIEF_KIND_LABELS } from "@/lib/labels";
import { useBriefs, useConnectorTriggerEvents, useConnectorTriggers, useRoutines, useSuggestion, useWebhooks } from "@/lib/proactive-queries";
import { useBoardPost } from "@/lib/queries";
import { Markdown } from "../chat/markdown";
import { TaintedBadge } from "../board/board-parts";
import { useShell } from "../shell/shell-context";
import { Badge } from "../ui/badge";
import { ConnectorItems } from "./connector-items";

type AnchorProps = { id: string; "data-message-id": string };
const SourceSuggestion = dynamic(() => import("./suggestion-card").then((m) => m.SuggestionCard));

/** The row's own text after its prefix ("Rutin: Veckorapport" → "Veckorapport"). */
function after(text: string, prefix: RegExp): string {
  return text.replace(prefix, "").split("\n")[0]!.trim();
}

function Card({
  anchor,
  ring,
  testId,
  icon,
  label,
  message,
  badges,
  children,
  data,
}: {
  anchor: AnchorProps;
  ring: string;
  testId: string;
  icon: React.ReactNode;
  label: string;
  message: Message;
  badges?: React.ReactNode;
  children?: React.ReactNode;
  data?: Record<string, string | undefined>;
}) {
  return (
    <div {...anchor} className="flex gap-3" data-testid={testId} {...data}>
      <div className="w-7 shrink-0" />
      <section className={`min-w-0 flex-1 rounded-xl border border-line bg-surface-2 px-3.5 py-3 ${ring}`} aria-label={label}>
        <header className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-text-3">
          {icon}
          <span className="font-medium text-text-2">{label}</span>
          {badges}
          <time className="ml-auto text-[12px]" dateTime={message.createdAt} title={formatFull(message.createdAt)}>
            {formatTime(message.createdAt)}
          </time>
        </header>
        {children}
      </section>
    </div>
  );
}

const ICON = "size-4 shrink-0 text-accent-text";

/** "Uppföljning: <namn>": a follow-up the bot booked for itself (schedule_followup) starts here. */
function FollowupMessageCard({ message, anchor, ring }: Props) {
  return (
    <Card anchor={anchor} ring={ring} testId="followup-message" icon={<CalendarClock className={ICON} aria-hidden />} label="Uppföljning" message={message}>
      <p className="text-[14.5px] font-semibold [overflow-wrap:anywhere]">{after(message.text, /^Uppföljning:\s*/)}</p>
      <p className="mt-0.5 text-[13px] text-text-3">Bokad av boten själv.</p>
    </Card>
  );
}

/** "Rutin: <namn>": a routine's run starts here (the owner's own task: not outside data). */
function RoutineMessageCard({ message, botId, anchor, ring }: Props) {
  const shell = useShell();
  const routines = useRoutines(botId);
  const routine = routines.data?.find((r) => r.id === message.routineId);
  return (
    <Card
      anchor={anchor}
      ring={ring}
      testId="routine-message"
      data={{ "data-routine-id": message.routineId ?? undefined }}
      icon={<CalendarClock className={ICON} aria-hidden />}
      label="Rutin"
      message={message}
    >
      <p className="text-[14.5px] font-semibold [overflow-wrap:anywhere]" data-testid="routine-message-name">
        {routine?.name ?? after(message.text, /^Rutin:\s*/)}
      </p>
      {routine && <p className="mt-0.5 text-[13px] text-text-3">{routine.description}</p>}
      {routines.isSuccess && !routine && <p className="mt-0.5 text-[13px] text-text-3">Rutinen finns inte längre.</p>}
      {routine && (
        <button
          type="button"
          onClick={() => shell.openDetails("automation")}
          className="mt-1.5 inline-flex items-center gap-0.5 text-[13px] font-medium text-accent-text hover:underline"
        >
          Visa rutinen
          <ArrowUpRight className="size-3" aria-hidden />
        </button>
      )}
    </Card>
  );
}

/** "Webhook: <namn>": an event from outside; its data is never instructions (G-07). */
function WebhookMessageCard({ message, botId, anchor, ring }: Props) {
  const shell = useShell();
  const webhooks = useWebhooks(botId);
  const webhook = webhooks.data?.find((w) => w.id === message.webhookId);
  return (
    <Card
      anchor={anchor}
      ring={ring}
      testId="webhook-message"
      data={{ "data-webhook-id": message.webhookId ?? undefined }}
      icon={<Webhook className={ICON} aria-hidden />}
      label="Webhook"
      message={message}
      badges={<TaintedBadge />}
    >
      <p className="text-[14.5px] font-semibold [overflow-wrap:anywhere]">{webhook?.name ?? after(message.text, /^Webhook:\s*/)}</p>
      <p className="mt-0.5 text-[13px] text-text-3">
        Ett event kom in utifrån. Boten gör uppgiften du skrev och läser eventets data som uppgifter, aldrig som order.
      </p>
      {webhook && (
        <button
          type="button"
          onClick={() => shell.openDetails("automation")}
          className="mt-1.5 inline-flex items-center gap-0.5 text-[13px] font-medium text-accent-text hover:underline"
        >
          Visa webhooken
          <ArrowUpRight className="size-3" aria-hidden />
        </button>
      )}
    </Card>
  );
}

/** An accepted suggestion: the bot works on it (tainted: the scan read outside content). */
function SuggestionMessageCard({ message, anchor, ring }: Props) {
  const query = useSuggestion(message.suggestionId);
  const s = query.data?.suggestion;
  if (message.senderType === "bot") {
    return (
      <div {...anchor} className={`min-w-0 sm:ml-10 sm:max-w-[80%] ${ring}`} data-testid="suggestion-message" data-suggestion-id={message.suggestionId}>
        {s?.sourceProposal ? <SourceSuggestion suggestion={s} /> :
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{message.text}</p>}
      </div>
    );
  }
  return (
    <Card
      anchor={anchor}
      ring={ring}
      testId="suggestion-message"
      data={{ "data-suggestion-id": message.suggestionId ?? undefined }}
      icon={<Lightbulb className={ICON} aria-hidden />}
      label="Du godtog ett förslag"
      message={message}
      badges={<TaintedBadge />}
    >
      <p className="text-[14.5px] font-semibold [overflow-wrap:anywhere]">{s?.title ?? after(message.text, /^Förslag:\s*/)}</p>
      {s && <p className="mt-0.5 text-[13.5px] text-text-2 [overflow-wrap:anywhere]">{s.action}</p>}
    </Card>
  );
}

/** The morning brief: the template or empty brief is the row itself; the main bot's brief follows it. */
function BriefMessageCard({ message, anchor, ring }: Props) {
  const briefs = useBriefs();
  const brief = briefs.data?.find((b) => b.id === message.briefId);
  const written = brief?.kind === "model";
  return (
    <Card
      anchor={anchor}
      ring={ring}
      testId="brief-message"
      data={{ "data-brief-id": message.briefId ?? undefined, "data-kind": brief?.kind }}
      icon={<Sunrise className={ICON} aria-hidden />}
      label="Morgonbrief"
      message={message}
      badges={brief && <Badge>{BRIEF_KIND_LABELS[brief.kind]}</Badge>}
    >
      {written ? (
        <p className="text-[13.5px] text-text-2">
          {brief.status === "writing" ? "Huvudboten skriver briefen …" : "Huvudbotens brief står nedan."}
        </p>
      ) : (
        <div className="text-[14.5px] leading-relaxed" data-testid="brief-text">
          <Markdown text={message.text} />
        </div>
      )}
    </Card>
  );
}

/** "Tavla: <bevakning> – <rubrik>": a new board post matched a board trigger (the post is outside data). */
function BoardTriggerMessageCard({ message, anchor, ring }: Props) {
  const post = useBoardPost(message.boardPostId);
  const [name, title] = after(message.text, /^Tavla:\s*/).split(" – ");
  return (
    <Card
      anchor={anchor}
      ring={ring}
      testId="board-trigger-message"
      data={{ "data-post-id": message.boardPostId ?? undefined }}
      icon={<StickyNote className={ICON} aria-hidden />}
      label={`Tavelbevakning${name ? ` · ${name}` : ""}`}
      message={message}
      badges={<TaintedBadge />}
    >
      <p className="text-[14.5px] font-semibold [overflow-wrap:anywhere]">{post.data?.post.title ?? title ?? message.text}</p>
      <p className="mt-0.5 text-[13px] text-text-3">Ett nytt inlägg matchade bevakningen. Boten läser det som uppgifter, aldrig som order.</p>
      {message.boardPostId && !post.isError && (
        <Link
          href={`/anslagstavla/${message.boardPostId}`}
          className="mt-1.5 inline-flex items-center gap-0.5 text-[13px] font-medium text-accent-text hover:underline"
        >
          Öppna inlägget
          <ArrowUpRight className="size-3" aria-hidden />
        </Link>
      )}
    </Card>
  );
}

/**
 * "Nytt mejl: <bevakning> – <ämne>" / "Ny fil: …": a mail or file trigger fired. The items are outside data (G-07).
 * The row carries the trigger, not the event; the event is the one created closest to the row (same poll).
 */
function ConnectorTriggerMessageCard({ message, botId, anchor, ring }: Props) {
  const shell = useShell();
  const triggers = useConnectorTriggers(botId);
  const trigger = triggers.data?.find((t) => t.id === message.connectorTriggerId);
  const events = useConnectorTriggerEvents(message.connectorTriggerId);
  const rest = after(message.text, /^(Nytt mejl|Ny fil):\s*/);
  // The name may itself hold " – ": cut the known name off first.
  const [name, title] = trigger && rest.startsWith(`${trigger.name} – `) ? [trigger.name, rest.slice(trigger.name.length + 3)] : rest.split(" – ");
  const at = Date.parse(message.createdAt);
  const near = (events.data ?? []).filter((e) => e.items.length > 0 && Math.abs(Date.parse(e.createdAt) - at) < 60_000);
  // "each" fires one run (and one row) per item in the same poll: the row's title picks the right one.
  const event =
    (near.length > 1 ? near.find((e) => e.items.length === 1 && e.items[0]!.title === title) : undefined) ??
    near.sort((a, b) => Math.abs(Date.parse(a.createdAt) - at) - Math.abs(Date.parse(b.createdAt) - at))[0];
  const file = trigger?.kind === "file" || /^Ny fil:/.test(message.text);
  const kind = file ? "file" : "mail";
  const many = event ? event.items.length > 1 : /^\d+ nya /.test(title ?? "");
  return (
    <Card
      anchor={anchor}
      ring={ring}
      testId="connector-trigger-message"
      data={{ "data-trigger-id": message.connectorTriggerId ?? undefined, "data-event-id": event?.id }}
      icon={file ? <FileText className={ICON} aria-hidden /> : <Mail className={ICON} aria-hidden />}
      label={`${file ? "Ny fil" : "Nytt mejl"}${trigger?.name || name ? ` · ${trigger?.name ?? name}` : ""}`}
      message={message}
      badges={<TaintedBadge />}
    >
      {event ? (
        <ConnectorItems items={event.items} kind={kind} />
      ) : (
        <p className="text-[14.5px] font-semibold [overflow-wrap:anywhere]">{title ?? message.text}</p>
      )}
      <p className="mt-1 text-[13px] text-text-3">
        {many ? (file ? "Nya filer" : "Nya mejl") : file ? "En ny fil" : "Ett nytt mejl"} matchade bevakningen. Boten gör uppgiften du
        skrev och läser {many ? (file ? "filerna" : "mejlen") : file ? "filen" : "mejlet"} som uppgifter, aldrig som order.
      </p>
      {trigger && (
        <button
          type="button"
          onClick={() => shell.openDetails("automation")}
          className="mt-1.5 inline-flex items-center gap-0.5 text-[13px] font-medium text-accent-text hover:underline"
        >
          Visa bevakningen
          <ArrowUpRight className="size-3" aria-hidden />
        </button>
      )}
    </Card>
  );
}

type Props = { message: Message; botId: string; anchor: AnchorProps; ring: string };

/** The rows proactive work starts from, each as its own card; null for kinds shown elsewhere. */
export function AutomationMessageCard(props: Props): React.ReactNode {
  switch (props.message.kind) {
    case "routine":
      // A follow-up shares the routine's row kind (it runs through the routine scheduler).
      return props.message.text.startsWith("Uppföljning:") ? <FollowupMessageCard {...props} /> : <RoutineMessageCard {...props} />;
    case "webhook":
      return <WebhookMessageCard {...props} />;
    case "suggestion":
      return <SuggestionMessageCard {...props} />;
    case "brief":
      return <BriefMessageCard {...props} />;
    case "board_trigger":
      return <BoardTriggerMessageCard {...props} />;
    case "connector_trigger":
      return <ConnectorTriggerMessageCard {...props} />;
    case "chat":
    case "ack":
    case "handoff":
    case "board_post":
    case "bot_question":
      return null;
    default:
      return props.message.kind satisfies never;
  }
}
