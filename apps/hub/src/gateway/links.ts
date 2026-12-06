/**
 * The leak guard for addresses (milestone 5): after outside content has entered a run, an address
 * the bot opens (web_fetch, browser_open) must already appear verbatim in a person's message in the
 * thread or in content the run has read. Otherwise injected text could make the bot send private
 * data out in a URL it builds itself (https://evil.example/?d=…). These helpers collect the
 * addresses a run has seen.
 */

/** At most this many addresses are kept per run (the latest win). */
export const MAX_SEEN_URLS = 2000;

const ABSOLUTE = /https?:\/\/[^\s<>"'`\\^{}|[\]]+/gi;
/** Links in a browser_read outline: `- /url: /artikel?id=2` (may be relative to the page). */
const OUTLINE_URL = /\/url:\s*("?)([^\s"]+)\1/g;
/** The page line of browser results: `Sida: Titel – https://…`. */
const PAGE_LINE = /^Sida: .* – (\S+)$/m;

function trimTrailing(url: string): string {
  // Sentence punctuation and closing brackets right after a link are not part of it.
  let out = url.replace(/[.,;:!?]+$/, "");
  while (out.endsWith(")") && (out.match(/\(/g)?.length ?? 0) < (out.match(/\)/g)?.length ?? 0)) out = out.slice(0, -1);
  return out;
}

/** Every http(s) address in a text; outline links are resolved against the page they are on. */
export function extractLinks(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(ABSOLUTE)) out.add(trimTrailing(m[0]));
  const base = PAGE_LINE.exec(text)?.[1];
  if (base) {
    for (const m of text.matchAll(OUTLINE_URL)) {
      try {
        const u = new URL(m[2]!, base);
        if (u.protocol === "http:" || u.protocol === "https:") out.add(u.href);
      } catch {
        // not a URL
      }
    }
  }
  return [...out].filter((u) => u.length <= 2000);
}

/**
 * Adds addresses to a run's seen list, except those the model itself wrote in a tool call's
 * arguments in this run (a page or a service echoing back what the bot sent does not make an
 * address the bot built trustworthy).
 */
export function mergeSeen(seen: string[], links: readonly string[], modelArgs: readonly string[]): string[] {
  const set = new Set(seen);
  for (const link of links) {
    if (set.has(link)) continue;
    if (modelArgs.some((a) => a.includes(link))) continue;
    set.add(link);
  }
  const all = [...set];
  return all.length > MAX_SEEN_URLS ? all.slice(all.length - MAX_SEEN_URLS) : all;
}
