"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { classify } = require("./policy.cjs");

// Keep only the chat route, never query parameters, drafts, or an external URL.
// Consume once at startup, and only use it after checking the device session.
const chat = /^\/(?:bot|grupp)\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const file = dir => path.join(dir, "resume-update.json");

function saveChat(dir, url) {
  if (classify(url) !== "app") return;
  const route = new URL(url).pathname;
  if (chat.test(route)) {
    try {
      fs.writeFileSync(file(dir), JSON.stringify({ route, at: Date.now() }), { flag: "wx", mode: 0o600 });
    } catch { /* The regular home page also works after an update. */ }
  }
}

function takeChat(dir) {
  try {
    const raw = fs.readFileSync(file(dir), "utf8");
    fs.unlinkSync(file(dir));
    const { route, at } = JSON.parse(raw);
    const age = Date.now() - at;
    if (age >= 0 && age < 10 * 60_000 && typeof route === "string" && chat.test(route)) return route;
  } catch { /* No pending restart, or the file could not be consumed. */ }
  return "/";
}

module.exports = { saveChat, takeChat };
