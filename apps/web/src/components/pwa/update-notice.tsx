"use client";

import { useIsMutating, useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCw, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ConnectionState } from "@/lib/realtime";
import { useDesktopStatus } from "@/lib/desktop-updates";
import { isRelease, type Release } from "@/lib/release";
import { hasDrafts, updateBlocked, useHasDrafts, useUpdateBlock, useUpdateGuard } from "@/lib/update-guard";
import { Button, IconButton } from "../ui/button";
import { StringerMark } from "../ui/stringer-mark";
import { ReleaseHistory } from "./release-history";

type Version = { buildId: string; release?: Release };
const seenKey = "stringer:seen-release";
const current = process.env.STRINGER_BUILD_ID;
const reasons = {
  voice: "Avsluta dikteringen först.",
  transfer: "En fil laddas upp.",
  files: "Skicka eller ta bort bilagorna först.",
  edit: "Du har osparade ändringar.",
  dialog: "Stäng dialogrutan först.",
  sending: "Väntar på att allt ska sparas.",
};

async function readVersion({ signal }: { signal: AbortSignal }): Promise<Version> {
  const request = new AbortController();
  const cancel = () => request.abort();
  signal.addEventListener("abort", cancel, { once: true });
  const timer = window.setTimeout(cancel, 6000);
  try {
    const response = await fetch("/version", {
      cache: "no-store", credentials: "omit", redirect: "error", signal: request.signal,
    });
    if (!response.ok) throw new Error("Version saknas");
    const { buildId, release } = await response.json();
    if (typeof buildId !== "string" || !/^[\w-]{1,128}$/.test(buildId)) throw new Error("Ogiltig version");
    return { buildId, release: isRelease(release) ? release : undefined };
  } finally {
    signal.removeEventListener("abort", cancel);
    window.clearTimeout(timer);
  }
}

/** An installed window can stay open across many releases. Never navigate on a timer,
 * a service worker event, reconnect or completion of a recording/transfer. */
export function UpdateNotice({ connection, historyOpen, setHistoryOpen }: {
  connection: ConnectionState; historyOpen: boolean; setHistoryOpen: (open: boolean) => void;
}) {
  const [installed, setInstalled] = useState<Release>();
  const qc = useQueryClient();
  const writes = useIsMutating();
  useUpdateGuard(writes ? "sending" : null);
  const blocked = useUpdateBlock();
  const drafts = useHasDrafts();
  const desktop = useDesktopStatus(historyOpen);
  const [snoozed, setSnoozed] = useState<string>();
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  const validation = useRef<AbortController | null>(null);
  useEffect(() => () => validation.current?.abort(), []);
  const { data: version, refetch } = useQuery({
    queryKey: ["stringer-version"],
    queryFn: readVersion,
    enabled: !!current,
    staleTime: 30_000,
    refetchInterval: desktop ? 60_000 : 5 * 60_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    refetchOnReconnect: "always",
    retry: false,
  });
  const latest = version?.buildId;
  useEffect(() => {
    if (desktop?.signed && latest && latest !== current) window.stringerUpdates?.check();
  }, [desktop?.signed, latest]);
  useEffect(() => {
    if (!current || latest !== current || !version?.release) return;
    try {
      const previous = localStorage.getItem(seenKey);
      if (previous === version.release.version) return;
      localStorage.setItem(seenKey, version.release.version);
      if (previous) setInstalled(version.release);
    } catch { /* The full history is still available from the account menu. */ }
  }, [latest, version]);

  const previous = useRef(connection);
  useEffect(() => {
    if (current && previous.current === "reconnecting" && connection === "open" && !document.hidden) {
      void refetch({ cancelRefetch: false });
    }
    previous.current = connection;
  }, [connection, refetch]);

  useEffect(() => {
    if (!snoozed) return;
    const timer = window.setTimeout(() => setSnoozed(undefined), 30 * 60_000);
    return () => window.clearTimeout(timer);
  }, [snoozed]);

  useEffect(() => {
    if (!latest || latest === current || !("serviceWorker" in navigator)) return;
    // The offline-only worker can update independently, even if the person wants to wait.
    void navigator.serviceWorker.getRegistration("/").then((reg) => reg?.update()).catch(() => undefined);
  }, [latest]);

  const web = latest && latest !== current ? `web:${latest}` : undefined;
  const native = desktop?.signed && desktop.phase !== "idle" && desktop.version
    ? `desktop:${desktop.version}` : undefined;
  const downloading = desktop?.phase === "downloading";
  const installing = desktop?.phase === "installing";
  // A full process restart would close sessionStorage. If both updates are
  // available a saved text draft can still travel with the workspace update.
  const target = native && !(web && drafts && !downloading && !installing) ? native : web;
  const isNative = !!native && target === native;
  const show = target ? target !== snoozed : !!installed && latest === current;
  const release = target ? version?.release : installed;
  const busy = checking || downloading || installing;
  const reason = blocked ? reasons[blocked] : isNative && drafts ? "Du har utkast i en chatt. Skicka eller rensa dem före omstart." : null;
  const message = reason ?? (failed || (isNative && desktop?.phase === "error")
    ? "Kunde inte uppdatera Stringer. Försök igen." : null);
  const refresh = async () => {
    if (!target || busy || validation.current || updateBlocked() || qc.isMutating() || document.hidden) return;
    const url = window.location.href;
    const controller = new AbortController();
    validation.current = controller;
    setChecking(true);
    setFailed(false);
    try {
      if (isNative) {
        if (hasDrafts()) return;
        if (!await window.stringerUpdates?.apply(target)) setFailed(true);
        return;
      }
      // Verify that the deployment still exists, including after a rollback. A person
      // may have started recording, editing or uploading while the request was in flight.
      const verified = await readVersion(controller);
      if (controller.signal.aborted || window.location.href !== url) return;
      qc.setQueryData(["stringer-version"], verified);
      if (verified.buildId === latest && latest !== current && !document.hidden && !updateBlocked() && !qc.isMutating()) {
        if (!navigator.onLine) { setFailed(true); return; }
        if (window.stringerUpdates && !hasDrafts()) {
          if (!await window.stringerUpdates.apply(target)) setFailed(true);
        } else {
          window.location.reload();
        }
      }
    } catch { setFailed(true); }
    finally {
      validation.current = null;
      setChecking(false);
    }
  };

  const action = target && (
    <Button size="sm" variant="primary" onClick={refresh} disabled={busy || !!reason}
      className="h-8 text-[13px]" data-testid="update-apply" data-stringer-update={target}>
      {desktop && !busy && <RotateCw className="size-3.5" aria-hidden />}
      {installing ? "Startar om …" : downloading ? (desktop.percent == null ? "Hämtar …" : `Hämtar ${desktop.percent} %`)
        : checking ? "Kontrollerar …" : desktop ? "Uppdatera och starta om" : "Uppdatera"}
    </Button>
  );
  const label = isNative ? `Datorappen · ${desktop?.version}` : release ? `Ny version · ${release.version}` : "Ny version";
  const summary = isNative && release?.desktopVersion !== desktop?.version
    ? "En uppdatering till Stringer för datorn finns tillgänglig."
    : release?.title ?? "Det finns en ny version av Stringer.";
  return (
    <>
      {show && !(desktop && historyOpen) && (
        <ReleaseCard
          action={action} desktop={!!desktop} busy={busy}
          label={target ? label : `Nytt i Stringer · ${release?.version}`} summary={summary}
          message={message} progress={downloading ? desktop.percent : undefined}
          onDismiss={() => target ? setSnoozed(target) : setInstalled(undefined)}
          onDetails={() => {
            if (!target) setInstalled(undefined);
            setHistoryOpen(true);
          }}
        />
      )}
      <ReleaseHistory build={latest ?? current} open={historyOpen} onOpenChange={setHistoryOpen}
        desktop={desktop} update={desktop && target ? { label, action, message } : undefined} />
    </>
  );
}

// Only the notice needs to adjust when the composer grows, the chat loads or
// the details panel changes width. A wide empty margin can hold it at the bottom.
function ReleaseCard({ action, desktop, label, summary, busy, progress, message, onDetails, onDismiss }: {
  action: React.ReactNode; desktop: boolean; label: string; summary: string; busy: boolean;
  progress?: number; message: string | null; onDetails: () => void; onDismiss: () => void;
}) {
  const pending = !!action;
  const card = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const node = card.current;
    if (!node) return;
    const main = document.querySelector("main") ?? document.body;
    let composer: Element | null = null;
    const place = () => {
      const rect = node.getBoundingClientRect();
      const box = composer?.getBoundingClientRect();
      const inset = box && rect.left < box.right + 12 && rect.right > box.left
        ? Math.min(window.innerHeight - box.top + 10, window.innerHeight - rect.height - 8) : 0;
      node.style.bottom = `max(${inset}px, 12px + env(safe-area-inset-bottom))`;
      // Make room for the card instead of covering the newest message or start suggestions.
      const gap = inset > 0 ? Math.ceil(rect.height + 16) : 0;
      main.style.setProperty("--stringer-notice-height", `${gap}px`);
    };
    const observer = new ResizeObserver(place);
    observer.observe(node);
    const sync = () => {
      if (composer?.isConnected) return;
      if (composer) observer.unobserve(composer);
      composer = main.querySelector("[data-stringer-composer]");
      if (composer) observer.observe(composer);
      place();
    };
    sync();
    const changes = new MutationObserver(sync);
    changes.observe(main, { childList: true, subtree: true });
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("resize", place);
      changes.disconnect();
      observer.disconnect();
      main.style.removeProperty("--stringer-notice-height");
    };
  }, []);
  return (
    <aside ref={card} data-testid={pending ? "update-notice" : "release-installed"}
      aria-label={pending ? "Ny version av Stringer" : "Stringer har uppdaterats"}
      className={`fixed right-3 bottom-3 z-30 rounded-2xl border border-line-strong bg-surface px-4 py-3 shadow-pop sm:right-4 ${desktop ? "w-[min(342px,calc(100vw-24px))]" : "w-[min(316px,calc(100vw-24px))]"}`}>
      <div className="flex items-center gap-2">
        <StringerMark size={20} />
        <span className="flex-1 text-[13px] font-semibold">
          {label}
        </span>
        <IconButton className="-my-1.5 -mr-2 size-8" disabled={busy} onClick={onDismiss}
          label={pending ? "Påminn mig om 30 minuter" : "Stäng nyheten"}>
          <X className="size-4" aria-hidden />
        </IconButton>
      </div>
      <div role="status" className="mt-1.5 text-[13px] leading-[18px] text-text-2">
        <p>{summary}</p>
        {progress !== undefined && <progress className="mt-2 block h-1 w-full accent-accent" value={progress} max={100} aria-label="Hämtar uppdateringen" />}
        {pending && message && <p className="mt-1 text-attention">{message}</p>}
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <button type="button" className="min-h-8 text-[13px] font-medium text-text-2 hover:text-text hover:underline" onClick={onDetails}>
          {desktop ? "Visa nyheter" : "Visa ändringar"}
        </button>
        {action}
      </div>
    </aside>
  );
}
