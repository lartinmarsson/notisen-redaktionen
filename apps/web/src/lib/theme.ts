// No "use client": the root layout (a server component) reads THEME_BOOT_SCRIPT from here.
import { useSyncExternalStore } from "react";

/** Light, dark, or follow the device. Kept per device in localStorage, like the side-panel choice. */
export type ThemeChoice = "light" | "dark" | "system";

export const THEME_KEY = "stringer-tema";
const CHANGE = "stringer-tema-andrat";
const BAR_COLOR = { light: "#f6f4f1", dark: "#151413" } as const;

/**
 * Runs inline in <head> before the first paint, so a chosen theme never flashes the other one.
 * Sets <html data-theme>, which globals.css and Tailwind's dark: variant read, and keeps following
 * the device while the choice is "system". Kept small and self-contained: it is a string, not a module.
 */
export const THEME_BOOT_SCRIPT = `(function(){try{
var k=${JSON.stringify(THEME_KEY)},c=${JSON.stringify(BAR_COLOR)},m=window.matchMedia("(prefers-color-scheme: dark)");
function apply(){var v=null;try{v=localStorage.getItem(k)}catch(e){}
var t=v==="light"||v==="dark"?v:(m.matches?"dark":"light"),d=document.documentElement;
d.dataset.theme=t;d.style.colorScheme=t;
var ms=document.querySelectorAll('meta[name="theme-color"]');for(var i=0;i<ms.length;i++)ms[i].setAttribute("content",c[t]);}
apply();window.__stringerTema=apply;
if(m.addEventListener)m.addEventListener("change",apply);else if(m.addListener)m.addListener(apply);
}catch(e){document.documentElement.dataset.theme="light"}})();`;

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
