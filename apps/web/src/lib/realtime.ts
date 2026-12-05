"use client";

import { useQueryClient } from "@tanstack/react-query";
import type { RealtimeEvent } from "@redaktionen/shared";
import { useEffect, useState } from "react";
import { applyRealtimeEvent } from "./realtime-cache";

export type ConnectionState = "connecting" | "open" | "reconnecting";

/**
 * The WebSocket goes through the same origin as everything else (`/api/ws`, proxied to the
 * hub's `/ws` by the Next.js rewrite), so the browser sends the session cookie and an
 * `Origin` equal to WEB_ORIGIN. `NEXT_PUBLIC_WS_URL` overrides this if the hub is reachable
 * some other way.
 */
function socketUrl(): string {
  const override = process.env.NEXT_PUBLIC_WS_URL;
  if (override) return override;
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/api/ws`;
}

function parseEvent(data: unknown): RealtimeEvent | null {
  if (typeof data !== "string") return null;
  try {
    const value: unknown = JSON.parse(data);
    if (typeof value === "object" && value !== null && typeof (value as { type?: unknown }).type === "string") {
      return value as RealtimeEvent;
    }
  } catch {
    // ignore malformed frames
  }
  return null;
}

/**
 * One socket for the whole app. Reconnects with exponential backoff (1 s → 30 s, jittered);
 * after a reconnect every query is invalidated, since events may have been missed.
 */
export function useRealtime(enabled: boolean, onUnauthorized: () => void): ConnectionState {
  const qc = useQueryClient();
  const [state, setState] = useState<ConnectionState>("connecting");

  useEffect(() => {
    if (!enabled) return;
    let socket: WebSocket | null = null;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    let everOpened = false;

    const connect = () => {
      if (stopped) return;
      socket = new WebSocket(socketUrl());
      socket.onopen = () => {
        attempt = 0;
        setState("open");
        if (everOpened) void qc.invalidateQueries();
        everOpened = true;
      };
      socket.onmessage = (e) => {
        const event = parseEvent(e.data);
        if (event) applyRealtimeEvent(qc, event);
      };
      socket.onclose = (e) => {
        socket = null;
        if (stopped) return;
        if (e.code === 4401) {
          onUnauthorized();
          return;
        }
        setState("reconnecting");
        const delay = Math.min(30_000, 1000 * 2 ** attempt) * (0.75 + Math.random() * 0.5);
        attempt += 1;
        timer = setTimeout(connect, delay);
      };
    };

    // Reconnect at once when the tab becomes visible or the network returns.
    const kick = () => {
      if (socket === null && !stopped) {
        if (timer) clearTimeout(timer);
        attempt = 0;
        connect();
      }
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") kick();
    };

    connect();
    window.addEventListener("online", kick);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      window.removeEventListener("online", kick);
      document.removeEventListener("visibilitychange", onVisible);
      socket?.close();
    };
  }, [enabled, qc, onUnauthorized]);

  return state;
}
