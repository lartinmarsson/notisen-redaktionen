// Server-safe: the root layout (a server component) inlines THEME_BOOT_SCRIPT in <head>.
// The hook and setter live in theme.ts, a client module.

export const THEME_KEY = "stringer-tema";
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
