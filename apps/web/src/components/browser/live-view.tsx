"use client";

import type { BrowserLiveClientMessage, BrowserLiveServerMessage, BrowserProfileStatus } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CornerDownLeft, Delete, Globe, Hand, MonitorPlay, Send, TriangleAlert, Undo2 } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { setBrowserStatus, useBrowserLogin } from "@/lib/browser-queries";
import { BROWSER_STATE_LABELS } from "@/lib/labels";
import { useBots } from "@/lib/queries";
import { MenuButton } from "../shell/mobile-top-bar";
import { Button, IconButton } from "../ui/button";
import { TextInput } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { StatusDot } from "../ui/status";
import { LoginRequestCard } from "./login-request-card";

type Frame = { width: number; height: number; url: string };
type Conn = "connecting" | "open" | "closed" | "unauthorized";

/** Keys sent by name; everything else a person types goes as text (never key by key). */
const NAMED_KEYS = new Set([
  "Enter",
  "Tab",
  "Backspace",
  "Delete",
  "Escape",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

/** How long typed characters are gathered before they go as one `text` message. */
const TEXT_FLUSH_MS = 120;

function socketUrl(): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/api/browser/live`;
}

/**
 * The live view's socket (W-03). Nothing that goes out on it is kept: typed text lives only in
 * a short buffer until it is sent, and is never logged, stored or put in the query cache.
 */
type PageFocus = { editable: boolean; password: boolean };

/** How long after a tap a field getting focus on the page still opens the keyboard. */
const TAP_FOCUS_MS = 4000;

function useLiveSocket(onFrame: (data: string, frame: Frame) => void) {
  const qc = useQueryClient();
  const [conn, setConn] = useState<Conn>("connecting");
  const [status, setStatus] = useState<{ browser: BrowserProfileStatus; controlling: boolean } | null>(null);
  const [errors, setErrors] = useState<{ id: number; message: string }[]>([]);
  // What has focus on the page (never anything about the field's content): opens a phone's keyboard.
  const [pageFocus, setPageFocus] = useState<PageFocus>({ editable: false, password: false });
  const socket = useRef<WebSocket | null>(null);
  const frameRef = useRef(onFrame);
  frameRef.current = onFrame;

  useEffect(() => {
    let stopped = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const connect = () => {
      if (stopped) return;
      setConn("connecting");
      const ws = new WebSocket(socketUrl());
      socket.current = ws;
      ws.onopen = () => {
        attempt = 0;
        setConn("open");
      };
      ws.onmessage = (e) => {
        if (typeof e.data !== "string") return;
        let msg: BrowserLiveServerMessage;
        try {
          msg = JSON.parse(e.data) as BrowserLiveServerMessage;
        } catch {
          return;
        }
        if (msg.type === "status") {
          setStatus({ browser: msg.browser, controlling: msg.controlling });
          setBrowserStatus(qc, msg.browser);
        } else if (msg.type === "frame") {
          frameRef.current(msg.data, { width: msg.width, height: msg.height, url: msg.url });
        } else if (msg.type === "focus") {
          setPageFocus({ editable: msg.editable, password: msg.password });
        } else if (msg.type === "error") {
          setErrors((list) => [...list.slice(-2), { id: Date.now() + Math.random(), message: msg.message }]);
        }
      };
      ws.onclose = (e) => {
        if (socket.current === ws) socket.current = null;
        setStatus((s) => (s ? { ...s, controlling: false } : s));
        setPageFocus({ editable: false, password: false });
        if (stopped) return;
        if (e.code === 4401) {
          setConn("unauthorized");
          return;
        }
        setConn("closed");
        attempt++;
        timer = setTimeout(connect, Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5)) * (0.75 + Math.random() * 0.5));
      };
    };
    connect();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      // Closing the socket hands the browser back.
      socket.current?.close();
      socket.current = null;
    };
  }, [qc]);

  const send = useCallback((msg: BrowserLiveClientMessage) => {
    const ws = socket.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }, []);
  const dismissError = (id: number) => setErrors((list) => list.filter((x) => x.id !== id));
  return { conn, status, errors, pageFocus, send, dismissError };
}

/** The page as the hub's browser shows it, drawn frame by frame; input while taken over. */
function Screen({
  controlling,
  pageFocus,
  send,
  register,
}: {
  controlling: boolean;
  pageFocus: PageFocus;
  send: (m: BrowserLiveClientMessage) => void;
  register: (draw: (data: string, frame: Frame) => void) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const frame = useRef<Frame | null>(null);
  const [frames, setFrames] = useState(0);
  const textBuffer = useRef("");
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const moveQueued = useRef<{ x: number; y: number } | null>(null);
  const sink = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  // A touch screen: the keyboard follows the page's focus. Set by the last tap; a mouse clears it.
  const lastTap = useRef(0);
  const [keyboardUp, setKeyboardUp] = useState(false);
  const focusRef = useRef(pageFocus);
  focusRef.current = pageFocus;

  /**
   * On a phone: when a text field on the page gets focus after a tap, the hidden field takes focus
   * so the phone's keyboard comes up, and what is typed goes to the page; when focus leaves the
   * field, the keyboard goes down. A mouse keeps the hidden field focused as before (keys like Tab
   * and the arrows go to the page even without a field).
   */
  useEffect(() => {
    const el = sink.current;
    if (!el || !controlling) return;
    const touch = lastTap.current > 0;
    if (!touch) return;
    if (pageFocus.editable && Date.now() - lastTap.current < TAP_FOCUS_MS) {
      if (document.activeElement !== el) el.focus({ preventScroll: true });
    } else if (!pageFocus.editable && document.activeElement === el) {
      el.blur();
    }
  }, [pageFocus, controlling]);

  // Backspace and Enter from a phone keyboard often come without a key name (key "Unidentified");
  // the input event says what they were. An empty field has nothing to delete, so it is asked first.
  useEffect(() => {
    const el = sink.current;
    if (!el) return;
    const onBeforeInput = (e: InputEvent) => {
      if (!controlling) return;
      const key = e.inputType === "deleteContentBackward" ? "Backspace" : e.inputType === "insertLineBreak" || e.inputType === "insertParagraph" ? "Enter" : null;
      if (!key) return;
      e.preventDefault();
      flushText();
      send({ type: "key", action: "press", key });
    };
    el.addEventListener("beforeinput", onBeforeInput);
    return () => el.removeEventListener("beforeinput", onBeforeInput);
  });

  useEffect(() => {
    let latest = 0;
    register((data, f) => {
      const n = ++latest;
      const img = new Image();
      img.src = `data:image/jpeg;base64,${data}`;
      void img
        .decode()
        .then(() => {
          // An older frame that decoded late never covers a newer one.
          if (n !== latest || !canvas.current) return;
          const c = canvas.current;
          if (c.width !== img.naturalWidth || c.height !== img.naturalHeight) {
            c.width = img.naturalWidth;
            c.height = img.naturalHeight;
          }
          c.getContext("2d")?.drawImage(img, 0, 0);
          frame.current = f;
          setFrames((x) => x + 1);
        })
        .catch(() => undefined);
    });
  }, [register]);

  const flushText = useCallback(() => {
    if (flushTimer.current) clearTimeout(flushTimer.current);
    flushTimer.current = null;
    let text = textBuffer.current;
    textBuffer.current = "";
    while (text) {
      send({ type: "text", text: text.slice(0, 2000) });
      text = text.slice(2000);
    }
  }, [send]);

  useEffect(() => () => {
    if (flushTimer.current) clearTimeout(flushTimer.current);
    textBuffer.current = "";
  }, []);

  /**
   * Text arrives through a hidden field (so ä, å, accents, dead keys, IME and paste all work as
   * typed), is gathered briefly and goes as one `text` message; the field is emptied at once.
   */
  const takeText = () => {
    const el = sink.current;
    if (!el || composing.current) return;
    const v = el.value;
    el.value = "";
    if (!v || !controlling) return;
    textBuffer.current += v;
    if (flushTimer.current) clearTimeout(flushTimer.current);
    flushTimer.current = setTimeout(flushText, TEXT_FLUSH_MS);
  };

  const point = (e: { clientX: number; clientY: number }) => {
    const c = canvas.current;
    const f = frame.current;
    if (!c || !f) return null;
    const r = c.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * f.width;
    const y = ((e.clientY - r.top) / r.height) * f.height;
    return { x: Math.max(0, Math.min(f.width, Math.round(x))), y: Math.max(0, Math.min(f.height, Math.round(y))) };
  };
  const button = (b: number) => (b === 2 ? "right" : b === 1 ? "middle" : "left") as "left" | "right" | "middle";

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!controlling) return;
    // A tap on a touch screen is a click (sent when the finger lifts); the keyboard comes up only
    // when the page says a text field got focus.
    if (e.pointerType !== "mouse") return;
    lastTap.current = 0;
    e.preventDefault();
    sink.current?.focus({ preventScroll: true });
    const p = point(e);
    if (!p) return;
    flushText();
    send({ type: "mouse", action: "down", ...p, button: button(e.button) });
  };
  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!controlling) return;
    const p = point(e);
    if (!p) return;
    flushText();
    if (e.pointerType === "mouse") send({ type: "mouse", action: "up", ...p, button: button(e.button) });
    else {
      lastTap.current = Date.now();
      // Tapping in the field that already has focus: open the keyboard now, while the tap counts as
      // the person's own action (some phones open it only then).
      if (focusRef.current.editable) sink.current?.focus({ preventScroll: true });
      send({ type: "mouse", action: "click", ...p, button: "left" });
    }
  };
  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!controlling || e.pointerType !== "mouse") return;
    const p = point(e);
    if (!p) return;
    const first = moveQueued.current === null;
    moveQueued.current = p;
    if (first) {
      requestAnimationFrame(() => {
        const q = moveQueued.current;
        moveQueued.current = null;
        if (q) send({ type: "mouse", action: "move", ...q });
      });
    }
  };
  const onWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (!controlling) return;
    const p = point(e);
    if (!p) return;
    send({ type: "mouse", action: "wheel", ...p, deltaX: Math.round(e.deltaX), deltaY: Math.round(e.deltaY) });
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!controlling || e.nativeEvent.isComposing) return;
    const mod = e.ctrlKey || e.metaKey || e.altKey;
    // Paste arrives as text through the field.
    if (mod && (e.key === "v" || e.key === "V")) return;
    if (NAMED_KEYS.has(e.key) || (mod && e.key.length === 1)) {
      e.preventDefault();
      flushText();
      const key = mod ? `${e.ctrlKey ? "Control+" : ""}${e.metaKey ? "Meta+" : ""}${e.altKey ? "Alt+" : ""}${e.key}` : e.key;
      send({ type: "key", action: "press", key });
    }
  };

  const f = frame.current;
  return (
    <div className="relative w-full overflow-hidden rounded-lg border border-line bg-surface-2 has-[textarea:focus-visible]:ring-2 has-[textarea:focus-visible]:ring-accent" data-testid="live-screen" data-frames={frames} data-controlling={controlling} data-page-width={f?.width} data-page-height={f?.height}>
      <canvas
        ref={canvas}
        aria-hidden
        className={`block h-auto w-full touch-manipulation ${controlling ? "cursor-default" : "cursor-not-allowed"}`}
        style={f ? { aspectRatio: `${f.width} / ${f.height}` } : { aspectRatio: "16 / 10" }}
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
        onPointerMove={onPointerMove}
        onWheel={onWheel}
        onContextMenu={(e) => controlling && e.preventDefault()}
        // No emulated mouse events after a tap: they would take focus from the hidden field (and
        // with it the keyboard) right after the tap gave it.
        onTouchEnd={(e) => controlling && e.cancelable && e.preventDefault()}
        data-testid="live-canvas"
      />
      {/* Where the keyboard goes while you steer. Never holds what was typed: emptied on every input. */}
      <textarea
        ref={sink}
        tabIndex={controlling ? 0 : -1}
        disabled={!controlling}
        aria-label="Webbsidan. Du styr: det du skriver här går till sidan."
        className="pointer-events-none absolute top-0 left-0 size-px resize-none overflow-hidden border-0 p-0 opacity-0"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        onKeyDown={onKeyDown}
        onInput={takeText}
        onCompositionStart={() => (composing.current = true)}
        onCompositionEnd={() => {
          composing.current = false;
          takeText();
        }}
        onFocus={() => setKeyboardUp(true)}
        onBlur={() => {
          setKeyboardUp(false);
          flushText();
        }}
        data-testid="live-keyboard"
        data-page-focus={pageFocus.editable ? (pageFocus.password ? "password" : "text") : "none"}
      />
      {keyboardUp && lastTap.current > 0 && pageFocus.editable && (
        <p className="absolute right-1.5 bottom-1.5 rounded-md bg-surface/90 px-2 py-0.5 text-[12px] text-text-2 shadow-sm" data-testid="live-keyboard-note">
          {pageFocus.password ? "Lösenordsfält: det du skriver sparas inte" : "Tangentbordet skriver i fältet"}
        </p>
      )}
      {frames === 0 && (
        <div className="absolute inset-0 flex items-center justify-center text-text-3">
          <Spinner className="size-5" label="Väntar på bilden" />
        </div>
      )}
    </div>
  );
}

/** On a phone (or whenever easier): type into a field and send it to the page as text. */
function TypeBar({ send }: { send: (m: BrowserLiveClientMessage) => void }) {
  const [text, setText] = useState("");
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (text) send({ type: "text", text });
    // Not kept: the field is emptied as soon as it is sent.
    setText("");
  };
  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2" data-testid="live-type-bar">
      <label className="min-w-0 flex-1">
        <span className="sr-only">Text till fältet du har tryckt på</span>
        <TextInput
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Skriv här, skicka till sidan"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          data-testid="live-type-input"
        />
      </label>
      <IconButton type="submit" label="Skicka texten" data-testid="live-type-send">
        <Send className="size-4" aria-hidden />
      </IconButton>
      <IconButton type="button" label="Radera ett tecken" onClick={() => send({ type: "key", action: "press", key: "Backspace" })} data-testid="live-key-backspace">
        <Delete className="size-4" aria-hidden />
      </IconButton>
      <IconButton type="button" label="Enter" onClick={() => send({ type: "key", action: "press", key: "Enter" })} data-testid="live-key-enter">
        <CornerDownLeft className="size-4" aria-hidden />
      </IconButton>
    </form>
  );
}

function AddressBar({ url, controlling, send }: { url: string; controlling: boolean; send: (m: BrowserLiveClientMessage) => void }) {
  const [value, setValue] = useState(url);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setValue(url);
  }, [url, editing]);
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const v = value.trim();
        if (!v) return;
        send({ type: "goto", url: /^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v}` });
        setEditing(false);
        (document.activeElement as HTMLElement | null)?.blur();
      }}
    >
      <IconButton type="button" label="Tillbaka" disabled={!controlling} onClick={() => send({ type: "back" })} data-testid="live-back">
        <ArrowLeft className="size-4" aria-hidden />
      </IconButton>
      <label className="relative min-w-0 flex-1">
        <span className="sr-only">Adress</span>
        <Globe className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-text-3" aria-hidden />
        <TextInput
          className="pl-8"
          value={value}
          disabled={!controlling}
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          onFocus={() => setEditing(true)}
          onBlur={() => setEditing(false)}
          onChange={(e) => setValue(e.target.value)}
          data-testid="live-address"
        />
      </label>
    </form>
  );
}

/**
 * Webbläsare (W-03): the person's own browser, live. Watch what a bot does; take over to click
 * and type yourself (the bots wait), then hand back. ?inloggning=<id> opens it taken over, with
 * the bot's login request beside it (W-04).
 */
export function LiveViewPage() {
  const search = useSearchParams();
  const loginId = search.get("inloggning");
  const { login } = useBrowserLogin(loginId);
  const bots = useBots();
  const drawRef = useRef<((data: string, f: Frame) => void) | null>(null);
  const [url, setUrl] = useState("");
  const onFrame = useCallback((data: string, f: Frame) => {
    setUrl(f.url);
    drawRef.current?.(data, f);
  }, []);
  const register = useCallback((draw: (data: string, f: Frame) => void) => {
    drawRef.current = draw;
  }, []);
  const { conn, status, errors, pageFocus, send, dismissError } = useLiveSocket(onFrame);
  const controlling = status?.controlling ?? false;
  const browser = status?.browser ?? null;

  // A login request opens the view taken over: the person is here to log in.
  const autoTaken = useRef(false);
  useEffect(() => {
    if (autoTaken.current || !loginId || !login || login.status !== "pending" || !status || status.controlling) return;
    if (!status.browser.available) return;
    autoTaken.current = true;
    send({ type: "takeover", on: true });
  }, [loginId, login, status, send]);

  const botName = (id: string) => bots.data?.find((b) => b.id === id)?.name ?? "Boten";

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-2 sm:px-4">
        <MenuButton />
        <MonitorPlay className="hidden size-4 text-text-2 sm:block" aria-hidden />
        <h1 className="text-[15px] font-semibold">Webbläsare</h1>
        {browser && (
          <span className="ml-1" data-testid="live-state" data-state={browser.state}>
            <StatusDot
              tone={controlling || browser.takeover ? "attention" : browser.state === "busy" ? "active" : "off"}
              label={controlling ? "Du styr" : browser.takeover ? "Styrs i en annan flik" : BROWSER_STATE_LABELS[browser.state]}
            />
          </span>
        )}
        <span className="ml-auto">
          {browser?.available !== false && (
            <Button
              variant={controlling ? "secondary" : "primary"}
              disabled={conn !== "open" || !browser}
              onClick={() => send({ type: "takeover", on: !controlling })}
              data-testid="live-takeover"
            >
              {controlling ? <Undo2 className="size-4" aria-hidden /> : <Hand className="size-4" aria-hidden />}
              {controlling ? "Lämna tillbaka" : "Ta över"}
            </Button>
          )}
        </span>
      </header>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-6xl flex-col gap-3 px-2 py-3 sm:px-6 sm:py-5 lg:flex-row lg:items-start">
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            {conn === "unauthorized" ? (
              <p role="alert" className="text-sm text-danger">
                Du är inte inloggad. Ladda om sidan.
              </p>
            ) : browser?.available === false ? (
              <p
                role="status"
                className="flex items-start gap-2 rounded-lg border border-attention-line/60 bg-attention-soft px-3 py-2 text-[13.5px] text-attention"
                data-testid="browser-unavailable"
              >
                <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                <span>{browser.unavailableReason ?? "Webbläsaren finns inte på hubben."}</span>
              </p>
            ) : (
              <>
                <p className="text-[13px] text-text-2" data-testid="live-explainer">
                  {controlling
                    ? "Du styr. Botarna väntar tills du lämnar tillbaka, och det du skriver sparas inte."
                    : "Du ser vad som händer. Ta över för att klicka och skriva själv."}
                </p>
                <AddressBar url={url || browser?.url || ""} controlling={controlling} send={send} />
                <div aria-live="polite" className="flex flex-col gap-1.5">
                  {errors.map((e) => (
                    <p
                      key={e.id}
                      role="alert"
                      className="flex items-start gap-2 rounded-lg border border-attention-line/60 bg-attention-soft px-3 py-2 text-[13.5px] text-attention"
                      data-testid="live-error"
                    >
                      <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                      <span className="flex-1">{e.message}</span>
                      <button type="button" className="text-[12.5px] font-medium underline" onClick={() => dismissError(e.id)}>
                        Stäng
                      </button>
                    </p>
                  ))}
                </div>
                <Screen controlling={controlling} pageFocus={pageFocus} send={send} register={register} />
                {controlling && (
                  <div className="pointer-fine:hidden">
                    <TypeBar send={send} />
                  </div>
                )}
                {conn !== "open" && (
                  <p className="text-[13px] text-text-3" role="status">
                    {conn === "connecting" ? "Ansluter …" : "Anslutningen bröts. Försöker igen …"}
                  </p>
                )}
              </>
            )}
          </div>
          <aside className="flex w-full shrink-0 flex-col gap-3 lg:w-80">
            {login && <LoginRequestCard login={login} botName={botName(login.botId)} inLiveView />}
            {browser && browser.available && (
              <section className="rounded-xl border border-line bg-surface px-4 py-3 text-[13.5px]" data-testid="live-who" aria-label="Vem använder webbläsaren">
                <p className="text-[12.5px] font-semibold tracking-wide text-text-3 uppercase">Används av</p>
                <p className="mt-1" data-testid="live-holder">
                  {browser.holder ? browser.holder.botName : "Ingen bot just nu"}
                  {browser.holder && browser.takeover && <span className="text-text-3"> · pausad medan du styr</span>}
                </p>
                {browser.queue.length > 0 && (
                  <>
                    <p className="mt-3 text-[12.5px] font-semibold tracking-wide text-text-3 uppercase">I kö</p>
                    <ol className="mt-1 list-decimal pl-5" data-testid="live-queue">
                      {browser.queue.map((q) => (
                        <li key={q.runId}>{q.botName}</li>
                      ))}
                    </ol>
                  </>
                )}
              </section>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
}
