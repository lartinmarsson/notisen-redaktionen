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
  let blocked = false, now = 0, onClick;
  const document = { hidden: false, documentElement: { hasAttribute: () => blocked } };
  vm.runInNewContext(source, {
    require: () => ({ ipcRenderer, contextBridge }),
    process: { isMainFrame }, location: { origin }, document,
    performance: { now: () => now },
    window: { addEventListener(event, fn) { if (event === "click") onClick = fn; } },
  });
  return {
    api, calls, document, ipcRenderer,
    block() { blocked = true; },
    advance() { now += 9000; },
    click(target, isTrusted = true) {
      onClick({ isTrusted, target: { closest: () => ({ dataset: { stringerUpdate: target } }) } });
    },
  };
}

test("the update bridge exposes no IPC, pairing, installer or frame privileges", () => {
  assert.deepEqual(preload(SITE, false).api, {});
  assert.deepEqual(preload("https://example.org").api, {});
  const { api, ipcRenderer, calls } = preload();
  assert.deepEqual(Object.keys(api), ["stringerUpdates"]);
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
