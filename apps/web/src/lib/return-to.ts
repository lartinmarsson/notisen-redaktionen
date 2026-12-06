/**
 * Where to go after signing in: a path inside the app ("/x", never "//host", "/\host" or the
 * login page itself). Anything else becomes "/". The hub checks its own copy the same way.
 */
export function safeReturnTo(value: string | null | undefined): string {
  if (!value || value.length > 500) return "/";
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return "/";
  if (/[\u0000-\u001f\u007f]/.test(value)) return "/";
  if (value === "/logga-in" || value.startsWith("/logga-in?") || value.startsWith("/logga-in/")) return "/";
  return value;
}

/** Why the login page was opened (shown as a short note above the sign-in). */
export type LoginReason = "session";

/** The login page for the current location: /logga-in?returnTo=<path>[&orsak=…]. */
export function loginHref(reason?: LoginReason): string {
  const here = safeReturnTo(`${window.location.pathname}${window.location.search}`);
  const params = new URLSearchParams();
  if (here !== "/") params.set("returnTo", here);
  if (reason) params.set("orsak", reason);
  const qs = params.toString();
  return `/logga-in${qs ? `?${qs}` : ""}`;
}

/**
 * Set while this window signs out on purpose: the hub then closes this session's socket with 4401
 * (M7 step B), which must not read as "your session ended" on the login page.
 */
let signingOut = false;

export function markSigningOut(on: boolean): void {
  signingOut = on;
}

export function isSigningOut(): boolean {
  return signingOut;
}
