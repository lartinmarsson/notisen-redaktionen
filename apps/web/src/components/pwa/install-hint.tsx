"use client";

import { BellRing, Download, Share, X } from "lucide-react";
import { useEffect, useState } from "react";
import { isAutomated, isExpoIos, isIos, isStandalone, pushState, registeredPushDevice } from "@/lib/push";
import { useShell } from "../shell/shell-context";
import { Button, IconButton } from "../ui/button";

const SEEN_KEY = "stringer:install-hint";

/** Chrome/Edge's install prompt (not in TypeScript's DOM types). */
interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

/**
 * A one-time hint that the app can be installed: Chrome/Edge's own install prompt behind a button, or on
 * iPhone/iPad the share-sheet steps. Shown once per browser (remembered in localStorage), never in the installed app.
 */
export function InstallHint() {
  const { me, openSettings } = useShell();
  const [offer, setOffer] = useState<"enable" | "repair" | null>(null);
  const pushHint = "stringer:ios-push:" + me.id;
  const dismissPush = () => {
    setOffer(null);
    try { localStorage.setItem(pushHint, "later"); } catch { /* storage disabled */ }
  };
  useEffect(() => {
    if (!isIos() || !isStandalone() || isExpoIos()) return;
    let active = true;
    void (async () => {
      const state = await pushState();
      if (!active || (state !== "on" && state !== "off")) return;
      if (state === "on" && await registeredPushDevice()) {
        if (active) localStorage.removeItem(pushHint);
        return;
      }
      if (active && !localStorage.getItem(pushHint)) setOffer(state === "on" ? "repair" : "enable");
    })().catch(() => undefined); // A network error doesn't mean the user disabled push.
    return () => { active = false; };
  }, [pushHint]);
  const [mode, setMode] = useState<"prompt" | "ios" | null>(null);
  const [prompt, setPrompt] = useState<InstallPromptEvent | null>(null);

  useEffect(() => {
    if (isAutomated() || isStandalone() || isExpoIos()) return;
    let seen = false;
    try {
      seen = localStorage.getItem(SEEN_KEY) !== null;
    } catch {
      seen = true;
    }
    if (seen) return;
    const show = (m: "prompt" | "ios") => {
      setMode(m);
      try {
        localStorage.setItem(SEEN_KEY, new Date().toISOString());
      } catch {
        // private mode: it may show again
      }
    };
    if (isIos()) {
      show("ios");
      return;
    }
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setPrompt(e as InstallPromptEvent);
      show("prompt");
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    return () => window.removeEventListener("beforeinstallprompt", onPrompt);
  }, []);

  useEffect(() => {
    const onInstalled = () => setMode(null);
    window.addEventListener("appinstalled", onInstalled);
    return () => window.removeEventListener("appinstalled", onInstalled);
  }, []);

  if (offer) return (
    <div data-testid="ios-push-offer" className="flex shrink-0 items-center gap-2 border-b border-line bg-accent-soft px-3 py-2 text-[13.5px] text-accent-text">
      <BellRing className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">
        {offer === "repair" ? "Enheten saknar en aktiv pushregistrering." : "Få en notis när en bot behöver dig."}
      </span>
      <Button size="sm" variant="primary" onClick={() => { dismissPush(); openSettings("notifications"); }}>
        {offer === "repair" ? "Kontrollera" : "Visa hur"}
      </Button>
      <IconButton label="Stäng" size="sm" onClick={dismissPush}><X className="size-4" aria-hidden /></IconButton>
    </div>
  );
  if (!mode) return null;
  return (
    <div
      role="status"
      data-testid="install-hint"
      className="flex shrink-0 items-center gap-2 border-b border-line bg-accent-soft px-3 py-1.5 text-[13.5px] text-accent-text"
    >
      {mode === "ios" ? (
        <>
          <Share className="size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">
            Välj Dela → Lägg till på hemskärmen. Öppna sedan ikonen för att slå på pushnotiser.
          </span>
        </>
      ) : (
        <>
          <Download className="size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">Stringer kan installeras som en app, med eget fönster och pushnotiser.</span>
          <Button
            size="sm"
            variant="primary"
            onClick={async () => {
              if (!prompt) return;
              await prompt.prompt();
              await prompt.userChoice.catch(() => undefined);
              setPrompt(null);
              setMode(null);
            }}
          >
            Installera Stringer
          </Button>
        </>
      )}
      <IconButton label="Stäng" size="sm" onClick={() => setMode(null)}>
        <X className="size-3.5" aria-hidden />
      </IconButton>
    </div>
  );
}
