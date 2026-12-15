"use client";

import { useLayoutEffect, useSyncExternalStore } from "react";

type Reason = "voice" | "transfer" | "files" | "edit" | "dialog" | "sending";
const holds = new Map<symbol, Reason>();
const listeners = new Set<() => void>();
const drafts = new Set<string>();
export const DRAFT_PREFIX = "redaktionen:draft:";

// sessionStorage survives a page refresh but not closing the desktop app. The shell
// sees a single flag, never message text, file names or which chat is being edited.
function syncDesktopFlag() {
  const root = document.documentElement;
  const blocked = holds.size > 0 || drafts.size > 0;
  if (root.hasAttribute("data-stringer-update-blocked") === blocked) return;
  if (blocked) root.setAttribute("data-stringer-update-blocked", "true");
  else root.removeAttribute("data-stringer-update-blocked");
}

export function rememberDraft(key: string, present: boolean) {
  if (drafts.has(key) === present) return;
  if (present) drafts.add(key);
  else drafts.delete(key);
  syncDesktopFlag();
  for (const listener of listeners) listener();
}

export function hasDrafts() {
  return drafts.size > 0;
}

export function useHasDrafts() {
  return useSyncExternalStore(subscribe, hasDrafts, () => false);
}

function hold(reason: Reason) {
  const id = Symbol();
  holds.set(id, reason);
  syncDesktopFlag();
  for (const listener of listeners) listener();
  return () => {
    holds.delete(id);
    syncDesktopFlag();
    for (const listener of listeners) listener();
  };
}

export function useUpdateGuard(reason: Reason | null) {
  useLayoutEffect(() => {
    if (reason) return hold(reason);
  }, [reason]);
}

// Uploads and sends may finish after switching bots or navigating away.
export function holdUntilSettled<T>(reason: "transfer" | "sending", request: Promise<T>): Promise<T> {
  return request.finally(hold(reason));
}

export function updateBlocked(): Reason | null {
  return holds.values().next().value ?? null;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useUpdateBlock() {
  useLayoutEffect(() => {
    try {
      for (let i = 0; i < sessionStorage.length; i++) {
        const key = sessionStorage.key(i);
        if (key?.startsWith(DRAFT_PREFIX)) drafts.add(key);
      }
    } catch { /* The composer marks unsaved text as an edit if storage is unavailable. */ }
    syncDesktopFlag();
    if (hasDrafts()) for (const listener of listeners) listener();
  }, []);
  return useSyncExternalStore(subscribe, updateBlocked, () => null);
}
