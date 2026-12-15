/*
 * Stringer's service worker (N-01): push notifications, the app badge and a small offline page.
 * Nothing else is cached: pages and API answers always come from the network (no stale app).
 * Bump VERSION when this file or offline.html changes; the new worker takes over at once.
 */
const VERSION = "2";
const OFFLINE_CACHE = `stringer-offline-${VERSION}`;
const OFFLINE_URL = "/offline.html";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(OFFLINE_CACHE)
      .then((cache) => cache.add(new Request(OFFLINE_URL, { cache: "reload" })))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("stringer-offline-") && k !== OFFLINE_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Only page loads are seen here, and only to show the offline page when the network is gone.
self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.mode !== "navigate" || req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/") || url.pathname.startsWith("/_next/")) return;
  event.respondWith(
    fetch(req).catch(async () => (await caches.match(OFFLINE_URL)) || new Response("Ingen anslutning.", { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } })),
  );
});

function setBadge(count) {
  const nav = self.navigator;
  if (typeof count !== "number" || !nav) return Promise.resolve();
  try {
    if (count > 0 && nav.setAppBadge) return nav.setAppBadge(count).catch(() => undefined);
    if (count === 0 && nav.clearAppBadge) return nav.clearAppBadge().catch(() => undefined);
  } catch {
    // not supported here
  }
  return Promise.resolve();
}

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  const title = data.title || "Stringer";
  const options = {
    body: data.body || "",
    icon: "/icons/icon-192.png?v=2",
    badge: "/icons/badge-96.png?v=2",
    tag: data.tag || "stringer",
    renotify: true,
    data: { url: typeof data.url === "string" && data.url.startsWith("/") ? data.url : "/" },
  };
  // Every push must show a notification (iOS stops delivering to apps that do not).
  event.waitUntil(Promise.all([self.registration.showNotification(title, options), setBadge(data.badge)]));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || "/", self.location.origin).href;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const same = windows.filter((w) => new URL(w.url).origin === self.location.origin);
      const win = same.find((w) => w.focused) || same[0];
      if (win) {
        await win.focus();
        // The open app moves there itself (client-side, no reload): see ServiceWorkerSetup.
        if (win.url !== target) win.postMessage({ type: "stringer:navigate", url: target });
        return;
      }
      await self.clients.openWindow(target);
    })(),
  );
});
