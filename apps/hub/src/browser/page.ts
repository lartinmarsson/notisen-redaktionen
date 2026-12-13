/**
 * Turning a page into text for the model, and the masks that keep what people typed out of it.
 *
 * The page is read with Playwright's accessibility snapshot ("ai" mode): every element gets a
 * ref (e5, f1e3 …) that Playwright resolves itself (aria-ref=…), outside the page's own scripts,
 * so a page cannot move a ref to another element. What the model never sees:
 * - the value of any text field (textbox, searchbox, spinbutton, combobox): passwords, codes and
 *   anything the owner typed in the live view, and what the vault filled;
 * - the exact strings of passwords the vault has filled (scrubbed from all text).
 */

/** browser_read returns a long page in parts of at most this many characters (the tool's `del`). */
export const MAX_READ_CHARS = 12_000;

/** Splits the page text into parts of at most `size` characters, at line breaks (the indentation is kept). */
export function readParts(text: string, size = MAX_READ_CHARS): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > size) {
    let cut = rest.lastIndexOf("\n", size);
    if (cut < size * 0.5) cut = size;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, "");
  }
  parts.push(rest);
  return parts;
}

/** Roles whose inline value is something typed into a field. */
const VALUE_ROLES = /^(\s*- (?:textbox|searchbox|spinbutton|combobox)\b.*?\[ref=[a-z0-9]+\](?: \[[^\]]*\])*)(: .*)$/i;

export function maskFieldValues(snapshot: string): string {
  return snapshot
    .split("\n")
    .map((line) => {
      const m = VALUE_ROLES.exec(line);
      return m ? `${m[1]}: [ifyllt – värdet visas inte]` : line;
    })
    .join("\n");
}

/** Replaces every exact occurrence of the secrets (vault passwords) with a marker. */
export function scrubSecrets(text: string, secrets: Iterable<string>): string {
  let out = text;
  for (const s of secrets) {
    if (s.length < 4) continue;
    out = out.split(s).join("[dolt]");
  }
  return out;
}

export interface RefInfo {
  role: string;
  name: string;
}

/** Index of the refs in a snapshot: ref → role and name as the page names them. */
export function indexRefs(snapshot: string): Map<string, RefInfo> {
  const out = new Map<string, RefInfo>();
  const re = /^\s*- ([a-z]+)(?: "((?:[^"\\]|\\.)*)")?[^\n]*?\[ref=([a-z0-9]+)\]/gim;
  for (const m of snapshot.matchAll(re)) {
    out.set(m[3]!, { role: m[1]!, name: (m[2] ?? "").replace(/\\(.)/g, "$1") });
  }
  return out;
}

export const REF_PATTERN = /^[a-z]{0,2}\d{0,4}e\d{1,6}$/i;

/** CSS for fields whose content is masked in screenshots for the model. */
export const MODEL_MASK_SELECTOR =
  "input:not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button]):not([type=reset]):not([type=hidden]):not([type=image]):not([type=range]):not([type=color]):not([type=file]), textarea, select";
/** Card screenshots (the owner's own) only hide password fields. */
export const CARD_MASK_SELECTOR = 'input[type=password], input[autocomplete~="current-password" i], input[autocomplete~="new-password" i]';

/** Named keys the bot may press (never characters: text only goes through browser_type). */
export const ALLOWED_KEYS = [
  "Enter",
  "Tab",
  "Shift+Tab",
  "Escape",
  "Backspace",
  "Delete",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  "Space",
] as const;

export const BANKID = /bank\s*-?\s*id/i;

export function domainOf(url: string): string {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * M8 step C (G-08): the key a strong-login mark is stored under — the host without port, cut to its last two
 * labels ("www.privat.bank.se" → "bank.se"); an IP address or a one-label host as it is. Without a public-suffix
 * list this can be broader than the registrable domain (e.g. "co.uk"), never narrower: broader only means more
 * actions ask and a logout clears more. Accepts an address, a host or a key; "" when there is none.
 */
export function siteKeyOf(value: string): string {
  let host = value.trim().toLowerCase();
  if (!host) return "";
  if (host.includes("/")) {
    try {
      host = new URL(host).hostname;
    } catch {
      return "";
    }
  } else if (host.startsWith("[")) {
    host = host.slice(0, host.indexOf("]") + 1);
  } else {
    host = host.replace(/:\d+$/, "");
  }
  host = host.replace(/\.$/, "");
  if (!host || host === "about:blank") return "";
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":")) return host;
  const labels = host.split(".").filter(Boolean);
  return labels.slice(-2).join(".");
}

/** True when a cookie's domain (".bank.se", "www.bank.se") belongs to the site key. */
export function cookieOnSite(cookieDomain: string, key: string): boolean {
  const d = cookieDomain.replace(/^\./, "").toLowerCase();
  return d === key || d.endsWith(`.${key}`);
}

/** The site rule / vault site key for a URL: the host (with port when it is not the default). */
export function siteMatches(url: string, site: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const s = site.toLowerCase();
  if (s.includes(":")) return u.host.toLowerCase() === s;
  const h = u.hostname.toLowerCase();
  return h === s || h.endsWith(`.${s}`);
}
