"use client";

import { useEffect, useState } from "react";

export type DesktopStatus = {
  installed: string;
  signed: boolean;
  phase: "idle" | "available" | "downloading" | "ready" | "installing" | "error";
  version?: string;
  percent?: number;
};

declare global {
  interface Window {
    stringerBadge?: { setUnread: (count: number) => void };
    stringerUpdates?: {
      watch: (fn: (status: DesktopStatus) => void) => () => void;
      check: () => void;
      apply: (target: string) => Promise<boolean>;
    };
  }
}

// Older installations can restart the workspace in place. The user agent is
// only used for labels and never grants installation or restart privileges.
export function useDesktopStatus(historyOpen: boolean) {
  const [desktop, setDesktop] = useState<DesktopStatus>();
  useEffect(() => {
    if (window.stringerUpdates) return window.stringerUpdates.watch(setDesktop);
    if (/\bElectron\/\d/i.test(navigator.userAgent)) {
      const installed = /\bStringer(?:-desktop)?\/(\d+\.\d+\.\d+)\b/i.exec(navigator.userAgent)?.[1];
      setDesktop({ installed: installed ?? "", signed: false, phase: "idle" });
    }
  }, []);
  useEffect(() => {
    if (historyOpen && desktop?.signed) window.stringerUpdates?.check();
  }, [historyOpen, desktop?.signed]);
  return desktop;
}

export function newerPackage(latest: string, installed: string) {
  const parts = installed.split(".").map(Number);
  if (parts.length !== 3 || !parts.every(Number.isSafeInteger)) return false;
  for (const [index, n] of latest.split(".").map(Number).entries()) {
    if (parts[index] !== n) return n > (parts[index] ?? Infinity);
  }
  return false;
}
