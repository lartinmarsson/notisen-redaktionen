"use strict";

const { GATE, classify } = require("./policy.cjs");

// Keep short switches instant. Under pressure, try earlier, but never unload a
// workspace: it owns the socket, notifications, drafts and pending operations.
function idleDelay(memory) {
  const available = memory.free + (memory.purgeable ?? 0);
  return available < Math.min(memory.total / 10, 1024 * 1024) ? 15_000 : 60_000;
}

function trackIdle(win, { canSleep, sleep, schedule = setTimeout, clear = clearTimeout, memory = process.getSystemMemoryInfo }) {
  const wc = win.webContents;
  let hidden = false;
  let timer;
  function cancel() {
    hidden = false;
    clear(timer);
    timer = undefined;
  }
  function queue() {
    if (!hidden || timer) return;
    timer = schedule(() => {
      timer = undefined;
      if (!hidden || win.isDestroyed() || wc.isDestroyed() || wc.isCrashed() ||
          wc.isLoadingMainFrame() || wc.isCurrentlyAudible()) return;
      const minimized = win.isMinimized();
      if (!minimized && win.isVisible()) return;
      const url = wc.getURL();
      // Don't remove a minimized window from the taskbar or Dock.
      if (url === GATE && !minimized && canSleep()) sleep();
      else if (classify(url) === "app") wc.send("memory:hidden");
    }, idleDelay(memory()));
    timer.unref();
  }
  function hide() { hidden = true; queue(); }
  win.on("hide", hide);
  win.on("minimize", hide);
  win.on("show", cancel);
  win.on("restore", cancel);
  win.on("closed", cancel);
  wc.on("did-finish-load", queue);
  return queue;
}

module.exports = { idleDelay, trackIdle };
