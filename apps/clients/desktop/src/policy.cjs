"use strict";

const SITE = "https://stringer.notisenmedia.se";
const GATE = "stringer-shell://ui/";
const VERIFY = SITE + "/koppla-app";

function webAddress(address) {
  if (typeof address !== "string" || address.length > 4096) return null;
  try {
    const url = new URL(address);
    return url.protocol === "https:" && !url.username && !url.password ? url : null;
  } catch { return null; }
}

function trusted(address) {
  return webAddress(address)?.origin === SITE;
}

function classify(address) {
  const url = webAddress(address);
  if (!url) return "blocked";
  if (url.origin !== SITE) return "external";
  if (/^\/(?:logga-in|koppla-app|api\/auth\/google)(?:\/|$)/.test(url.pathname)) return "login";
  if (/^\/api(?:\/|$)/.test(url.pathname)) return "api";
  return "app";
}

// Use only the origin of the installed app, never an address from query parameters.
function returnPath(address) {
  if (!trusted(address)) return "/";
  const target = new URL(address).searchParams.get("returnTo");
  if (!target || target.length > 500 || !/^\/(?![\\/])/.test(target) || /[\u0000-\u001f\u007f]/.test(target)) return "/";
  return classify(SITE + target) === "app" ? target : "/";
}

function topFrameRequest(contents, frame, expected) {
  return !!contents && !contents.isDestroyed() && frame === contents.mainFrame &&
    frame.url === expected && contents.getURL() === expected;
}

function allowsPermission(type, detail) {
  if (!detail?.isMainFrame || !trusted(detail.requestingUrl)) return false;
  if (type === "notifications" || type === "clipboard-sanitized-write") return true;
  return type === "media" && detail.mediaTypes?.length === 1 && detail.mediaTypes[0] === "audio";
}

module.exports = { SITE, GATE, VERIFY, webAddress, trusted, classify, returnPath, topFrameRequest, allowsPermission };
