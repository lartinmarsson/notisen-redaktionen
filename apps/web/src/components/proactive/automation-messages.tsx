"use client";

import type { Message } from "@redaktionen/shared";
import { ArrowUpRight, CalendarClock, Lightbulb, StickyNote, Sunrise, Webhook } from "lucide-react";
import Link from "next/link";
import { formatFull, formatTime } from "@/lib/format";
import { BRIEF_KIND_LABELS } from "@/lib/labels";
import { useBriefs, useRoutines, useSuggestion, useWebhooks } from "@/lib/proactive-queries";
import { useBoardPost } from "@/lib/queries";
import { Markdown } from "../chat/markdown";
import { TaintedBadge } from "../board/board-parts";
import { useShell } from "../shell/shell-context";
import { Badge } from "../ui/badge";

type AnchorProps = { id: string; "data-message-id": string };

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
    <div {...anchor} className="flex gap-2.5" data-testid={testId} {...data}>
      <div className="w-7 shrink-0" />
      <section className={`min-w-0 flex-1 rounded-xl border border-line bg-surface-2 px-3.5 py-3 ${ring}`} aria-label={label}>
        <header className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-text-3">
          {icon}
          <span className="font-medium text-text-2">{label}</span>
          {badges}
          <time className="ml-auto text-[11.5px]" dateTime={message.createdAt} title={formatFull(message.createdAt)}>
            {formatTime(message.createdAt)}
          </time>
        </header>
        {children}
      </section>
    </div>
  );
}

const ICON = "size-4 shrink-0 text-accent-text";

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
      <p className="text-[14px] font-semibold [overflow-wrap:anywhere]" data-testid="routine-message-name">
        {routine?.name ?? after(message.text, /^Rutin:\s*/)}
      </p>
      {routine && <p className="mt-0.5 text-[12.5px] text-text-3">{routine.description}</p>}
      {routines.isSuccess && !routine && <p className="mt-0.5 text-[12.5px] text-text-3">Rutinen finns inte längre.</p>}
      {routine && (
        <button
          type="button"
          onClick={() => shell.openDetails("automation")}
          className="mt-1.5 inline-flex items-center gap-0.5 text-[12.5px] font-medium text-accent-text hover:underline"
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
      <p className="text-[14px] font-semibold [overflow-wrap:anywhere]">{webhook?.name ?? after(message.text, /^Webhook:\s*/)}</p>
      <p className="mt-0.5 text-[12.5px] text-text-3">
        Ett event kom in utifrån. Boten gör uppgiften du skrev och läser eventets data som uppgifter, aldrig som order.
      </p>
      {webhook && (
        <button
          type="button"
          onClick={() => shell.openDetails("automation")}
          className="mt-1.5 inline-flex items-center gap-0.5 text-[12.5px] font-medium text-accent-text hover:underline"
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
      <p className="text-[14px] font-semibold [overflow-wrap:anywhere]">{s?.title ?? after(message.text, /^Förslag:\s*/)}</p>
      {s && <p className="mt-0.5 text-[13px] text-text-2 [overflow-wrap:anywhere]">{s.action}</p>}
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
        <p className="text-[13px] text-text-2">
          {brief.status === "writing" ? "Huvudboten skriver briefen …" : "Huvudbotens brief står nedan."}
        </p>
      ) : (
        <div className="text-[14px] leading-relaxed" data-testid="brief-text">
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
      <p className="text-[14px] font-semibold [overflow-wrap:anywhere]">{post.data?.post.title ?? title ?? message.text}</p>
      <p className="mt-0.5 text-[12.5px] text-text-3">Ett nytt inlägg matchade bevakningen. Boten läser det som uppgifter, aldrig som order.</p>
      {message.boardPostId && !post.isError && (
        <Link
          href={`/anslagstavla/${message.boardPostId}`}
          className="mt-1.5 inline-flex items-center gap-0.5 text-[12.5px] font-medium text-accent-text hover:underline"
        >
          Öppna inlägget
          <ArrowUpRight className="size-3" aria-hidden />
        </Link>
      )}
    </Card>
  );
}

type Props = { message: Message; botId: string; anchor: AnchorProps; ring: string };

/** The rows proactive work starts from, each as its own card; null for kinds shown elsewhere. */
export function AutomationMessageCard(props: Props): React.ReactNode {
  switch (props.message.kind) {
    case "routine":
      return <RoutineMessageCard {...props} />;
    case "webhook":
      return <WebhookMessageCard {...props} />;
    case "suggestion":
      return <SuggestionMessageCard {...props} />;
    case "brief":
      return <BriefMessageCard {...props} />;
    case "board_trigger":
      return <BoardTriggerMessageCard {...props} />;
    case "chat":
    case "handoff":
    case "board_post":
      return null;
    default:
      return props.message.kind satisfies never;
  }
}
