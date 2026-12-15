"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const vm = require("node:vm");
const { GATE, SITE } = require("../src/policy.cjs");
const { idleDelay, trackIdle } = require("../src/idle.cjs");

const GiB = 1024 * 1024; // KiB used by Electron.
const memory = () => ({ free: GiB * 3, total: GiB * 8 });

function setup() {
  const events = [];
  const win = new EventEmitter();
  const wc = win.webContents = new EventEmitter();
  let url = GATE, timer;
  win.isMinimized = win.isVisible = win.isDestroyed = () => false;
  wc.isDestroyed = wc.isCrashed = wc.isLoadingMainFrame = wc.isCurrentlyAudible = () => false;
  wc.getURL = () => url;
  wc.send = channel => events.push(channel);
  const options = {
    canSleep: () => true,
    sleep: () => events.push("sleep"),
    memory,
    schedule(fn, time) {
      assert.equal(timer, undefined);
      timer = { fn, time, unref() {} };
      return timer;
    },
    clear() { timer = undefined; },
  };
  const changed = trackIdle(win, options);
  return {
    win, wc, events, changed,
    setUrl(value) { url = value; },
    tick() {
      const callback = timer?.fn;
      timer = undefined;
      callback?.();
    },
  };
}

test("shorter grace period only when both absolute and relative available memory are low", () => {
  assert.equal(idleDelay(memory()), 60_000);
  assert.equal(idleDelay({ free: GiB / 2, total: GiB * 8 }), 15_000);
  assert.equal(idleDelay({ free: GiB / 2, total: GiB * 4 }), 60_000);
  assert.equal(idleDelay({ free: GiB / 2, total: GiB * 8, purgeable: GiB }), 60_000);
});

test("quick hide/show and minimize/restore leave no timers; a minimized gate stays on the taskbar", () => {
  const { win, events, tick } = setup();
  win.emit("hide");
  win.emit("show");
  tick();
  win.emit("minimize");
  win.emit("restore");
  tick();
  win.isMinimized = () => true;
  win.emit("minimize");
  tick();
  assert.deepEqual(events, []);
  win.isMinimized = () => false;
  win.emit("hide");
  win.emit("hide");
  tick();
  assert.deepEqual(events, ["sleep"]);
});

test("a workspace that replaces a hidden sign-in is never discarded, even when idle", () => {
  const { win, wc, setUrl, tick, events, changed } = setup();
  win.emit("hide");
  setUrl(SITE + "/bots/alpha");
  changed();
  tick();
  tick();
  assert.deepEqual(events, ["memory:hidden"]);
  wc.isCurrentlyAudible = () => true;
  changed();
  tick();
  wc.isCurrentlyAudible = () => false;
  setUrl("https://example.invalid/");
  changed();
  tick();
  setUrl(GATE);
  wc.isLoadingMainFrame = () => true;
  changed();
  tick();
  wc.isLoadingMainFrame = () => false;
  changed();
  win.emit("closed");
  tick();
  assert.deepEqual(events, ["memory:hidden"]);
});

test("the isolated preload trims unused resources only for unblocked hidden pages", () => {
  const ipcRenderer = new EventEmitter();
  let cleared = 0, blocked = true;
  const images = { size: 3_000_000, liveSize: 2_500_000 };
  const webFrame = {
    getResourceUsage: () => ({ images }),
    clearCache: () => cleared++,
  };
  const document = { hidden: true, documentElement: { hasAttribute: () => blocked } };
  const preload = fs.readFileSync(require.resolve("../src/gate-preload.cjs"), "utf8");
  vm.runInNewContext(preload, {
    require: () => ({ ipcRenderer, webFrame, contextBridge: { exposeInMainWorld() {} } }),
    window: { addEventListener() {} },
    process: { isMainFrame: true }, location: { origin: SITE }, document,
  });
  const trim = () => ipcRenderer.emit("memory:hidden");
  blocked = false;
  trim();
  images.liveSize = 1;
  blocked = true;
  trim();
  document.hidden = blocked = false;
  trim();
  assert.equal(cleared, 0);
  document.hidden = true;
  trim();
  assert.equal(cleared, 1);
});
