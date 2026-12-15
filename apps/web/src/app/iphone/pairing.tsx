"use client";

import type { DeviceStart } from "@redaktionen/shared";
import { ArrowUpRight, Check, Copy, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { StringerMark } from "@/components/ui/stringer-mark";

type Screen =
  | { phase: "checking" | "ready" | "starting" | "expired" }
  | { phase: "waiting"; code: string }
  | { phase: "error"; message: string };

// Only this WebView gets the new session, via Set-Cookie on poll. Neither a
// Google token nor a browser cookie crosses the app boundary.
function request(path: string, signal: AbortSignal, data?: object) {
  return fetch("/api/auth/" + path, {
    method: data ? "POST" : "GET",
    credentials: "same-origin", mode: "same-origin", redirect: "error", cache: "no-store",
    ...(data ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) } : {}),
    signal,
  });
}

function isTicket(data: DeviceStart): boolean {
  return /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/.test(data?.code) && /^[a-f0-9]{64}$/.test(data.deviceSecret) &&
    Number.isInteger(data.expiresIn) && data.expiresIn > 0 && data.expiresIn <= 300 &&
    Number.isInteger(data.interval) && data.interval >= 3 && data.interval <= 60;
}

/** One outstanding request. Keep the polling secret in this closure only,
 * never in React state, storage, URLs, navigation parameters or a JS bridge. */
function pairing(render: (screen: Screen) => void) {
  let ticket: { secret: string; expires: number; interval: number } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let current: AbortController | null = null;
  let closed = false;
  const offline = "Jag får ingen kontakt med Stringer. Kontrollera anslutningen och försök igen.";

  function schedule(ms: number) {
    clearTimeout(timer);
    if (ticket && !document.hidden) timer = setTimeout(poll, Math.max(0, Math.min(ms, ticket.expires - Date.now())));
  }

  function stop() {
    clearTimeout(timer);
    current?.abort();
    current = null;
    if (!ticket) return;
    const deviceSecret = ticket.secret;
    ticket = null;
    void request("device/cancel", AbortSignal.timeout(8000), { deviceSecret }).catch(() => undefined);
  }

  async function run(task: (signal: AbortSignal) => Promise<void>) {
    if (closed || current) return;
    const controller = new AbortController();
    current = controller;
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      await task(controller.signal);
    } catch {
      if (current !== controller) return;
      if (ticket) schedule(5000);
      else render({ phase: "error", message: offline });
    } finally {
      clearTimeout(timeout);
      if (current === controller) current = null;
    }
  }

  async function verify(signal: AbortSignal, approved = false) {
    render({ phase: "checking" });
    const response = await request("me", signal);
    const signedIn = response.ok && !!(await response.json()).user?.id;
    signal.throwIfAborted();
    if (signedIn) window.location.replace("/");
    else if (!approved && response.status === 401) render({ phase: "ready" });
    else render({ phase: "error", message: approved ? "Kopplingen kunde inte verifieras. Kontrollera att cookies är tillåtna." : offline });
  }

  function poll() {
    clearTimeout(timer);
    if (closed || current || !ticket || document.hidden) return;
    const active = ticket;
    if (Date.now() >= active.expires) {
      ticket = null;
      render({ phase: "expired" });
      return;
    }
    void run(async (signal) => {
      const response = await request("device/poll", signal, { deviceSecret: active.secret });
      const status = response.ok ? (await response.json()).status : null;
      signal.throwIfAborted();
      if (response.status === 429 || response.status >= 500) {
        const delay = Number(response.headers.get("retry-after")) * 1000;
        schedule(Math.max(active.interval, Number.isFinite(delay) && delay > 0 ? delay : 5000));
      } else if (status === "pending") {
        schedule(active.interval);
      } else {
        ticket = null;
        if (status === "approved") await verify(signal, true);
        else if (response.status === 410) render({ phase: "expired" });
        else render({ phase: "error", message: offline });
      }
    });
  }

  function start() {
    if (ticket) return;
    void run(async (signal) => {
      render({ phase: "starting" });
      const response = await request("device/start", signal, { client: "ios" });
      const data: DeviceStart = response.ok ? await response.json() : null;
      signal.throwIfAborted();
      if (!data || !isTicket(data)) {
        render({ phase: "error", message: response.status === 429 ? "För många försök. Vänta en minut och försök igen." : offline });
        return;
      }
      ticket = { secret: data.deviceSecret, expires: Date.now() + data.expiresIn * 1000, interval: data.interval * 1000 };
      render({ phase: "waiting", code: data.code });
      schedule(ticket.interval);
    });
  }

  const check = () => void run(verify);
  const resume = () => {
    if (document.hidden) clearTimeout(timer);
    else if (ticket) poll();
  };
  document.addEventListener("visibilitychange", resume);
  window.addEventListener("pageshow", resume);
  window.addEventListener("focus", resume);
  check();
  return {
    start, check,
    cancel() { stop(); render({ phase: "ready" }); },
    dispose() {
      closed = true;
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("pageshow", resume);
      window.removeEventListener("focus", resume);
      stop();
    },
  };
}

export function IPhonePairing() {
  const controls = useRef<ReturnType<typeof pairing> | null>(null);
  const [screen, setScreen] = useState<Screen>({ phase: "checking" });
  const [copy, setCopy] = useState<"ready" | "copied" | "manual">("ready");
  useEffect(() => {
    const client = pairing(setScreen);
    controls.current = client;
    return () => { controls.current = null; client.dispose(); };
  }, []);

  return (
    <section className="w-full max-w-[390px] rounded-[24px] border border-line bg-surface px-5 py-7 text-center shadow-pop sm:px-8 dark:border-white/15" data-testid="iphone-pairing">
      <div className="flex items-center justify-center gap-2 text-[23px] font-bold tracking-tight">
        <StringerMark size={34} />Stringer
      </div>
      {screen.phase === "checking" || screen.phase === "starting" ? (
        <p role="status" className="mt-6 flex items-center justify-center gap-2 text-sm text-text-2">
          <Spinner />{screen.phase === "checking" ? "Kontrollerar inloggningen" : "Hämtar en kod"}
        </p>
      ) : screen.phase === "waiting" ? (
        <>
          <h1 className="mt-6 text-xl font-semibold tracking-tight">Din engångskod</h1>
          <p className="mt-2 text-sm leading-6 text-text-2">Kopiera koden och klistra in den i webbläsaren. Godkänn och gå sedan direkt tillbaka till appen.</p>
          <div className="my-5 flex flex-wrap items-center justify-center gap-x-3 rounded-xl border border-line bg-surface-2 px-2 py-2">
            <code className="py-1 font-mono text-xl font-semibold tracking-wider select-all" data-testid="iphone-code">{screen.code}</code>
            <Button className="h-11" variant="ghost" onClick={async () => {
              try { await navigator.clipboard.writeText(screen.code); setCopy("copied"); }
              catch { setCopy("manual"); }
            }}>
              {copy === "copied" ? <Check className="size-4 text-ok" aria-hidden /> : <Copy className="size-4" aria-hidden />}
              {copy === "copied" ? "Kopierad" : "Kopiera"}
            </Button>
            {copy === "manual" && <span role="status" className="text-xs text-text-2">Håll inne på koden för att kopiera den.</span>}
          </div>
          <a href="/koppla-app" className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-lg bg-accent px-3 font-medium text-on-accent hover:bg-accent-hover">
            Öppna webbläsaren <ArrowUpRight className="size-4" aria-hidden />
          </a>
          <p className="mt-3 text-xs text-text-3">Koden gäller i fem minuter. Dela den aldrig med någon.</p>
          <Button className="mt-1 h-11" variant="ghost" onClick={() => controls.current?.cancel()}>Avbryt</Button>
        </>
      ) : screen.phase === "error" ? (
        <>
          <p className="my-5 text-sm text-text-2" role="alert">{screen.message}</p>
          <Button size="lg" className="w-full" onClick={() => controls.current?.check()}>Försök igen</Button>
        </>
      ) : (
        <>
          <h1 className="mt-6 text-xl font-semibold tracking-tight">Koppla din iPhone</h1>
          <p className="mt-2 text-sm leading-6 text-text-2" role="status">
            {screen.phase === "expired" ? "Koden har gått ut eller nekats. Hämta en ny kod för att försöka igen."
              : "Använd en engångskod för att logga in med ditt jobbkonto och komma till dina bots."}
          </p>
          <Button variant="primary" size="lg" className="mt-6 w-full" onClick={() => { setCopy("ready"); controls.current?.start(); }}>
            {screen.phase === "expired" ? "Hämta ny kod" : "Hämta engångskod"}
          </Button>
          <p className="mt-4 flex items-center justify-center gap-1.5 text-xs text-text-3">
            <ShieldCheck className="size-4 shrink-0" aria-hidden />Du godkänner i webbläsaren.
          </p>
        </>
      )}
    </section>
  );
}
