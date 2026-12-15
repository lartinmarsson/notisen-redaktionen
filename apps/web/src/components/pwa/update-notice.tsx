"use client";

import { useIsMutating, useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ConnectionState } from "@/lib/realtime";
import { isRelease, type Release } from "@/lib/release";
import { updateBlocked, useUpdateBlock, useUpdateGuard } from "@/lib/update-guard";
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
    refetchInterval: 5 * 60_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    refetchOnReconnect: "always",
    retry: false,
  });
  const latest = version?.buildId;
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

  const pending = !!latest && latest !== current;
  const show = pending ? latest !== snoozed : !!installed && latest === current;
  const release = pending ? version?.release : installed;
  const refresh = async () => {
    if (validation.current || updateBlocked()) return;
    const url = window.location.href;
    const controller = new AbortController();
    validation.current = controller;
    setChecking(true);
    setFailed(false);
    try {
      // Verify that the deployment still exists, including after a rollback. A person
      // may have started recording, editing or uploading while the request was in flight.
      const target = await readVersion(controller);
      if (controller.signal.aborted || window.location.href !== url) return;
      qc.setQueryData(["stringer-version"], target);
      if (target.buildId === latest && target.buildId !== current && !document.hidden && navigator.onLine && !updateBlocked() && !qc.isMutating()) {
        window.location.reload();
      }
    } catch { setFailed(true); }
    finally {
      validation.current = null;
      setChecking(false);
    }
  };

  return (
    <>
      {show && (
        <ReleaseCard
          pending={pending}
          release={release}
          message={blocked ? reasons[blocked] : failed ? "Kunde inte nå Stringer. Försök igen." : null}
          checking={checking} blocked={!!blocked}
          onDismiss={() => pending ? setSnoozed(latest) : setInstalled(undefined)}
          onDetails={() => {
            if (!pending) setInstalled(undefined);
            setHistoryOpen(true);
          }}
          onRefresh={refresh}
        />
      )}
      <ReleaseHistory build={latest ?? current} open={historyOpen} onOpenChange={setHistoryOpen} />
    </>
  );
}

// Only the notice needs to adjust when the composer grows, the chat loads or
// the details panel changes width. A wide empty margin can hold it at the bottom.
function ReleaseCard({ pending, release, checking, blocked, message, onDetails, onRefresh, onDismiss }: {
  pending: boolean; release?: Release; checking: boolean; blocked: boolean; message: string | null;
  onDetails: () => void; onRefresh: () => void; onDismiss: () => void;
}) {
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
      className="fixed right-3 bottom-3 z-30 w-[min(316px,calc(100vw-24px))] rounded-2xl border border-line-strong bg-surface px-4 py-3 shadow-pop sm:right-4">
      <div className="flex items-center gap-2">
        <StringerMark size={20} />
        <span className="flex-1 text-[13px] font-semibold">
          {pending ? "Ny version" : "Nytt i Stringer"}{release ? ` · ${release.version}` : ""}
        </span>
        <IconButton className="-my-1.5 -mr-2 size-8" disabled={checking} onClick={onDismiss}
          label={pending ? "Påminn mig om 30 minuter" : "Stäng nyheten"}>
          <X className="size-4" aria-hidden />
        </IconButton>
      </div>
      <div role="status" className="mt-1.5 text-[13px] leading-[18px] text-text-2">
        <p>{release?.title ?? "Det finns en ny version av Stringer."}</p>
        {pending && message && <p className="mt-1 text-attention">{message}</p>}
      </div>
      <div className="mt-2 flex items-center justify-between gap-2">
        <button type="button" className="min-h-8 text-[13px] font-medium text-text-2 hover:text-text hover:underline" onClick={onDetails}>
          Visa ändringar
        </button>
        {pending && (
          <Button size="sm" variant="primary" onClick={onRefresh} disabled={checking || blocked} className="h-8" data-testid="update-apply">
            {checking ? "Kontrollerar …" : "Uppdatera"}
          </Button>
        )}
      </div>
    </aside>
  );
}
