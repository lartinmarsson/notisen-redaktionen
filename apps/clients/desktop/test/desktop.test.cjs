"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { GATE, SITE, VERIFY, classify, returnPath, allowsPermission, topFrameRequest } = require("../src/policy.cjs");
const { createPairing, authApi } = require("../src/pair.cjs");

const secret = "1".repeat(64);
const start = { status: 200, data: { code: "ABCD-EFGH", expiresIn: 300, interval: 3, deviceSecret: secret } };
const approved = { status: 200, data: { status: "approved" } };
function setup(overrides = {}) {
  const states = [], opened = [], timers = [], sessions = [], revoked = [];
  let connected = 0, now = 0;
  const api = {
    start: async () => start,
    poll: async (s) => { sessions.push(s); return approved; },
    signedIn: async () => true,
    cancel: async (s) => revoked.push(s),
    ...overrides,
  };
  const flow = createPairing({
    api,
    openBrowser: async (url) => opened.push(url),
    render: (data) => states.push(data),
    connected: () => connected++,
    clock: { now: () => now },
    timer(fn, ms) { const call = { fn, ms }; timers.push(call); return call; },
    clear(item) { if (item) item.cancelled = true; },
  });
  return { flow, states, opened, sessions, revoked, timers, connected: () => connected,
    async tick() {
      const t = timers.shift();
      now += t.ms;
      if (!t.cancelled) t.fn();
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

test("only fixed HTTPS Stringer pages can render, and Google sign-in stays out of Electron", () => {
  assert.equal(classify(SITE + "/bot/123"), "app");
  assert.equal(classify(SITE + "/logga-in?x=3"), "login");
  assert.equal(classify(SITE + "/api/auth/google/start"), "login");
  assert.equal(classify(SITE + "/api/bots"), "api");
  assert.equal(classify(SITE + ".example.org"), "external");
  for (const scheme of ["http://localhost:3000", "file:///C:/", "javascript:void(0)", GATE, SITE + "@example.org"]) {
    assert.equal(classify(scheme), "blocked");
  }
});

test("only a safe deep link inside Stringer can survive renewed sign-in", () => {
  const from = (p) => SITE + "/logga-in?returnTo=" + encodeURIComponent(p);
  assert.equal(returnPath(from("/bot/42?q=test")), "/bot/42?q=test");
  for (const p of ["//outside.example", "/\\outside.example", "/../api/auth/me", "/koppla-app", "/logga-in"]) {
    assert.equal(returnPath(from(p)), "/");
  }
});

test("permission requests are denied outside the main frame, camera requests never pass", () => {
  const d = { isMainFrame: true, requestingUrl: SITE, mediaTypes: ["audio"] };
  assert.equal(allowsPermission("media", d), true);
  assert.equal(allowsPermission("media", { ...d, mediaTypes: ["audio", "video"] }), false);
  assert.equal(allowsPermission("media", { ...d, requestingUrl: "https://example.org" }), false);
  assert.equal(allowsPermission("media", { ...d, isMainFrame: false }), false);
  assert.equal(allowsPermission("openExternal", d), false);
});

test("device IPC requires the exact local main frame", () => {
  const mainFrame = { url: GATE };
  const wc = { isDestroyed: () => false, mainFrame, getURL: () => GATE };
  assert.ok(topFrameRequest(wc, mainFrame, GATE));
  assert.equal(topFrameRequest(wc, { ...mainFrame }, GATE), false);
  assert.equal(topFrameRequest({ ...wc, getURL: () => SITE }, mainFrame, GATE), false);
});

test("pairing uses one browser launch, fixed URL, main-only secret and verified session", async () => {
  const f = setup();
  assert.equal(f.opened.length, 0);
  await Promise.all([f.flow.start(), f.flow.start()]);
  assert.deepEqual(f.opened, [VERIFY]);
  assert.equal(JSON.stringify(f.states).includes(secret), false);
  assert.equal(f.states.at(-1).code, "ABCD-EFGH");
  assert.equal(f.timers[0].ms, 3000);
  assert.equal(f.connected(), 0);
  await f.tick();
  assert.deepEqual(f.sessions, [secret]);
  assert.equal(f.connected(), 1);
  assert.equal(f.timers.length, 0);
});

test("an approved code without a working cookie never enters the app", async () => {
  const f = setup({ signedIn: async () => false });
  await f.flow.start();
  await f.tick();
  assert.equal(f.states.at(-1).state, "error");
  assert.equal(f.connected(), 0);
});

test("cancel stops polling, revokes the outstanding code and drops late results", async () => {
  let complete;
  const f = setup({ poll: () => new Promise((resolve) => complete = resolve) });
  await f.flow.start();
  await f.tick();
  f.flow.cancel();
  complete(approved);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.connected(), 0);
  assert.deepEqual(f.revoked, [secret]);
});

test("backoff recovers after 429 and a pending code expires on 410", async () => {
  const responses = [{ status: 429 }, { status: 200, data: { status: "pending" } }, { status: 410 }];
  const f = setup({ poll: async () => responses.shift() });
  await f.flow.start();
  await f.tick();
  assert.equal(f.timers[0].ms, 6000);
  await f.tick();
  assert.equal(f.timers[0].ms, 3000);
  await f.tick();
  assert.equal(f.states.at(-1).state, "expired");
  assert.equal(f.connected(), 0);
});

test("malformed tickets never reach the renderer", async () => {
  const f = setup({ start: async () => ({ ...start, data: { ...start.data, code: secret } }) });
  await f.flow.start();
  assert.equal(f.states.at(-1).state, "error");
  assert.deepEqual(f.opened, []);
  assert.equal(JSON.stringify(f.states).includes(secret), false);
});

test("credentialed API calls reject redirects and never send the device secret as a query", async () => {
  const calls = [];
  const api = authApi({ fetch: async (url, opts) => {
    calls.push({ url, opts });
    return new Response(JSON.stringify({ user: { id: "fake" } }));
  } });
  await api.start("windows");
  await api.poll(secret);
  assert.ok(await api.signedIn());
  assert.equal(calls[0].opts.body, '{"client":"windows"}');
  assert.equal(calls[1].url, SITE + "/api/auth/device/poll");
  assert.equal(JSON.parse(calls[1].opts.body).deviceSecret, secret);
  for (const { url, opts } of calls) {
    assert.equal(opts.credentials, "include");
    assert.equal(opts.redirect, "error");
    assert.equal(url.includes(secret), false);
  }
});
