"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { bindUnreadBadge } = require("../src/unread-badge.cjs");
const { SITE, GATE } = require("../src/policy.cjs");

test("Windows shows unread counts only from the Stringer main frame and clears on logout or read", () => {
  const calls = [];
  const frame = { url: SITE + "/bot/123" };
  const wc = Object.assign(new EventEmitter(), {
    ipc: new EventEmitter(), getURL: () => frame.url, mainFrame: frame, isDestroyed: () => false,
  });
  const win = Object.assign(new EventEmitter(), {
    isDestroyed: () => false, webContents: wc, setOverlayIcon: (...args) => calls.push(args),
  });
  bindUnreadBadge(win, { createFromBitmap(buffer, size) {
    assert.deepEqual(size, { width: 16, height: 16 });
    assert.equal(buffer.length, 1024);
    assert.equal(buffer.readUInt32LE(0), 0);
    assert.ok(buffer.includes(Buffer.from([255, 255, 255, 255])));
    return buffer;
  } });
  const set = (n, senderFrame = frame) => wc.ipc.emit("badge:unread", { sender: wc, senderFrame }, n);
  set(45, { ...frame });
  for (const v of ["8", NaN, -1, 2.3]) set(v);
  assert.equal(calls.length, 0);
  set(1);
  set(1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1], "1 oläst meddelande");
  set(12);
  assert.equal(calls[1][1], "12 olästa meddelanden");
  assert.notDeepEqual(calls[1][0], calls[0][0]);
  win.emit("restore");
  assert.deepEqual(calls[2], calls[1]);
  set(100);
  set(555);
  assert.deepEqual(calls[3][0], calls[4][0]);
  assert.equal(calls[4][1], "555 olästa meddelanden");
  set(0);
  assert.deepEqual(calls.at(-1), [null, ""]);
  set(8);
  wc.emit("did-navigate");
  for (const url of [SITE + "/logga-in", GATE, "https://example.net"]) {
    frame.url = url;
    set(9);
  }
  assert.deepEqual(calls.at(-1), [null, ""]);
});
