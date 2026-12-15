// Test-only entrypoint. This directory is never packaged. All DNS is disabled and all
// system-browser requests are captured in memory. HTTP authentication uses a real
// loopback server and a separate, temporary Chromium profile for cookie verification.
const { app, session, BrowserWindow, shell, globalShortcut, dialog } = require("electron");
const http = require("node:http");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { SITE, VERIFY } = require("../src/policy.cjs");

const profile = path.join(__dirname, "../test-profile");
fs.mkdirSync(profile, { recursive: true });
app.setPath("userData", fs.mkdtempSync(path.join(profile, "instance-")));
app.commandLine.appendSwitch("host-resolver-rules", "MAP * ~NOTFOUND, EXCLUDE 127.0.0.1");
app.commandLine.appendSwitch("disable-background-networking");
app.disableHardwareAcceleration();
BrowserWindow.prototype.show = () => {};
globalShortcut.register = (_key, fn) => { app.testHotkey = fn; return true; };
app.testEvents = [];
// Never restart the real process in the fixture. Simulate a system refusing
// the request after it has passed both the preload and main-process guards.
app.relaunch = () => {
  app.testEvents.push("relaunch");
  throw new Error("Test-only relaunch failure");
};
app.testForeground = () => {
  const win = BrowserWindow.getAllWindows()[0];
  win.isFocused = () => true;
  win.isVisible = () => true;
  win.webContents.setBackgroundThrottling(false);
};
dialog.showMessageBox = async (_window, options) => {
  app.testEvents.push("dialog " + options.message);
  return { response: 0 };
};
shell.openExternal = async (target) => {
  if (target !== VERIFY) {
    app.testEvents.push("outside " + target);
    return;
  }
  assert.equal(target, VERIFY);
  app.testEvents.push("browser");
};

let back;
const server = http.createServer(async (req, res) => {
  let text = "";
  for await (const chunk of req) text += chunk;
  const data = text ? JSON.parse(text) : null;
  app.testEvents.push(req.method + " " + (req.headers.origin || "none") + " " + (req.headers["sec-fetch-site"] || "none"));
  const send = (payload, code = 200) => {
    res.writeHead(code, { "Content-Type": "application/json" });
    res.end(JSON.stringify(payload));
  };
  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Origin", SITE);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Allow-Methods", "POST");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    return send({});
  }
  if (req.method === "POST") {
    assert.equal(req.headers["content-type"], "application/json");
    if (req.headers.origin) assert.equal(req.headers.origin, SITE);
    if (!req.headers.origin) assert.ok([undefined, "none", "same-origin"].includes(req.headers["sec-fetch-site"]));
  }
  app.testEvents.push(req.url);
  switch (req.url) {
    case "/api/auth/me":
      if (req.headers.cookie !== "fixture=approved") return send({}, 401);
      return send({ user: { id: "local-user" } });
    case "/api/auth/device/start":
      assert.ok(["windows", "macos", "linux"].includes(data.client));
      return send({ code: "ABCD-EFGH", expiresIn: 300, interval: 2, deviceSecret: "a".repeat(64) });
    case "/api/auth/device/cancel":
      return send({ ok: true });
    case "/api/auth/device/poll":
      assert.equal(data.deviceSecret, "a".repeat(64));
      res.setHeader("Set-Cookie", "fixture=approved; Path=/; HttpOnly; SameSite=Lax");
      return send({ status: "approved" });
    default:
      return send({}, 404);
  }
});
const running = new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
app.whenReady().then(() => {
  const ses = session.fromPartition("persist:stringer");
  back = session.fromPartition("loopback-in-memory");
  ses.fetch = async (url, opts) => {
    await running;
    assert.equal(new URL(url).origin, SITE);
    try {
      const response = await back.fetch("http://127.0.0.1:" + server.address().port + new URL(url).pathname, opts);
      app.testEvents.push("HTTP " + response.status);
      return response;
    } catch (e) {
      app.testEvents.push(e.message);
      throw e;
    }
  };
  ses.protocol.handle("https", (req) => {
    if (req.url !== SITE + "/") return new Response(null, { status: 404 });
    return new Response('<!doctype html><h1>Testkonto</h1><a href="/logga-in">Logga ut</a>', {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  });
});
app.on("will-quit", () => server.close());
// Exercise the real window/IPC lifecycle without waiting for a minute or
// putting any time controls in production code.
const idle = require("../src/idle.cjs");
const trackIdle = idle.trackIdle;
idle.trackIdle = (win, opts) => {
  let countdown;
  app.testIdle = () => {
    win.emit("hide");
    assert.ok(countdown);
    countdown();
    countdown = undefined;
  };
  return trackIdle(win, {
    ...opts,
    schedule(fn) { countdown = fn; return { unref() {} }; },
    clear() { countdown = undefined; },
  });
};
require("../src/main.cjs");
