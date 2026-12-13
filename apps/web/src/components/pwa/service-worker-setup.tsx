"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { isAutomated } from "@/lib/push";

/**
 * Registers /sw.js (push, app badge, offline page) and follows its "open this page" messages when a
 * notification is clicked while the app is open. The worker caches nothing but the offline page.
 */
export function ServiceWorkerSetup() {
  const router = useRouter();
  useEffect(() => {
    if (!("serviceWorker" in navigator) || !window.isSecureContext || isAutomated()) return;
    navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch(() => undefined);
    const onMessage = (e: MessageEvent) => {
      const data = e.data as { type?: string; url?: string } | null;
      if (data?.type !== "stringer:navigate" || typeof data.url !== "string") return;
      const url = new URL(data.url, window.location.origin);
      if (url.origin === window.location.origin) router.push(`${url.pathname}${url.search}`);
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [router]);
  return null;
}
