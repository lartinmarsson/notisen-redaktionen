"use client";

import { useSyncExternalStore } from "react";

const KEY = "stringer:live-replies";
let sessionChoice: boolean | undefined;

function read() {
  try {
    return sessionChoice ?? (localStorage.getItem(KEY) !== "off");
  } catch {
    return sessionChoice ?? true;
  }
}

export function setLiveReplies(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? "on" : "off");
    sessionChoice = undefined;
  } catch {
    sessionChoice = on;
  }
  window.dispatchEvent(new Event(KEY));
}

function subscribe(change: () => void) {
  window.addEventListener(KEY, change);
  window.addEventListener("storage", change);
  return () => {
    window.removeEventListener(KEY, change);
    window.removeEventListener("storage", change);
  };
}

export function useLiveReplies() {
  return useSyncExternalStore(subscribe, read, () => true);
}
