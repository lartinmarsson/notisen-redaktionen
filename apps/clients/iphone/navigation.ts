export const ORIGIN = "https://stringer.notisenmedia.se";
export const START = ORIGIN + "/iphone";
export const PAIR = ORIGIN + "/koppla-app";

export type Navigation = "internal" | "pair" | "signIn" | "external" | "blocked";

/** A web page cannot choose the host that receives a login, open another
 * app's URI scheme, or send an automatic redirect to the system browser. */
export function navigation(raw: string, tapped = false): Navigation {
  if (!raw || /[\\\u0000-\u001f]/u.test(raw)) return "blocked";
  try {
    const url = new URL(raw);
    if (url.username || url.password) return "blocked";
    if (url.origin !== ORIGIN) {
      return tapped && /^(?:http|https):$/.test(url.protocol) ? "external" : "blocked";
    }
    const p = decodeURIComponent(url.pathname).toLowerCase().replace(/\/+$/g, "");
    if (p === "/koppla-app") return tapped ? "pair" : "blocked";
    if (p === "/logga-in" || p.startsWith("/api/auth/google/")) return "signIn";
    return "internal";
  } catch {
    return "blocked";
  }
}
