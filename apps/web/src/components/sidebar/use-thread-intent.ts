"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef } from "react";
import { botIdInPath } from "@/lib/bot-path";
import { prefetchThread } from "@/lib/queries";

/** A deliberate hover, keyboard focus or touch starts the route and data requests together. */
export function useThreadIntent(id: string | undefined, kind: "bot" | "group") {
  const router = useRouter();
  const qc = useQueryClient();
  const timer = useRef<number | undefined>(undefined);
  const cancel = useCallback(() => window.clearTimeout(timer.current), []);
  useEffect(() => cancel, [cancel, id, kind]);
  const prepare = useCallback(() => {
    cancel();
    if (!id) return;
    if (kind === "group") router.prefetch(`/grupp/${id}`);
    else if (!botIdInPath(window.location.pathname)) router.prefetch(`/bot/${id}`);
    prefetchThread(qc, id, kind);
  }, [cancel, kind, id, router, qc]);
  const schedule = useCallback(() => {
    cancel();
    if (id) timer.current = window.setTimeout(prepare, 85);
  }, [cancel, prepare, id]);
  return { onMouseEnter: schedule, onMouseLeave: cancel, onFocus: schedule, onBlur: cancel, onPointerDown: prepare };
}
