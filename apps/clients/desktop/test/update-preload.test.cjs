"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const vm = require("node:vm");
const { SITE } = require("../src/policy.cjs");

function preload(origin = SITE, isMainFrame = true) {
  const source = fs.readFileSync(require.resolve("../src/gate-preload.cjs"), "utf8");
  const ipcRenderer = new EventEmitter();
  const calls = [];
  ipcRenderer.invoke = (...args) => { calls.push(args); return true; };
  ipcRenderer.send = (...args) => { calls.push(args); };
  const api = {};
  const contextBridge = { exposeInMainWorld: (key, value) => { api[key] = value; } };
  let blocked = false, now = 0;
  const events = new EventEmitter();
  const document = { hidden: false, documentElement: { hasAttribute: () => blocked } };
  vm.runInNewContext(source, {
    require: () => ({ ipcRenderer, contextBridge }),
    process: { isMainFrame, platform: "win32" }, location: { origin }, document,
    performance: { now: () => now },
    window: { addEventListener(event, fn) { events.on(event, fn); } },
  });
  return {
    api, calls, document, ipcRenderer, events,
    block() { blocked = true; },
    advance() { now += 9000; },
    click(target, isTrusted = true) {
      events.emit("click", { isTrusted, target: { closest: () => ({ dataset: { stringerUpdate: target } }) } });
    },
  };
}

test("direct links require a trusted activation of an external HTTPS anchor in the visible main frame", () => {
  const view = preload();
  function activate(v, href, props = {}, download = false) {
    const link = new URL(href);
    link.hasAttribute = () => download;
    let prevented = false;
    const event = { type: "click", isTrusted: true, cancelable: true, button: 0, ...props,
      target: { closest: selector => selector === "a[href]" ? link : null },
      preventDefault() { prevented = true; } };
    v.events.emit(event.type, event);
    return prevented;
  }
  const url = "https://source.example.org/news";
  for (const href of [SITE + "/api/doc", SITE + "/logga-in", SITE + "/chat", "https://name:pw@example.org/",
    "https://example.org/" + "x".repeat(4096), "javascript:alert(1)", "file:///test", "http://example.org", "mailto:test@example.org"]) {
    assert.equal(activate(view, href), false);
  }
  for (const props of [{ isTrusted: false }, { cancelable: false }, { defaultPrevented: true }, { type: "auxclick", button: 2 }]) {
    assert.equal(activate(view, url, props), false);
  }
  assert.equal(activate(view, url, {}, true), false);
  assert.equal(activate(preload(SITE, false), url), false);
  assert.equal(activate(preload("https://example.org"), url), false);
  view.document.hidden = true;
  assert.equal(activate(view, url), false);
  view.document.hidden = false;
  assert.deepEqual(view.calls, []);
  assert.equal(activate(view, url), true);
  assert.equal(activate(view, url, { type: "auxclick", button: 1 }), true);
  assert.deepEqual(view.calls, [["link:activated", url], ["link:activated", url]]);
});

test("the taskbar accepts only nonnegative integer counts", () => {
  const { api, calls } = preload();
  for (const n of ["3", {}, -1, 0.1, NaN, Infinity, null]) api.stringerBadge.setUnread(n);
  api.stringerBadge.setUnread(2);
  api.stringerBadge.setUnread(0);
  assert.deepEqual(calls, [["badge:unread", 2], ["badge:unread", 0]]);
});

test("the update bridge exposes no IPC, pairing, installer or frame privileges", () => {
  assert.deepEqual(preload(SITE, false).api, {});
  assert.deepEqual(preload("https://example.org").api, {});
  const { api, ipcRenderer, calls } = preload();
  assert.deepEqual(Object.keys(api), ["stringerBadge", "stringerUpdates"]);
  const seen = [];
  const stop = api.stringerUpdates.watch((...args) => seen.push(args));
  ipcRenderer.emit("update:status", { sender: "private" }, { phase: "idle" });
  stop();
  api.stringerUpdates.check();
  assert.deepEqual(seen, [[{ phase: "idle" }]]);
  assert.equal(ipcRenderer.listenerCount("update:status"), 0);
  assert.deepEqual(calls, [["update:observe"], ["update:check"]]);
});

test("only one real click on a matching update can request a restart", async () => {
  const { api, click, calls, advance, block, document } = preload();
  const { apply } = api.stringerUpdates;
  const target = "web:next";
  click(target, false);
  assert.equal(await apply(target), false);
  click(target);
  assert.equal(await apply("desktop:1.2.3"), false);
  click(target);
  advance();
  assert.equal(await apply(target), false);
  click(target);
  assert.equal(await apply(target), true);
  assert.equal(await apply(target), false);
  click(target);
  document.hidden = true;
  assert.equal(await apply(target), false);
  document.hidden = false;
  click(target);
  block();
  assert.equal(await apply(target), false);
  assert.deepEqual(calls, [["update:apply", target]]);
});
