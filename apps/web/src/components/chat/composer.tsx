"use client";

import type { Bot, Message } from "@redaktionen/shared";
import { ArrowUp, Square, X } from "lucide-react";
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { excerpt } from "@/lib/format";
import { Button } from "../ui/button";

export type ComposerHandle = { focus: () => void };

type Props = {
  bot: Bot;
  working: boolean;
  replyTo: Message | null;
  onCancelReply: () => void;
  onSend: (text: string) => Promise<boolean>;
  onStop: () => void;
  stopping: boolean;
  error: string | null;
};

/** Enter sends, Shift+Enter is a new line. While the bot works, a message steers the task. */
export const Composer = forwardRef<ComposerHandle, Props>(function Composer(
  { bot, working, replyTo, onCancelReply, onSend, onStop, stopping, error },
  ref,
) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);

  useImperativeHandle(ref, () => ({ focus: () => area.current?.focus() }), []);

  // Drafts survive switching bots.
  useEffect(() => {
    setText(sessionStorage.getItem(`redaktionen:draft:${bot.id}`) ?? "");
  }, [bot.id]);
  useEffect(() => {
    if (text) sessionStorage.setItem(`redaktionen:draft:${bot.id}`, text);
    else sessionStorage.removeItem(`redaktionen:draft:${bot.id}`);
  }, [text, bot.id]);

  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [text]);

  const submit = async () => {
    const t = text.trim();
    if (!t || sending) return;
    setSending(true);
    const ok = await onSend(t);
    setSending(false);
    if (ok) setText("");
    area.current?.focus();
  };

  return (
    <div className="shrink-0 px-3 pb-[max(12px,env(safe-area-inset-bottom))] sm:px-6">
      <div className="mx-auto w-full max-w-3xl">
        {error && (
          <p role="alert" className="mb-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-[13px]">
            {error}
          </p>
        )}
        <div className="rounded-2xl border border-line-strong bg-surface shadow-pop focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/20">
          {replyTo && (
            <div className="flex items-start gap-2 border-b border-line px-3.5 py-2 text-xs text-text-2" data-testid="reply-preview">
              <span className="min-w-0 flex-1 border-l-2 border-line-strong pl-2">
                <span className="font-medium text-text">Svarar på: </span>
                {excerpt(replyTo.text, 120)}
              </span>
              <button type="button" aria-label="Sluta svara" onClick={onCancelReply} className="rounded p-0.5 hover:bg-surface-2">
                <X className="size-3.5" aria-hidden />
              </button>
            </div>
          )}
          <div className="flex items-end gap-2 p-2 pl-3.5">
            <textarea
              ref={area}
              rows={1}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void submit();
                }
                if (e.key === "Escape" && replyTo) onCancelReply();
              }}
              aria-label={working ? `Styr ${bot.name}s pågående uppdrag` : `Meddelande till ${bot.name}`}
              placeholder={working ? "Styr uppdraget …" : `Skriv till ${bot.name} …`}
              className="max-h-60 min-h-[36px] flex-1 resize-none bg-transparent py-1.5 text-[15px] leading-relaxed placeholder:text-text-3 focus:outline-none focus-visible:outline-none"
              data-testid="composer-input"
            />
            {working && (
              <Button
                variant="secondary"
                className="h-9"
                onClick={onStop}
                disabled={stopping}
                aria-label="Stoppa uppdraget"
                data-testid="stop-button"
              >
                <Square className="size-3 fill-current" aria-hidden />
                Stopp
              </Button>
            )}
            <button
              type="button"
              onClick={() => void submit()}
              disabled={!text.trim() || sending}
              aria-label={working ? "Skicka som styrning" : "Skicka"}
              className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-accent text-on-accent transition-opacity hover:bg-accent-hover disabled:opacity-30"
              data-testid="send-button"
            >
              <ArrowUp className="size-4.5" aria-hidden />
            </button>
          </div>
        </div>
        <p className="mt-1.5 hidden text-center text-[11px] text-text-3 sm:block">
          Enter skickar · Shift+Enter ny rad{working ? " · ett meddelande nu styr det pågående uppdraget" : ""}
        </p>
      </div>
    </div>
  );
});
