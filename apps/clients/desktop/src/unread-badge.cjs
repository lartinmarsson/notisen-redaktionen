"use strict";

const { classify, topFrameRequest } = require("./policy.cjs");

// Windows overlays are only 16 px. Render locally at that size, with a white
// pixel font and a red background. No renderer-provided images or paths.
const digits = {
  0: [7,5,5,5,7], 1: [2,6,2,2,7], 2: [7,1,7,4,7], 3: [7,1,7,1,7],
  4: [5,5,7,1,1], 5: [7,4,7,1,7], 6: [7,4,7,5,7], 7: [7,1,2,2,2],
  8: [7,5,7,5,7], 9: [7,5,7,1,7], "+": [0,2,7,2,0],
};

function bitmap(count) {
  const text = count > 99 ? "99+" : String(count);
  const width = text.length === 1 ? 2 : 1;
  const height = text.length === 3 ? 1 : 2;
  const left = Math.floor((16 - ((3 * width + 1) * text.length - 1)) / 2);
  const top = Math.floor((16 - 5 * height) / 2);
  const pixels = Buffer.alloc(16 * 16 * 4);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      if (Math.hypot(x - 7.5, y - 7.5) <= 8) pixels.writeUInt32LE(0xffcc143e, (y * 16 + x) * 4);
    }
  }
  for (let i = 0; i < text.length; i++) {
    for (let y = 0; y < 5 * height; y++) {
      const row = digits[text[i]][Math.floor(y / height)];
      for (let x = 0; x < 3 * width; x++) {
        if (row & (4 >> Math.floor(x / width))) {
          const offset = (top + y) * 16 + left + i * (3 * width + 1) + x;
          pixels.writeUInt32LE(0xffffffff, offset * 4);
        }
      }
    }
  }
  return pixels;
}

function bindUnreadBadge(win, nativeImage) {
  const wc = win.webContents;
  let count = 0;
  function draw() {
    if (win.isDestroyed()) return;
    const icon = count ? nativeImage.createFromBitmap(bitmap(count), { width: 16, height: 16 }) : null;
    const label = count === 1 ? "1 oläst meddelande" : count + " olästa meddelanden";
    win.setOverlayIcon(icon, count ? label : "");
  }
  function set(value) {
    if (count === value) return;
    count = value;
    draw();
  }
  wc.ipc.on("badge:unread", ({ sender, senderFrame }, value) => {
    if (sender !== wc || wc.isDestroyed() || !Number.isSafeInteger(value) || value < 0) return;
    const url = wc.getURL();
    if (classify(url) === "app" && topFrameRequest(wc, senderFrame, url)) set(value);
  });
  wc.on("did-navigate", () => set(0));
  wc.on("render-process-gone", () => set(0));
  win.on("show", draw);
  win.on("restore", draw);
}

module.exports = { bindUnreadBadge };
