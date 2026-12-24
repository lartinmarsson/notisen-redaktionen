"use client";

import type { Bot, Message, Run } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight, CircleAlert, CornerDownRight, CornerUpLeft, Info, Navigation, Square, ThumbsDown, ThumbsUp } from "lucide-react";
import { memo, useState } from "react";
import { useLiveReplies } from "@/lib/live-replies";
import { api, errorMessage } from "@/lib/api";
import { excerpt, formatFull, formatTime } from "@/lib/format";
import { ADDRESS_REASON_LABELS, joinNames } from "@/lib/labels";
import { qk, type ThreadKey } from "@/lib/queries";
import { upsertMessageIn } from "@/lib/realtime-cache";
import { BotAvatar } from "../ui/avatar";
import { Button, IconButton } from "../ui/button";
import { TextArea } from "../ui/field";
import { Markdown } from "./markdown";
import { AnswerText } from "./work-details";
import { ReportDecisionCard } from "./report-decision-card";
import { BoardPostMessageCard, BotQuestionMessageCard, HandoffMessageCard } from "./special-messages";
import { AutomationMessageCard } from "../proactive/automation-messages";
import { ImportantMark, ReviewLine } from "../review/review-parts";
import { RunInfoSheet } from "./run-info-sheet";
import { LiveInfoMenu, type StepItem, TypingBubble } from "./run-steps";
import { FileChips } from "../files/file-chips";
import { RowMenu } from "../ui/row-menu";
import { useSaveAsSkill } from "../skills/skill-parts";

function Quote({ target, onJump }: { target: Message | undefined; onJump: (id: string) => void }) {
  if (!target) {
    return <p className="mb-1 border-l-2 border-line-strong pl-2 text-xs text-text-3">Svar på ett äldre meddelande</p>;
  }
  return (
    <button
      type="button"
      onClick={() => onJump(target.id)}
      className="mb-1 block max-w-full border-l-2 border-line-strong pl-2 text-left text-xs text-text-3 hover:text-text-2"
      data-testid="reply-quote"
    >
      <span className="line-clamp-2">{excerpt(target.text, 160)}</span>
    </button>
  );
}

function FeedbackControls({ message, threadKey }: { message: Message; threadKey: ThreadKey }) {
  const qc = useQueryClient();
  const [commenting, setCommenting] = useState(false);
  const [comment, setComment] = useState("");
  const [error, setError] = useState<string | null>(null);
  const rating = message.feedback?.rating ?? null;

  const send = async (r: "up" | "down", text?: string) => {
    setError(null);
    try {
      const res = await api.feedback(message.id, { rating: r, comment: text?.trim() ? text.trim() : null });
      upsertMessageIn(qc, threadKey, res.message);
      if (message.senderBotId) void qc.invalidateQueries({ queryKey: ["memory", message.senderBotId] });
      if (res.followUp) upsertMessageIn(qc, threadKey, res.followUp);
      setCommenting(false);
      setComment("");
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <>
      <IconButton
        size="sm"
        label="Bra svar"
        aria-pressed={rating === "up"}
        className={rating === "up" ? "text-accent" : ""}
        onClick={() => void send("up")}
      >
        <ThumbsUp className={`size-3.5 ${rating === "up" ? "fill-current" : ""}`} aria-hidden />
      </IconButton>
      <IconButton
        size="sm"
        label="Dåligt svar"
        aria-pressed={rating === "down"}
        className={rating === "down" ? "text-accent" : ""}
        onClick={() => setCommenting(!commenting)}
      >
        <ThumbsDown className={`size-3.5 ${rating === "down" ? "fill-current" : ""}`} aria-hidden />
      </IconButton>
      {commenting && (
        <form
          className="mt-2 flex w-full flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void send("down", comment);
          }}
        >
          <TextArea
            rows={2}
            autoFocus
            aria-label="Vad var fel? (valfritt)"
            placeholder="Vad var fel? (valfritt)"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
          <div className="flex gap-2">
            <Button size="sm" type="submit" variant="primary">
              Skicka omdöme
            </Button>
            <Button size="sm" onClick={() => setCommenting(false)}>
              Avbryt
            </Button>
          </div>
        </form>
      )}
      {error && (
        <p role="alert" className="w-full text-xs text-danger">
          {error}
        </p>
      )}
    </>
  );
}

function StatusMarker({ status }: { status: Message["status"] }) {
  if (status === "stopped") {
    return (
      <p className="mt-1.5 flex items-center gap-1.5 text-xs text-text-3" data-testid="message-stopped">
        <Square className="size-3" aria-hidden />
        Stoppad – svaret avbröts här.
      </p>
    );
  }
  if (status === "failed") {
    return (
      <p className="mt-1.5 flex items-center gap-1.5 text-xs text-danger">
        <CircleAlert className="size-3" aria-hidden />
        Svaret misslyckades.
      </p>
    );
  }
  return null;
}

/** Who speaks in a bot message: the DM's bot, or the member that wrote it in a group. */
export type Speaker = Pick<Bot, "id" | "name" | "avatar">;

/**
 * The answer's "…": Visa info (the run's facts and log, in a sheet) and, in the bot's own thread, Spara som
 * färdighet (a draft from the finished run, opened in the editor).
 */
function AnswerMenu({ bot, run, canSaveSkill, steps }: { bot: Speaker; run: Run; canSaveSkill: boolean; steps?: StepItem[] }) {
  const save = useSaveAsSkill();
  const [info, setInfo] = useState(false);
  const items = [{ key: "info", label: "Visa info", onSelect: () => setInfo(true) }];
  if (canSaveSkill) items.push({ key: "skill", label: save.busy ? "Hämtar utkast …" : "Spara som färdighet", onSelect: () => save.start(bot.id, run.id) });
  return (
    <>
      <RowMenu label="Fler val för svaret" alwaysVisible items={items} />
      {info && <RunInfoSheet run={run} botName={bot.name} steps={steps} open onOpenChange={setInfo} />}
    </>
  );
}

const replyStyle = "max-w-full min-w-0 rounded-2xl rounded-tl-md border border-line bg-surface px-4 py-2.5 text-[15px] leading-[1.6] sm:max-w-[85%]";

/** Deltas already arrive once per frame. Parse rich text and enable links only once the message is final. */
function StreamingReply({ text }: { text: string }) {
  const live = useLiveReplies();
  if (!live || !text.trim()) return <TypingBubble />;
  return (
    <div className={replyStyle} data-testid="bot-bubble" aria-busy="true">
      <span className="whitespace-pre-wrap [overflow-wrap:anywhere]" data-testid="live-reply">{text}</span>
      <span className="ml-1 inline-block h-4 w-0.5 translate-y-0.5 rounded-full bg-accent motion-safe:animate-pulse" aria-hidden />
    </div>
  );
}

type Props = {
  message: Message;
  bot: Speaker;
  /** The owner's steering message or the answer to an assignment they steered. */
  steered: boolean;
  /** A person's message sent as Viktigt. */
  important?: boolean;
  replyTarget: Message | undefined;
  highlighted: boolean;
  /** Bot messages directly after another one from the same bot: no avatar, closer to the one before. */
  continued: boolean;
  /** Where several speak (a group, a Slack conversation): the bot's name over each run of its messages. */
  showName?: boolean;
  onReply: (m: Message) => void;
  onJump: (id: string) => void;
  /** Outside the DM (an exchange view): no feedback or reply controls. */
  readOnly?: boolean;
  /** In a group: member names by bot id, for who got the floor and why. */
  groupNames?: Map<string, string>;
  /** The thread's cache entry (default: the bot's DM). */
  threadKey?: ThreadKey;
  /** The run this message is the final answer of: its tier, model, self-check and log are in "…" → Visa info. */
  run?: Run;
  /** What the run did on the way here (tool rows, questions, decided cards): shown in Visa info, not in the chat. */
  steps?: StepItem[];
  /** While the answer is being written: open its live information. */
  onTypingInfo?: () => void;
};

/**
 * A draft the self-check found problems in (L-01): kept, but collapsed, with the corrected
 * answer after it as the one that counts.
 */
function SupersededDraft({ message, anchor, ring }: { message: Message; anchor: { id: string; "data-message-id": string }; ring: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div {...anchor} className={`flex gap-3 ${ring}`} data-testid="superseded-draft">
      <div className="w-7 shrink-0" />
      <div className="min-w-0 flex-1">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="-ml-1 inline-flex items-center gap-1 rounded px-1 py-0.5 text-[13px] text-text-3 hover:bg-surface-2 hover:text-text-2"
        >
          <ChevronRight className={`size-3 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
          Utkast som rättades
        </button>
        {open && (
          <div className="mt-1 border-l-2 border-line-strong pl-3 text-[14.5px] leading-relaxed text-text-3 line-through decoration-text-3/40" data-testid="superseded-text">
            <Markdown text={message.text} />
          </div>
        )}
      </div>
    </div>
  );
}

/** Under the person's message in a group, discreetly: who got the floor and why. */
function Addressing({ message, names }: { message: Message; names: Map<string, string> }) {
  const a = message.addressing;
  if (!a || a.botIds.length === 0) return null;
  const who = joinNames(a.botIds.map((id) => names.get(id) ?? "en bot som inte är med längre"));
  return (
    <span className="flex items-center gap-1" data-testid="addressing" data-reason={a.reason}>
      <CornerDownRight className="size-3" aria-hidden />
      {a.reason === "steer" ? `Till ${who}, som redan svarar` : `Svarar: ${who}`}
      <span className="text-text-3/80">· {ADDRESS_REASON_LABELS[a.reason]}</span>
    </span>
  );
}

type SlackOtherFrom = "person" | "stranger" | "bot" | "own_bot" | "external_bot";
const SLACK_FROM_LABELS: Record<SlackOtherFrom, string> = {
  person: "Kollega",
  stranger: "Okänd i Stringer",
  bot: "Kollegas bot",
  own_bot: "Din bot",
  external_bot: "Extern bot",
};

/**
 * In a Slack conversation (read only): someone other than the owner or this bot wrote it — a
 * colleague, a colleague's bot, another of the owner's bots, or a Slack user the hub does not know.
 */
function SlackOtherMessage({
  message,
  from,
  anchor,
  ring,
}: {
  message: Message;
  from: SlackOtherFrom;
  anchor: { id: string; "data-message-id": string };
  ring: string;
}) {
  const name = message.slack?.name || "Okänd";
  const isBot = from === "bot" || from === "own_bot" || from === "external_bot";
  return (
    <div {...anchor} className="mt-1 flex gap-3" data-testid="slack-other-message" data-from={from}>
      <div className="w-7 shrink-0 pt-0.5">
        <BotAvatar
          avatar={{ kind: "initial", initial: name.slice(0, 1).toUpperCase(), color: isBot ? "#475569" : "#64748B" }}
          size={26}
        />
      </div>
      <div className={`min-w-0 flex-1 ${ring}`}>
        <div className="mb-0.5 flex flex-wrap items-baseline gap-x-2">
          <span className="text-[13.5px] font-semibold" data-testid="message-sender">
            {name}
          </span>
          <span className="text-[12px] text-text-3" data-testid="slack-from">
            {SLACK_FROM_LABELS[from]}
          </span>
          <time className="text-[12px] text-text-3" dateTime={message.createdAt} title={formatFull(message.createdAt)}>
            {formatTime(message.createdAt)}
          </time>
        </div>
        {/* What others wrote is shown as text, never as markup. */}
        <div className="text-[15px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{message.text}</div>
      </div>
    </div>
  );
}

export const MessageItem = memo(function MessageItem({
  message,
  bot,
  steered,
  important = false,
  replyTarget,
  highlighted,
  continued,
  showName = false,
  onReply,
  onJump,
  readOnly = false,
  groupNames,
  threadKey,
  run,
  steps,
  onTypingInfo,
}: Props) {
  const anchor = { id: `msg-${message.id}`, "data-message-id": message.id };
  const ring = highlighted ? "ring-2 ring-accent/60 ring-offset-2 ring-offset-bg rounded-xl" : "";

  // Acknowledgements are plain, permanent chat bubbles. Feedback, the run
  // menu and any attachments belong to the answer that follows.
  if (message.kind === "ack") {
    return (
      <div {...anchor} className="mt-1 flex gap-3" data-testid="bot-ack" data-bot-id={bot.id}>
        <div className="w-7 shrink-0 pt-0.5">
          <BotAvatar avatar={bot.avatar} size={28} />
        </div>
        <div className={`min-w-0 flex-1 ${ring}`}>
          <div className={`${replyStyle} w-fit [overflow-wrap:anywhere]`} title={formatFull(message.createdAt)} data-testid="bot-bubble">
            {message.text}
          </div>
        </div>
      </div>
    );
  }

  if (message.kind === "handoff") return <HandoffMessageCard message={message} anchor={anchor} ring={ring} highlighted={highlighted} />;
  if (message.kind === "board_post") return <BoardPostMessageCard message={message} anchor={anchor} ring={ring} />;
  if (message.kind === "bot_question") return <BotQuestionMessageCard message={message} anchor={anchor} ring={ring} />;
  if (message.kind !== "chat") return <AutomationMessageCard message={message} botId={bot.id} anchor={anchor} ring={ring} />;
  if (message.superseded) return <SupersededDraft message={message} anchor={anchor} ring={ring} />;

  if (message.senderType === "system") {
    // Keep an actual interruption visible. Show the technical explanation
    // on demand, leaving approvals and uncertain write results untouched.
    const temporary = message.kind === "chat" && message.runId && /^Uppdraget misslyckades: (?:Modellen är tillfälligt spärrad hos leverantören \(HTTP 429\)\.|(?:Modelleverantören begränsar anropen just nu \(HTTP 429\)|Modellen gick inte att nå just nu \(HTTP 5\d\d\))\. Försök igen om en stund\.(?: Svar: [^\n]+)?)$/u.test(message.text);
    if (temporary) return (
      <div {...anchor} className={`flex justify-center px-2 ${ring}`} data-testid="system-message">
        <details className="min-w-0 max-w-xl rounded-lg border border-line bg-surface px-3 py-2 text-[13px] text-text-2">
          <summary className="cursor-pointer text-attention">
            {message.text.includes("(HTTP 429)") ? "Uppdraget avbröts. Modellen är tillfälligt upptagen." :
              "Uppdraget avbröts. Modellen svarade inte."}
            <span className="ml-2 text-text-2">Detaljer</span>
          </summary>
          <p className="mt-2 whitespace-pre-wrap [overflow-wrap:anywhere]">{message.text}</p>
        </details>
      </div>
    );
    return (
      <div {...anchor} className={`flex justify-center px-2 ${ring}`} data-testid="system-message">
        <p className="flex max-w-xl items-start gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[13.5px] text-text-2">
          <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span className="whitespace-pre-wrap">{message.text}</span>
        </p>
      </div>
    );
  }

  const slackFrom = message.slack?.from;
  if (slackFrom === "person" || slackFrom === "stranger" || slackFrom === "bot" || slackFrom === "own_bot" || slackFrom === "external_bot") {
    return <SlackOtherMessage message={message} from={slackFrom} anchor={anchor} ring={ring} />;
  }

  if (message.senderType === "user") {
    const addressed = !!groupNames && (message.addressing?.botIds.length ?? 0) > 0;
    const cancelled = !message.runId && message.status === "stopped" && !groupNames && !slackFrom;
    const meta = addressed || slackFrom === "owner" || important || steered || cancelled;
    const time = (className: string) => (
      <time className={`tabular text-[12px] text-text-3 ${className}`} dateTime={message.createdAt} title={formatFull(message.createdAt)}>
        {formatTime(message.createdAt)}
      </time>
    );
    return (
      <div {...anchor} className="group flex flex-col items-end" data-testid="user-message">
        <div className={`flex max-w-[85%] items-end justify-end gap-2 sm:max-w-[75%] ${ring}`}>
          {/* With a mouse the time shows beside the bubble on hover; on a touch screen it is under it. */}
          {time("hidden shrink-0 pb-2 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 md:block")}
          <div className="flex min-w-0 flex-col items-end">
            {message.replyToId && <Quote target={replyTarget} onJump={onJump} />}
            <div className="rounded-2xl rounded-br-md bg-bubble px-4 py-2.5 text-[15px] leading-[1.6] whitespace-pre-wrap [overflow-wrap:anywhere]">
              {message.text}
            </div>
            <FileChips files={message.files} className="mt-1 justify-end" />
          </div>
        </div>
        <div className={`mt-1 flex flex-wrap items-center justify-end gap-x-2 gap-y-0.5 pr-1 text-[12px] text-text-3 ${meta ? "" : "md:hidden"}`}>
          {groupNames && <Addressing message={message} names={groupNames} />}
          {slackFrom === "owner" && <span data-testid="slack-from">Du i Slack</span>}
          {cancelled && <span data-testid="queue-cancelled">Togs bort ur kön</span>}
          {important && <ImportantMark />}
          {steered && (
            <span className="flex items-center gap-1 text-text-3" data-testid="steered-marker">
              <Navigation className="size-3" aria-hidden />
              Uppdaterade uppdraget
            </span>
          )}
          {time("md:hidden")}
        </div>
      </div>
    );
  }

  const streaming = message.status === "streaming";
  const header = showName && !continued;
  const time = (
    <time className="tabular text-[12.5px] text-text-3" dateTime={message.createdAt} title={formatFull(message.createdAt)} data-testid="message-time">
      {formatTime(message.createdAt)}
    </time>
  );
  return (
    <div
      {...anchor}
      className={`group flex gap-3 ${continued ? "-mt-1.5" : "mt-1"}`}
      data-testid="bot-message"
      data-status={message.status}
      data-bot-id={bot.id}
      data-run-id={run && !streaming ? run.id : undefined}
    >
      <div className="w-7 shrink-0 pt-0.5">{!continued && <BotAvatar avatar={bot.avatar} size={28} working={streaming} />}</div>
      <div className={`flex min-w-0 flex-1 flex-col items-start ${ring}`}>
        {header && (
          <div className="mb-1 flex items-baseline gap-2">
            <span className="text-[14px] font-semibold" data-testid="message-sender">
              {bot.name}
            </span>
            {time}
          </div>
        )}
        {message.replyToId && <Quote target={replyTarget} onJump={onJump} />}
        {/* The answer's text in a bubble, like the person's own messages; cards and tool rows stay outside it.
            Wide tables and code scroll sideways inside it (markdown.tsx, .prose-msg pre). */}
        {streaming ? (
          <div className="flex min-w-0 max-w-full items-start gap-1">
            <StreamingReply text={message.text} />
            {onTypingInfo && <LiveInfoMenu onInfo={onTypingInfo} />}
          </div>
        ) : (
          <div
            className={replyStyle}
            data-testid="bot-bubble"
          >
            <AnswerText message={message} run={steered ? undefined : run} highlighted={highlighted} />
          </div>
        )}
        {!streaming && <FileChips files={message.files} className="mt-1.5" />}
        {message.reportDecision && message.status === "complete" && message.senderBotId === bot.id &&
          !readOnly && !groupNames && !message.slack && (!threadKey || threadKey[0] === "messages") && (
            <ReportDecisionCard key={message.id} botId={bot.id} messageId={message.id} decision={message.reportDecision} />
          )}
        <StatusMarker status={message.status} />
        {run && !streaming && run.review && (
          <div className="mt-1 w-full min-w-0 sm:max-w-[85%]">
            <ReviewLine run={run} />
          </div>
        )}
        {groupNames && message.addressing && message.addressing.botIds.length > 0 && (
          <p className="mt-1 flex items-center gap-1 text-[12.5px] text-text-3" data-testid="handover" data-reason={message.addressing.reason}>
            <CornerDownRight className="size-3" aria-hidden />
            Gav ordet till {joinNames(message.addressing.botIds.map((id) => groupNames.get(id) ?? "en bot"))}
          </p>
        )}
        {!streaming && (!readOnly || run || !header) && (
          // The answer's actions and its time: on hover or focus with a mouse, always on a touch screen.
          <div
            className="mt-1 -ml-1.5 flex min-h-7 flex-wrap self-stretch items-center gap-0.5 opacity-100 md:-mb-2 transition-opacity md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100 [&:has([aria-pressed=true])]:opacity-100 [&:has([data-state=open])]:opacity-100"
            data-testid="message-actions"
          >
            {!readOnly && (
              <>
                <FeedbackControls message={message} threadKey={threadKey ?? qk.messages(bot.id)} />
                <IconButton size="sm" label="Svara på meddelandet" onClick={() => onReply(message)}>
                  <CornerUpLeft className="size-3.5" aria-hidden />
                </IconButton>
              </>
            )}
            {run && <AnswerMenu bot={bot} run={run} steps={steps} canSaveSkill={!readOnly && !groupNames && run.status === "completed" && run.botId === bot.id} />}
            {!header && <span className="ml-1.5">{time}</span>}
          </div>
        )}
      </div>
    </div>
  );
});
