"use strict";

const { dialog, shell } = require("electron");
const fs = require("node:fs/promises");
const path = require("node:path");
const { GATE, SITE, trusted, classify, webAddress, allowsPermission, topFrameRequest } = require("./policy.cjs");

const localFiles = new Map([
  [GATE, ["gate.html", "text/html; charset=utf-8"]],
  [GATE + "gate.css", ["gate.css", "text/css"]],
  [GATE + "gate.js", ["gate.js", "text/javascript"]],
  [GATE + "icon.png", ["../assets/icon.png", "image/png"]],
]);

// The persistent partition outlives a signed-out window. Install its handlers
// exactly once and only grant permissions to the current window.
function secureSession(ses, getWindow) {
  ses.protocol.handle("stringer-shell", async (req) => {
    const file = localFiles.get(req.url);
    if (!file || req.method !== "GET") return new Response(null, { status: 404 });
    const data = await fs.readFile(path.join(__dirname, file[0]));
    return new Response(data, { headers: {
      "Content-Type": file[1],
      "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    } });
  });

  // Deny embedded identity providers, untrusted scripts, and file navigation.
  ses.webRequest.onBeforeRequest((details, done) => {
    const { url, resourceType } = details;
    let allowed = localFiles.has(url) || trusted(url) || url.startsWith("wss://stringer.notisenmedia.se/");
    if (resourceType === "mainFrame") allowed = url === GATE || classify(url) === "app";
    if (["image", "media", "font"].includes(resourceType)) {
      allowed ||= url.startsWith("blob:" + SITE + "/") || url.startsWith("data:");
    }
    done({ cancel: !allowed });
  });

  const inApp = (wc) => {
    const win = getWindow();
    return !!win && !win.isDestroyed() && win.webContents === wc && trusted(wc.getURL());
  };
  ses.setPermissionCheckHandler((wc, type, origin, details) => {
    if (!inApp(wc) || !trusted(origin) || details?.embeddingOrigin) return false;
    return type === "clipboard-sanitized-write" || type === "notifications" ||
      (type === "media" && details?.mediaType === "audio");
  });
  ses.setPermissionRequestHandler((wc, type, done, details) => {
    if (!inApp(wc) || !allowsPermission(type, details)) return done(false);
    if (type === "clipboard-sanitized-write") return done(true);
    const audio = type === "media";
    dialog.showMessageBox(getWindow(), {
      type: "question", buttons: ["Avbryt", "Tillåt"], defaultId: 0, cancelId: 0,
      message: audio ? "Tillåt mikrofonen för röstmeddelanden?" : "Vill du få aviseringar från Stringer?",
      detail: "stringer.notisenmedia.se",
    }).then(({ response }) => done(response === 1 && inApp(wc)), () => done(false));
  });
  ses.setDevicePermissionHandler(() => false);
  ses.on("will-download", (event, item, wc) => {
    // Let Chromium's normal Save As prompt choose the destination. Never run a download.
    if (!inApp(wc) || !item.getURLChain().every(trusted) || !trusted(item.getURL())) event.preventDefault();
  });
}

function restrictNavigation(win, needLogin) {
  const wc = win.webContents;
  let asking = false;
  wc.ipc.on("link:activated", ({ sender, senderFrame }, raw) => {
    if (sender !== wc || win.isDestroyed() || !win.isVisible() || !win.isFocused() || asking) return;
    const current = wc.getURL();
    if (classify(current) !== "app" || !topFrameRequest(wc, senderFrame, current)) return;
    const url = webAddress(raw);
    if (!url || url.origin === SITE) return;
    void shell.openExternal(url.href).catch(() => {
      if (!win.isDestroyed()) void dialog.showMessageBox(win, {
        type: "error", message: "Det gick inte att öppna länken i webbläsaren.",
        detail: "Kontrollera att du har valt en standardwebbläsare.", buttons: ["OK"],
      });
    });
  });
  // Scripted popups and redirects (including app connections) have no trusted
  // link activation. Keep their existing per-request confirmation.
  async function external(raw) {
    const url = webAddress(raw);
    if (!url || asking || !trusted(wc.getURL())) return;
    asking = true;
    try {
      const { response } = await dialog.showMessageBox(win, {
        type: "question", buttons: ["Avbryt", "Öppna i webbläsaren"], cancelId: 0, defaultId: 0,
        message: "Öppna länk utanför Stringer?", detail: url.origin,
      });
      if (response === 1 && !win.isDestroyed() && trusted(wc.getURL())) await shell.openExternal(url.href);
    } catch { /* No system browser is available. */ }
    finally { asking = false; }
  }

  wc.setWindowOpenHandler(({ url }) => {
    const kind = classify(url);
    if (trusted(wc.getURL())) {
      if (kind === "api" && url.startsWith(SITE + "/api/") && !url.startsWith(SITE + "/api/auth/")) wc.downloadURL(url);
      if (kind === "external" || kind === "app") void external(url);
    }
    return { action: "deny" };
  });
  wc.on("will-attach-webview", (event) => event.preventDefault());
  wc.on("will-frame-navigate", (event) => {
    if (!event.isMainFrame && !trusted(event.url)) event.preventDefault();
  });
  function navigate(event) {
    const kind = classify(event.url);
    if (kind === "app") return;
    event.preventDefault();
    if (kind === "login") needLogin(event.url);
    if (kind === "external") void external(event.url);
  }
  wc.on("will-navigate", navigate);
  wc.on("will-redirect", (event) => {
    if (event.isMainFrame) navigate(event);
    else if (!trusted(event.url)) event.preventDefault();
  });
  wc.on("did-navigate-in-page", (_event, url, main) => {
    if (main && classify(url) === "login") needLogin(url);
  });
}

module.exports = { secureSession, restrictNavigation };
