"use client";

import { useSyncExternalStore } from "react";
import { THEME_KEY } from "./theme-boot";

/** Light, dark, or follow the device. Kept per device in localStorage, like the side-panel choice. */
export type ThemeChoice = "light" | "dark" | "system";

const CHANGE = "stringer-tema-andrat";

function read(): ThemeChoice {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

export function setThemeChoice(choice: ThemeChoice) {
  try {
    if (choice === "system") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, choice);
  } catch {
    /* private mode: the choice lasts for this page only */
  }
  (window as Window & { __stringerTema?: () => void }).__stringerTema?.();
  window.dispatchEvent(new Event(CHANGE));
}

function subscribe(cb: () => void) {
  const onStorage = (e: StorageEvent) => {
    if (e.key !== THEME_KEY) return;
    // Another tab changed it: repaint this one too.
    (window as Window & { __stringerTema?: () => void }).__stringerTema?.();
    cb();
  };
  window.addEventListener(CHANGE, cb);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGE, cb);
    window.removeEventListener("storage", onStorage);
  };
}

export function useThemeChoice(): ThemeChoice {
  return useSyncExternalStore(subscribe, read, () => "system");
}
