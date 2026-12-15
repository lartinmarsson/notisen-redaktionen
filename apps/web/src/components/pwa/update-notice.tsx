"use client";

import { useIsMutating, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ConnectionState } from "@/lib/realtime";
import { updateBlocked, useUpdateBlock, useUpdateGuard } from "@/lib/update-guard";
import { Button, IconButton } from "../ui/button";

const current = process.env.STRINGER_BUILD_ID;
const reasons = {
  voice: "Avsluta dikteringen först.",
  transfer: "En fil laddas upp.",
  files: "Skicka eller ta bort bilagorna först.",
  edit: "Du har osparade ändringar.",
  dialog: "Stäng dialogrutan först.",
  sending: "Väntar på att allt ska sparas.",
};

async function readVersion({ signal }: { signal: AbortSignal }): Promise<string> {
  const request = new AbortController();
  const cancel = () => request.abort();
  signal.addEventListener("abort", cancel, { once: true });
  const timer = window.setTimeout(cancel, 6000);
  try {
    const response = await fetch("/version", {
      cache: "no-store", credentials: "omit", redirect: "error", signal: request.signal,
    });
    if (!response.ok) throw new Error("Version saknas");
    const { buildId } = await response.json();
    if (typeof buildId !== "string" || !/^[\w-]{1,128}$/.test(buildId)) throw new Error("Ogiltig version");
    return buildId;
  } finally {
    signal.removeEventListener("abort", cancel);
    window.clearTimeout(timer);
  }
}

/** An installed window can stay open across many releases. Never navigate on a timer,
 * a service worker event, reconnect or completion of a recording/transfer. */
export function UpdateNotice({ connection }: { connection: ConnectionState }) {
  const qc = useQueryClient();
  const writes = useIsMutating();
  useUpdateGuard(writes ? "sending" : null);
  const blocked = useUpdateBlock();
  const [snoozed, setSnoozed] = useState<string>();
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  const validation = useRef<AbortController | null>(null);
  useEffect(() => () => validation.current?.abort(), []);
  const { data: latest, refetch } = useQuery({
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

  if (!latest || latest === current || latest === snoozed) return null;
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
      const id = await readVersion(controller);
      if (controller.signal.aborted || window.location.href !== url) return;
      qc.setQueryData(["stringer-version"], id);
      if (id !== current && !document.hidden && navigator.onLine && !updateBlocked() && !qc.isMutating()) {
        window.location.reload();
      }
    } catch { setFailed(true); }
    finally {
      validation.current = null;
      setChecking(false);
    }
  };

  return (
    <div data-testid="update-notice" className="flex shrink-0 items-center justify-center gap-2 border-b border-line bg-surface-2 px-3 py-1 text-[13px]">
      <RefreshCw className="hidden size-3.5 text-text-2 sm:block" aria-hidden />
      <span role="status" className="min-w-0 flex-1 leading-4 text-text-2 sm:flex-none">
        {blocked ? `Ny version. ${reasons[blocked]}` : failed ? "Kunde inte nå Stringer. Försök igen." : "Ny version av Stringer"}
      </span>
      <Button size="sm" onClick={refresh} disabled={checking || !!blocked} className="max-sm:h-10" data-testid="update-apply">
        {checking ? "Kontrollerar …" : "Uppdatera"}
      </Button>
      <IconButton label="Påminn mig om 30 minuter" disabled={checking} onClick={() => setSnoozed(latest)} className="max-sm:size-10">
        <X className="size-4" aria-hidden />
      </IconButton>
    </div>
  );
}
