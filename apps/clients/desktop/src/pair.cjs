"use strict";
const { SITE, VERIFY } = require("./policy.cjs");

// Only the main process can see the device secret. Chromium owns the HttpOnly
// session cookie; nothing copies a session from the system browser.
function authApi(session) {
  async function fetchJson(path, data, signal) {
    const deadline = AbortSignal.timeout(12000);
    const response = await session.fetch(SITE + "/api/auth/" + path, {
      method: data ? "POST" : "GET",
      credentials: "include",
      redirect: "error",
      cache: "no-store",
      headers: data ? { "Content-Type": "application/json" } : {},
      body: data ? JSON.stringify(data) : undefined,
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    if (!response.ok) return { status: response.status };
    return { status: response.status, data: await response.json() };
  }
  return {
    async signedIn(signal) {
      const me = await fetchJson("me", undefined, signal);
      if (me.status === 401 || me.status === 403) return false;
      if (!me.data?.user?.id) throw new Error("Session check failed");
      return true;
    },
    start: (client, signal) => fetchJson("device/start", { client }, signal),
    poll: (deviceSecret, signal) => fetchJson("device/poll", { deviceSecret }, signal),
    cancel: (deviceSecret) => fetchJson("device/cancel", { deviceSecret }),
  };
}

function validTicket(data) {
  return /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(data?.code) &&
    /^[a-f0-9]{64}$/i.test(data.deviceSecret) &&
    Number.isInteger(data.expiresIn) && data.expiresIn > 0 && data.expiresIn <= 600 &&
    Number.isInteger(data.interval) && data.interval >= 1 && data.interval <= 60;
}

function createPairing({ api, openBrowser, render, connected, clock = Date, timer = setTimeout, clear = clearTimeout }) {
  let current = null;
  let nextStart = 0;
  function cancel() {
    const ticket = current;
    current = null;
    if (!ticket) return;
    clear(ticket.wait);
    ticket.abort.abort();
    if (ticket.secret) void api.cancel(ticket.secret).catch(() => {});
  }

  function failure(ticket, state) {
    if (current !== ticket) return;
    cancel();
    render({ state });
  }

  function wait(ticket, ms) {
    const ttl = ticket.expires - clock.now();
    if (ttl <= 0) return failure(ticket, "expired");
    ticket.wait = timer(() => void poll(ticket), Math.min(ttl, ms));
  }

  async function poll(ticket) {
    if (current !== ticket) return;
    if (clock.now() >= ticket.expires) return failure(ticket, "expired");
    try {
      const { status, data } = await api.poll(ticket.secret, ticket.abort.signal);
      if (current !== ticket) return;
      if (status === 410) {
        ticket.secret = null;
        return failure(ticket, "expired");
      }
      if (status === 429 || status >= 500) {
        ticket.delay = Math.min(60000, ticket.delay * 2);
        return wait(ticket, ticket.delay);
      }
      if (status === 200 && data?.status === "pending") {
        ticket.delay = ticket.interval;
        return wait(ticket, ticket.delay);
      }
      if (status !== 200 || data?.status !== "approved") return failure(ticket, "error");
      ticket.secret = null;
      if (!(await api.signedIn(ticket.abort.signal))) return failure(ticket, "error");
      if (current !== ticket) return;
      current = null;
      connected();
    } catch {
      if (current !== ticket) return;
      if (!ticket.secret) return failure(ticket, "error");
      ticket.delay = Math.min(60000, ticket.delay * 2);
      wait(ticket, ticket.delay);
    }
  }

  async function open() {
    const ticket = current;
    if (!ticket?.secret) return;
    try {
      await openBrowser(VERIFY);
    } catch {
      if (ticket === current) render({ ...ticket.public, manual: true });
    }
  }

  async function start() {
    if (current) return;
    if (clock.now() < nextStart) return render({ state: "limited" });
    const ticket = { abort: new AbortController() };
    current = ticket;
    render({ state: "connecting" });
    try {
      const client = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux";
      const { status, data } = await api.start(client, ticket.abort.signal);
      if (current !== ticket) return;
      if (status === 429) {
        nextStart = clock.now() + 30000;
        return failure(ticket, "limited");
      }
      if (status !== 200 || !validTicket(data)) return failure(ticket, "error");
      ticket.secret = data.deviceSecret;
      ticket.delay = ticket.interval = data.interval * 1000;
      ticket.expires = clock.now() + data.expiresIn * 1000;
      ticket.public = { state: "waiting", code: data.code, expires: ticket.expires };
      render(ticket.public);
      wait(ticket, ticket.delay);
      void open();
    } catch { failure(ticket, "error"); }
  }

  return { start, cancel, open };
}

module.exports = { authApi, createPairing };
