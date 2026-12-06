"use client";

import type { Bot, Message } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { CircleAlert, CornerUpLeft, Info, Navigation, RefreshCw, Square, ThumbsDown, ThumbsUp } from "lucide-react";
import Link from "next/link";
import { memo, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { excerpt, formatFull, formatTime } from "@/lib/format";
import { upsertMessage } from "@/lib/realtime-cache";
import { BotAvatar } from "../ui/avatar";
import { Button, IconButton } from "../ui/button";
import { TextArea } from "../ui/field";
import { Markdown } from "./markdown";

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

function FeedbackControls({ message, botId }: { message: Message; botId: string }) {
  const qc = useQueryClient();
  const [commenting, setCommenting] = useState(false);
  const [comment, setComment] = useState("");
  const [error, setError] = useState<string | null>(null);
  const rating = message.feedback?.rating ?? null;

  const send = async (r: "up" | "down", text?: string) => {
    setError(null);
    try {
      const res = await api.feedback(message.id, { rating: r, comment: text?.trim() ? text.trim() : null });
      upsertMessage(qc, botId, res.message);
      if (res.followUp) upsertMessage(qc, botId, res.followUp);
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

/**
 * The hub's message when a connector needs its owner to sign in again. The message carries no
 * structured marker, so it is recognised by its wording (apps/hub connectors service, needsAuthText).
 */
const NEEDS_AUTH = /^Jag kommer inte åt (.+?) just nu: inloggningen behöver förnyas\./;

function ReconnectAction({ text }: { text: string }) {
  const m = NEEDS_AUTH.exec(text);
  if (!m) return null;
  return (
    <Link
      href="/kopplingar"
      data-testid="message-reconnect"
      className="mt-2 inline-flex h-8 items-center gap-1.5 rounded-lg border border-attention-line bg-attention-soft px-3 text-[13px] font-medium text-attention hover:opacity-90"
    >
      <RefreshCw className="size-3.5" aria-hidden />
      Koppla om {m[1]}
    </Link>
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

type Props = {
  message: Message;
  bot: Bot;
  steered: boolean;
  replyTarget: Message | undefined;
  highlighted: boolean;
  /** Bot messages directly after another bot message hide the name row. */
  continued: boolean;
  onReply: (m: Message) => void;
  onJump: (id: string) => void;
};

export const MessageItem = memo(function MessageItem({
  message,
  bot,
  steered,
  replyTarget,
  highlighted,
  continued,
  onReply,
  onJump,
}: Props) {
  const anchor = { id: `msg-${message.id}`, "data-message-id": message.id };
  const ring = highlighted ? "ring-2 ring-accent/60 ring-offset-2 ring-offset-bg rounded-xl" : "";

  if (message.senderType === "system") {
    return (
      <div {...anchor} className={`flex justify-center px-2 ${ring}`} data-testid="system-message">
        <p className="flex max-w-xl items-start gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[13px] text-text-2">
          <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span className="whitespace-pre-wrap">{message.text}</span>
        </p>
      </div>
    );
  }

  if (message.senderType === "user") {
    return (
      <div {...anchor} className="group flex flex-col items-end" data-testid="user-message">
        <div className={`max-w-[85%] sm:max-w-[75%] ${ring}`}>
          {message.replyToId && <Quote target={replyTarget} onJump={onJump} />}
          <div className="rounded-2xl rounded-br-md bg-surface-3 px-3.5 py-2 text-[14.5px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
            {message.text}
          </div>
        </div>
        <div className="mt-0.5 flex items-center gap-2 pr-1 text-[11.5px] text-text-3">
          {steered && (
            <span className="flex items-center gap-1 text-accent-text" data-testid="steered-marker">
              <Navigation className="size-3" aria-hidden />
              Styrde det pågående uppdraget
            </span>
          )}
          <time dateTime={message.createdAt} title={formatFull(message.createdAt)}>
            {formatTime(message.createdAt)}
          </time>
        </div>
      </div>
    );
  }

  const streaming = message.status === "streaming";
  return (
    <div {...anchor} className={`group flex gap-2.5 ${continued ? "" : "mt-1"}`} data-testid="bot-message" data-status={message.status}>
      <div className="w-7 shrink-0 pt-0.5">{!continued && <BotAvatar avatar={bot.avatar} size={26} />}</div>
      <div className={`min-w-0 flex-1 ${ring}`}>
        {!continued && (
          <div className="mb-0.5 flex items-baseline gap-2">
            <span className="text-[13px] font-semibold">{bot.name}</span>
            <time className="text-[11.5px] text-text-3" dateTime={message.createdAt} title={formatFull(message.createdAt)}>
              {formatTime(message.createdAt)}
            </time>
          </div>
        )}
        {message.replyToId && <Quote target={replyTarget} onJump={onJump} />}
        <div className="text-[14.5px] leading-relaxed" aria-busy={streaming}>
          {message.text ? <Markdown text={message.text} /> : streaming ? null : <span className="text-text-3">(tomt svar)</span>}
          {streaming && <span className="stream-caret" aria-label="Skriver …" />}
        </div>
        <StatusMarker status={message.status} />
        {!streaming && <ReconnectAction text={message.text} />}
        {!streaming && (
          <div className="mt-0.5 -ml-1.5 flex flex-wrap items-center gap-0.5 opacity-100 transition-opacity md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100 [&:has([aria-pressed=true])]:opacity-100">
            <FeedbackControls message={message} botId={bot.id} />
            <IconButton size="sm" label="Svara på meddelandet" onClick={() => onReply(message)}>
              <CornerUpLeft className="size-3.5" aria-hidden />
            </IconButton>
          </div>
        )}
      </div>
    </div>
  );
});
