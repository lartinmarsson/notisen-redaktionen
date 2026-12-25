"use client";

import type { Message, ModelTier } from "@redaktionen/shared";
import { ArrowUp, Check, ChevronDown, CircleAlert, Flag, Paperclip, X } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { type ClipboardEvent, forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { excerpt } from "@/lib/format";
import { errorMessage, UPLOAD_MAX_BYTES, uploadWorkspaceFile } from "@/lib/api";
import { formatBytes } from "@/lib/skills-queries";
import { TIER_LABELS, TIER_ORDER } from "@/lib/labels";
import { DRAFT_PREFIX, holdUntilSettled, rememberDraft, useUpdateGuard } from "@/lib/update-guard";
import { Spinner } from "../ui/spinner";
import { Dictation } from "./dictation";

export type ComposerHandle = { focus: () => void; addFiles: (files: File[]) => void; insertPrompt: (prompt: string) => void };

function readDraft(key: string) {
  try { return sessionStorage.getItem(key) ?? ""; } catch { return ""; }
}

function saveDraft(key: string, value: string) {
  try {
    if (value) sessionStorage.setItem(key, value);
    else sessionStorage.removeItem(key);
    rememberDraft(key, !!value);
    return true;
  } catch {
    // Keep the editor usable when the browser disallows storage.
    return !value;
  }
}

/** The hub's limit per uploaded file (WORKSPACE_UPLOAD_MAX_BYTES), shown as a hint; the hub enforces it. */
export const UPLOAD_LIMIT_TEXT = `högst ${UPLOAD_MAX_BYTES / 1024 / 1024} MB per fil`;
const MAX_FILES = 10;

type Attachment = {
  id: string;
  name: string;
  size: number;
  /** 0–1 while uploading. */
  progress: number;
  /** The workspace path once uploaded. */
  path: string | null;
  error: string | null;
  abort: AbortController;
  /** A picture: a small preview (an object URL, revoked when the chip goes). */
  preview: string | null;
};

const IMAGE_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

/**
 * A pasted screenshot (Win+Shift+S) comes as "image.png": it gets a readable name with the time, e.g.
 * skarmklipp-20261214-101500.png. Files copied from a folder keep their names.
 */
export function pastedName(file: File, at: Date, n: number): string {
  const ext = IMAGE_EXT[file.type];
  if (!ext || (file.name && !/^image\.\w+$/i.test(file.name))) return file.name || "fil";
  const p = (v: number) => String(v).padStart(2, "0");
  const stamp = `${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}`;
  return `skarmklipp-${stamp}${n > 0 ? `-${n + 1}` : ""}.${ext}`;
}

/** Uploads land in their own folder per upload, so a file never replaces an earlier one with the same name. */
function uploadPath(name: string): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-");
  const safe = name.replace(/[\\/]/g, "_").slice(0, 120) || "fil";
  return `bifogat/${stamp}-${Math.random().toString(36).slice(2, 6)}/${safe}`;
}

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
  /** The current job can be stopped, but a normal message starts a separate job. */
  queueNext?: boolean;
  allowIndependent?: boolean;
  replyTo: Message | null;
  onCancelReply: () => void;
  onSend: (text: string, tier: ModelTier | null, files: string[], important: boolean, independent?: boolean) => Promise<boolean>;
  /** A bot's DM: "Viktigt" for the next message (the answer gets the independent review). */
  importantChoice?: boolean;
  /** A bot's DM: the paperclip (files go to your workspace and are attached). Never in groups. */
  attachments?: boolean;
  onStop: () => void;
  stopping: boolean;
  error: string | null;
  /** Called on every edit of the text (a bot's DM warms the bot's connectors; it throttles itself). */
  onTyping?: () => void;
};

/** Enter sends, Shift+Enter is a new line. Only steering shares the current job's tier. */
export const Composer = forwardRef<ComposerHandle, Props>(function Composer(
  { draftKey, targetName, mentions, placeholder, stopLabel = "Stoppa uppdraget", tierChoice = false, importantChoice = false, attachments = false, working, queueNext: queuedByDefault = false, allowIndependent, replyTo, onCancelReply, onSend, onStop, stopping, error, onTyping },
  ref,
) {
  const [independent, setIndependent] = useState(false);
  const queueNext = working && (queuedByDefault || independent);
  const steering = working && !queueNext;
  const storageKey = DRAFT_PREFIX + draftKey;
  const [text, setText] = useState(() => readDraft(storageKey));
  const [unsaved, setUnsaved] = useState(false);
  // The tier holds for the next message only; a steering message keeps the running task's tier.
  const [tier, setTier] = useState<ModelTier | null>(null);
  // "Viktigt" holds for the next message only, like the tier.
  const [important, setImportant] = useState(false);
  const [sending, setSending] = useState(false);
  const [dictating, setDictating] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  // The @ list: the query typed after "@" at the caret, and the highlighted option.
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [active, setActive] = useState(0);
  const listId = useId();

  const [files, setFiles] = useState<Attachment[]>([]);
  const [fileNote, setFileNote] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const patchFile = (id: string, p: Partial<Attachment>) => setFiles((fs) => fs.map((f) => (f.id === id ? { ...f, ...p } : f)));

  const addFiles = (list: File[]) => {
    if (!attachments || list.length === 0) return;
    setFileNote(null);
    const room = MAX_FILES - files.length;
    if (list.length > room) setFileNote(`Högst ${MAX_FILES} filer per meddelande.`);
    for (const file of list.slice(0, Math.max(0, room))) {
      const preview = IMAGE_EXT[file.type] ? URL.createObjectURL(file) : null;
      const a: Attachment = { id: crypto.randomUUID(), name: file.name, size: file.size, progress: 0, path: null, error: null, abort: new AbortController(), preview };
      setFiles((fs) => [...fs, a]);
      holdUntilSettled("transfer", uploadWorkspaceFile(uploadPath(file.name), file, (progress) => patchFile(a.id, { progress }), a.abort.signal))
        .then((res) => patchFile(a.id, { path: res.file.path, progress: 1 }))
        .catch((err: unknown) => {
          if (a.abort.signal.aborted) return;
          patchFile(a.id, { error: errorMessage(err) });
        });
    }
  };
  const removeFile = (a: Attachment) => {
    a.abort.abort();
    if (a.preview) URL.revokeObjectURL(a.preview);
    setFiles((fs) => fs.filter((f) => f.id !== a.id));
  };
  // The previews of chips still there when the composer goes (another bot, another page).
  const previews = useRef<string[]>([]);
  previews.current = files.flatMap((f) => (f.preview ? [f.preview] : []));
  useEffect(() => () => previews.current.forEach((u) => URL.revokeObjectURL(u)), []);

  /**
   * Ctrl+V with files on the clipboard (a screenshot from Win+Shift+S, files copied in a folder) attaches them.
   * Text on the clipboard pastes as text and nothing is attached: Word and Excel also put a picture of the
   * copied text there. Without attachments (groups) paste is left alone.
   */
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!attachments) return;
    const data = e.clipboardData;
    if (data.getData("text/plain").trim()) return;
    const pasted = Array.from(data.items)
      .filter((i) => i.kind === "file")
      .map((i) => i.getAsFile())
      .filter((f): f is File => f !== null);
    if (pasted.length === 0) return;
    e.preventDefault();
    const at = new Date();
    addFiles(
      pasted.map((f, n) => {
        const name = pastedName(f, at, n);
        return name === f.name ? f : new File([f], name, { type: f.type, lastModified: f.lastModified });
      }),
    );
  };
  const uploading = files.some((f) => !f.path && !f.error);
  const ready = files.filter((f) => f.path).map((f) => f.path!);

  // Only plain text survives reload. Keep the current page until the rest is handled.
  useUpdateGuard(dictating ? "voice" : sending ? "sending" : uploading ? "transfer" : files.length ? "files"
    : unsaved || tier || important || replyTo ? "edit" : null);

  useImperativeHandle(ref, () => ({
    focus: () => area.current?.focus(),
    addFiles,
    insertPrompt: (prompt) => {
      setText((draft) => draft ? `${draft}\n${prompt}` : prompt);
      area.current?.focus();
      onTyping?.();
    },
  }));

  // Each thread mounts its own composer. Persist before navigation, even for an immediate switch.
  useLayoutEffect(() => { setUnsaved(!saveDraft(storageKey, text)); }, [storageKey, text]);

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
    // A message needs words; files alone get a plain line saying so.
    const t = text.trim() || (ready.length ? (ready.length === 1 ? "Här är en fil." : "Här är filerna.") : "");
    if (!t || sending || uploading || dictating) return;
    setSending(true);
    const ok = await holdUntilSettled("sending", onSend(t, steering ? null : tier, ready, importantChoice && important, independent));
    setSending(false);
    if (ok) {
      setIndependent(false);
      // The reply may arrive after navigation, or after the user started a new draft.
      if (readDraft(storageKey) === text) saveDraft(storageKey, "");
      setText((draft) => draft === text ? "" : draft);
      setTier(null);
      setImportant(false);
      for (const f of files) if (f.preview) URL.revokeObjectURL(f.preview);
      setFiles((current) => current.filter((f) => !files.some((sent) => sent.id === f.id)));
      setFileNote(null);
    }
    if (document.activeElement === document.body || document.activeElement?.closest('[data-testid="composer-card"]')) {
      area.current?.focus();
    }
  };

  return (
    <div className="shrink-0 px-3 pb-[max(12px,env(safe-area-inset-bottom))] sm:px-6">
      <div className="mx-auto w-full max-w-3xl">
        {error && (
          <p role="alert" className="mb-2 flex items-start gap-2 rounded-xl border border-danger/25 bg-danger-soft px-3 py-2 text-[13.5px]">
            <CircleAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
            {error}
          </p>
        )}
        <div className="rounded-2xl border border-line bg-surface shadow-card transition-shadow focus-within:border-accent/45 focus-within:shadow-pop focus-within:ring-4 focus-within:ring-accent/10" data-testid="composer-card" data-stringer-composer="">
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
          {files.length > 0 && (
            <ul className="flex flex-wrap gap-1.5 border-b border-line px-3 py-2" aria-label="Bifogade filer" data-testid="composer-files">
              {files.map((f) => (
                <li
                  key={f.id}
                  className={`relative flex h-9 max-w-full items-center gap-2 overflow-hidden rounded-lg border px-2.5 text-[13px] ${
                    f.error ? "border-danger/40 bg-danger-soft" : "border-line bg-surface-2"
                  }`}
                  data-testid="composer-file"
                  data-state={f.error ? "error" : f.path ? "done" : "uploading"}
                >
                  {!f.path && !f.error && (
                    <span className="absolute inset-y-0 left-0 bg-accent/15" style={{ width: `${Math.round(f.progress * 100)}%` }} aria-hidden />
                  )}
                  {f.preview && (
                    <img src={f.preview} alt="" className="relative size-6 shrink-0 rounded object-cover" data-testid="composer-file-preview" />
                  )}
                  <span className="relative min-w-0 truncate font-medium">{f.name}</span>
                  <span className="tabular relative shrink-0 text-text-3">
                    {f.error ? "" : f.path ? formatBytes(f.size) : `${Math.round(f.progress * 100)} %`}
                  </span>
                  <button type="button" onClick={() => removeFile(f)} aria-label={`Ta bort ${f.name}`} className="relative rounded p-0.5 hover:bg-surface-3">
                    <X className="size-3.5" aria-hidden />
                  </button>
                  {f.error && (
                    <span role="alert" className="sr-only">
                      {f.name}: {f.error}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {(files.some((f) => f.error) || fileNote) && (
            <div className="border-b border-line px-3.5 py-1.5 text-[13px] text-danger" data-testid="composer-file-error">
              {files
                .filter((f) => f.error)
                .map((f) => (
                  <p key={f.id}>
                    {f.name}: {f.error}
                  </p>
                ))}
              {fileNote && <p>{fileNote}</p>}
            </div>
          )}
          {(allowIndependent || independent) && (
            <div className="flex items-center gap-1 px-3 pt-2" role="group" aria-label="Skicka meddelandet som">
              {[false, true].map(separate => (
                <button key={String(separate)} type="button" aria-pressed={independent === separate}
                  className="rounded-full px-3 py-1.5 text-xs font-medium text-text-2 hover:bg-surface-2 aria-pressed:bg-accent-soft aria-pressed:text-accent-text"
                  disabled={sending} onClick={() => { setIndependent(separate); area.current?.focus(); }}>
                  {separate ? "Eget uppdrag" : !working ? "Meddelande" : queuedByDefault ? "Nästa meddelande" : "Styr pågående"}
                </button>
              ))}
            </div>
          )}
          <div className="relative flex flex-wrap items-end gap-x-1 gap-y-1 p-2.5 pl-4 sm:flex-nowrap sm:gap-2">
            {attachments && (
              <>
                <input
                  ref={picker}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    addFiles(Array.from(e.target.files ?? []));
                    e.target.value = "";
                  }}
                  data-testid="composer-file-input"
                />
                <button
                  type="button"
                  onClick={() => picker.current?.click()}
                  aria-label={`Bifoga filer (${UPLOAD_LIMIT_TEXT})`}
                  title={`Bifoga filer, eller dra hit dem. ${UPLOAD_LIMIT_TEXT[0]!.toUpperCase()}${UPLOAD_LIMIT_TEXT.slice(1)}, högst ${MAX_FILES} filer per meddelande.`}
                  className="-ml-1.5 inline-flex size-9 shrink-0 items-center justify-center rounded-full text-text-2 hover:bg-surface-2 hover:text-text"
                  data-testid="composer-attach"
                >
                  <Paperclip className="size-4" aria-hidden />
                </button>
              </>
            )}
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
                    className={`flex cursor-pointer items-baseline gap-2 rounded-md px-2 py-1.5 text-[14px] ${i === active ? "bg-surface-3" : ""}`}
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
                onTyping?.();
              }}
              onClick={(e) => findMention(e.currentTarget.value, e.currentTarget.selectionStart)}
              onPaste={onPaste}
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
              aria-label={queueNext ? `Köa ett meddelande till ${targetName}` : steering ? `Styr ${targetName}s pågående uppdrag` : `Meddelande till ${targetName}`}
              placeholder={independent && working ? "Nytt uppdrag i kö …" : queueNext ? "Nästa meddelande köas …" : steering ? "Styr uppdraget …" : (placeholder ?? `Skriv till ${targetName} …`)}
              className="order-first max-h-[min(30dvh,15rem)] min-h-[38px] min-w-0 basis-full resize-none bg-transparent py-2 text-base leading-relaxed placeholder:truncate placeholder:text-text-3 focus:outline-none focus-visible:outline-none sm:order-none sm:flex-1 sm:text-[15px]"
              data-testid="composer-input"
            />
            <Dictation busy={setDictating} disabled={sending} onText={(words) => {
              setText((draft) => draft ? draft + (draft.match(/\s$/) ? "" : " ") + words : words);
              area.current?.focus();
            }} />
            {tierChoice && !steering && <TierChoice value={tier} onChange={setTier} />}
            {importantChoice && <ImportantToggle on={important} onChange={setImportant} />}
            {working && (
              <button
                type="button"
                onClick={onStop}
                disabled={stopping}
                aria-label={stopLabel}
                title={stopLabel}
                className="ml-auto inline-flex size-9 shrink-0 items-center justify-center rounded-full text-text-2 transition-colors hover:bg-surface-2 hover:text-text disabled:opacity-50 sm:ml-0"
                data-testid="stop-button"
              >
                <span className="relative grid place-items-center" aria-hidden>
                  <Spinner className="size-5" />
                  <span className="absolute size-2 rounded-[2px] bg-current" />
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void submit()}
              disabled={(!text.trim() && ready.length === 0) || sending || uploading || dictating}
              aria-label={queueNext ? "Lägg meddelandet i kö" : steering ? "Skicka som styrning" : "Skicka"}
              aria-busy={sending}
              className={`inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-accent text-on-accent transition-opacity hover:bg-accent-hover ${sending ? "" : "disabled:opacity-35"} ${working ? "" : "ml-auto sm:ml-0"}`}
              data-testid="send-button"
            >
              {sending ? <Spinner className="size-4.5" /> : <ArrowUp className="size-4.5" aria-hidden />}
            </button>
          </div>
        </div>
        {/* At most about 60 characters, and none on a phone; files are explained on the paperclip. */}
        {sending ? <SendProgress /> : <p className="mt-1.5 hidden text-center text-[11px] text-text-3 sm:[@media(min-height:521px)]:block" data-testid="composer-hint">
          {independent && working ? "Enter köar ett eget uppdrag · Shift+Enter ny rad"
            : queueNext ? "Enter köar meddelandet tills uppdraget är klart · Shift+Enter ny rad"
            : steering ? "Enter styr det pågående uppdraget · Shift+Enter ny rad" : `Enter skickar · Shift+Enter ny rad${mentions ? " · @ nämner en bot" : ""}`}
        </p>}
      </div>
    </div>
  );
});

// Until the POST returns, neither delivery nor a place in the queue is certain.
// Reuse the hint line. On narrow screens the spinner suffices for short sends.
function SendProgress() {
  const [delayed, setDelayed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setDelayed(true), 3_000);
    return () => clearTimeout(timer);
  }, []);
  return (
    <p role="status" data-testid="send-progress"
      className={`mt-1.5 text-center text-[11px] text-text-2 ${delayed ? "" : "sr-only sm:[@media(min-height:521px)]:not-sr-only"}`}>
      {delayed ? "Väntar på bekräftelse från Stringer …" : "Skickar …"}
    </p>
  );
}

/** "Viktigt": the next answer is reviewed by a model from another maker before it is delivered. */
function ImportantToggle({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label="Viktigt: granskas av en annan modell innan du får svaret"
      title="Granskas av en annan modell innan du får svaret"
      onClick={() => onChange(!on)}
      className={`inline-flex h-9 shrink-0 items-center gap-1 rounded-full px-2 text-[13px] font-medium transition-colors sm:px-2.5 ${
        on ? "bg-attention-soft text-attention ring-1 ring-attention-line/60" : "text-text-3 hover:bg-surface-2 hover:text-text"
      }`}
      data-testid="composer-important"
      data-on={on || undefined}
    >
      <Flag className={`size-3.5 ${on ? "fill-current" : ""}`} aria-hidden />
      <span className="hidden sm:inline">Viktigt</span>
    </button>
  );
}

const ITEM =
  "flex h-8 cursor-default items-center gap-2 rounded-md px-2.5 text-[13.5px] outline-none select-none data-[highlighted]:bg-surface-2";

/** Auto (the bot decides) or Lätt / Standard / Tung for the next message. */
function TierChoice({ value, onChange }: { value: ModelTier | null; onChange: (t: ModelTier | null) => void }) {
  const options: { value: ModelTier | null; label: string; hint: string }[] = [
    { value: null, label: "Auto", hint: "Boten väljer nivå" },
    ...TIER_ORDER.map((t) => ({ value: t, label: TIER_LABELS[t], hint: "Bara för det här meddelandet" })),
  ];
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        className={`inline-flex h-9 shrink-0 items-center gap-0.5 rounded-lg px-2 text-[13px] font-medium hover:bg-surface-2 data-[state=open]:bg-surface-2 ${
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
          <DropdownMenu.Label className="px-2.5 py-1 text-[12px] text-text-3">Nivå för nästa meddelande</DropdownMenu.Label>
          {options.map((o) => (
            <DropdownMenu.Item key={o.label} className={ITEM} onSelect={() => onChange(o.value)} data-testid="tier-option" data-tier={o.value ?? "auto"}>
              <Check className={`size-3.5 ${o.value === value ? "" : "invisible"}`} aria-hidden />
              <span className="font-medium">{o.label}</span>
              <span className="ml-auto text-[12px] text-text-3">{o.hint}</span>
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
