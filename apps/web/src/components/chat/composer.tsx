"use client";

import type { Message, ModelTier } from "@redaktionen/shared";
import { ArrowUp, Check, ChevronDown, Square, X } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { excerpt } from "@/lib/format";
import { TIER_LABELS, TIER_ORDER } from "@/lib/labels";
import { Button } from "../ui/button";

export type ComposerHandle = { focus: () => void };

/** One choice in the @ list of a group's composer. */
export type MentionOption = { id: string; name: string; hint?: string };

type Props = {
  /** Where the draft is kept between visits (a bot's or a group's id). */
  draftKey: string;
  /** Who you write to: "Sälj", or the group's name. */
  targetName: string;
  /** Group chats: typing @ opens a list of these (members and @alla). */
  mentions?: MentionOption[];
  /** Placeholder while nothing runs (default "Skriv till <namn> …"). */
  placeholder?: string;
  /** What the stop button stops (default "Stoppa uppdraget"). */
  stopLabel?: string;
  /** A bot's DM: a discreet choice of tier for the next message (Auto = the bot decides). */
  tierChoice?: boolean;
  working: boolean;
  replyTo: Message | null;
  onCancelReply: () => void;
  onSend: (text: string, tier: ModelTier | null) => Promise<boolean>;
  onStop: () => void;
  stopping: boolean;
  error: string | null;
};

/** Enter sends, Shift+Enter is a new line. While the bot works, a message steers the task. */
export const Composer = forwardRef<ComposerHandle, Props>(function Composer(
  { draftKey, targetName, mentions, placeholder, stopLabel = "Stoppa uppdraget", tierChoice = false, working, replyTo, onCancelReply, onSend, onStop, stopping, error },
  ref,
) {
  const [text, setText] = useState("");
  // The tier holds for the next message only; a steering message keeps the running task's tier.
  const [tier, setTier] = useState<ModelTier | null>(null);
  const [sending, setSending] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  // The @ list: the query typed after "@" at the caret, and the highlighted option.
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [active, setActive] = useState(0);
  const listId = useId();

  useImperativeHandle(ref, () => ({ focus: () => area.current?.focus() }), []);

  // Drafts survive switching bots and groups.
  useEffect(() => {
    setText(sessionStorage.getItem(`redaktionen:draft:${draftKey}`) ?? "");
  }, [draftKey]);
  useEffect(() => {
    if (text) sessionStorage.setItem(`redaktionen:draft:${draftKey}`, text);
    else sessionStorage.removeItem(`redaktionen:draft:${draftKey}`);
  }, [text, draftKey]);

  const options = useMemo(() => {
    if (!mentions || !mention) return [];
    const q = mention.query.toLowerCase();
    return mentions.filter((m) => m.name.toLowerCase().startsWith(q));
  }, [mentions, mention]);
  const listOpen = options.length > 0;

  /** Looks for "@query" right before the caret (at the start or after a space). */
  const findMention = (value: string, caret: number) => {
    if (!mentions) return setMention(null);
    const m = value.slice(0, caret).match(/(^|\s)@([^\s@]*)$/);
    if (!m) return setMention(null);
    setMention({ start: caret - m[2]!.length - 1, query: m[2]! });
    setActive(0);
  };

  const pick = (option: MentionOption) => {
    if (!mention) return;
    const el = area.current;
    const caret = el?.selectionStart ?? text.length;
    const insert = `@${option.name} `;
    const next = text.slice(0, mention.start) + insert + text.slice(caret);
    setText(next);
    setMention(null);
    const pos = mention.start + insert.length;
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(pos, pos);
    });
  };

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
    const ok = await onSend(t, working ? null : tier);
    setSending(false);
    if (ok) {
      setText("");
      setTier(null);
    }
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
          <div className="relative flex items-end gap-2 p-2 pl-3.5">
            {listOpen && (
              <ul
                id={listId}
                role="listbox"
                aria-label="Nämn en bot"
                className="absolute bottom-full left-2 z-30 mb-2 max-h-64 w-64 overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-pop"
                data-testid="mention-list"
              >
                {options.map((o, i) => (
                  <li
                    key={o.id}
                    id={`${listId}-${i}`}
                    role="option"
                    aria-selected={i === active}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      pick(o);
                    }}
                    onMouseEnter={() => setActive(i)}
                    className={`flex cursor-pointer items-baseline gap-2 rounded-md px-2 py-1.5 text-[13.5px] ${i === active ? "bg-surface-3" : ""}`}
                    data-testid="mention-option"
                  >
                    <span className="font-medium">@{o.name}</span>
                    {o.hint && <span className="truncate text-xs text-text-3">{o.hint}</span>}
                  </li>
                ))}
              </ul>
            )}
            <textarea
              ref={area}
              rows={1}
              value={text}
              role={mentions ? "combobox" : undefined}
              aria-expanded={mentions ? listOpen : undefined}
              aria-controls={mentions && listOpen ? listId : undefined}
              aria-autocomplete={mentions ? "list" : undefined}
              aria-activedescendant={listOpen ? `${listId}-${active}` : undefined}
              onChange={(e) => {
                setText(e.target.value);
                findMention(e.target.value, e.target.selectionStart);
              }}
              onClick={(e) => findMention(e.currentTarget.value, e.currentTarget.selectionStart)}
              onBlur={() => setMention(null)}
              onKeyDown={(e) => {
                if (listOpen) {
                  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                    e.preventDefault();
                    const step = e.key === "ArrowDown" ? 1 : -1;
                    setActive((a) => (a + step + options.length) % options.length);
                    return;
                  }
                  if ((e.key === "Enter" || e.key === "Tab") && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    pick(options[Math.min(active, options.length - 1)]!);
                    return;
                  }
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setMention(null);
                    return;
                  }
                }
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void submit();
                }
                if (e.key === "Escape" && replyTo) onCancelReply();
              }}
              aria-label={working ? `Styr ${targetName}s pågående uppdrag` : `Meddelande till ${targetName}`}
              placeholder={working ? "Styr uppdraget …" : (placeholder ?? `Skriv till ${targetName} …`)}
              className="max-h-60 min-h-[36px] flex-1 resize-none bg-transparent py-1.5 text-[15px] leading-relaxed placeholder:text-text-3 focus:outline-none focus-visible:outline-none"
              data-testid="composer-input"
            />
            {tierChoice && !working && <TierChoice value={tier} onChange={setTier} />}
            {working && (
              <Button
                variant="secondary"
                className="h-9"
                onClick={onStop}
                disabled={stopping}
                aria-label={stopLabel}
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
          Enter skickar · Shift+Enter ny rad{mentions ? " · @ nämner en bot" : ""}
          {working ? " · ett meddelande nu styr det pågående uppdraget" : ""}
        </p>
      </div>
    </div>
  );
});

const ITEM =
  "flex h-8 cursor-default items-center gap-2 rounded-md px-2.5 text-[13px] outline-none select-none data-[highlighted]:bg-surface-2";

/** Auto (the bot decides) or Lätt / Standard / Tung for the next message. */
function TierChoice({ value, onChange }: { value: ModelTier | null; onChange: (t: ModelTier | null) => void }) {
  const options: { value: ModelTier | null; label: string; hint: string }[] = [
    { value: null, label: "Auto", hint: "Boten väljer nivå" },
    ...TIER_ORDER.map((t) => ({ value: t, label: TIER_LABELS[t], hint: "Bara för det här meddelandet" })),
  ];
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        className={`inline-flex h-9 shrink-0 items-center gap-0.5 rounded-lg px-2 text-[12.5px] font-medium hover:bg-surface-2 data-[state=open]:bg-surface-2 ${
          value ? "text-accent-text" : "text-text-3"
        }`}
        aria-label={`Nivå för meddelandet: ${value ? TIER_LABELS[value] : "Auto"}`}
        data-testid="tier-choice"
        data-tier={value ?? "auto"}
      >
        {value ? TIER_LABELS[value] : "Auto"}
        <ChevronDown className="size-3" aria-hidden />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content side="top" align="end" sideOffset={6} className="z-50 min-w-[200px] rounded-lg border border-line bg-surface p-1 shadow-pop">
          <DropdownMenu.Label className="px-2.5 py-1 text-[11.5px] text-text-3">Nivå för nästa meddelande</DropdownMenu.Label>
          {options.map((o) => (
            <DropdownMenu.Item key={o.label} className={ITEM} onSelect={() => onChange(o.value)} data-testid="tier-option" data-tier={o.value ?? "auto"}>
              <Check className={`size-3.5 ${o.value === value ? "" : "invisible"}`} aria-hidden />
              <span className="font-medium">{o.label}</span>
              <span className="ml-auto text-[11.5px] text-text-3">{o.hint}</span>
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
