"use strict";

const path = require("node:path");
const {
  app, BrowserWindow, dialog, globalShortcut, Menu, nativeImage, screen,
  protocol, session, shell, Tray,
} = require("electron");
const { secureSession, restrictNavigation } = require("./security.cjs");
const { authApi, createPairing } = require("./pair.cjs");
const { trackIdle } = require("./idle.cjs");
const { SITE, GATE, classify, returnPath, topFrameRequest } = require("./policy.cjs");

const mac = process.platform === "darwin";
const asset = (name) => path.join(__dirname, "../assets", name);
const hotkey = "CommandOrControl+Shift+K";
const signed = app.isPackaged && require("../package.json").stringerSignedRelease === true;
let win, tray, pair, quitAllowed = false, confirming = false;
let sleeping = null;

app.enableSandbox();
app.setAppUserModelId("se.notisenmedia.stringer");
protocol.registerSchemesAsPrivileged([
  { scheme: "stringer-shell", privileges: { standard: true, secure: true } },
]);

function show() {
  if (sleeping !== null && !quitAllowed) {
    const landing = sleeping;
    sleeping = null;
    create(landing);
    return;
  }
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function findBot() {
  show();
  if (!win || win.isDestroyed() || classify(win.webContents.getURL()) !== "app") return;
  win.webContents.focus();
  // Reuse Stringer's Ctrl/Cmd+K command, including its existing modal checks.
  for (const type of ["keyDown", "keyUp"]) {
    win.webContents.sendInputEvent({ type, keyCode: "K", modifiers: [mac ? "meta" : "control"] });
  }
}

async function confirmExit() {
  if (!win || win.isDestroyed() || classify(win.webContents.getURL()) !== "app") return true;
  if (confirming) return false;
  confirming = true;
  try {
    const blocked = await win.webContents.executeJavaScript(
      "document.documentElement.hasAttribute('data-stringer-update-blocked')"
    ).catch(() => true);
    if (!blocked) return true;
    show();
    const choice = await dialog.showMessageBox(win, {
      type: "warning", buttons: ["Fortsätt arbeta", "Avsluta ändå"], defaultId: 0, cancelId: 0,
      message: "Det finns osparat arbete i Stringer",
      detail: "Utkast, pågående inspelningar eller uppladdningar kan gå förlorade om du avslutar.",
    });
    return choice.response === 1;
  } finally { confirming = false; }
}

async function exit(restart = false) {
  if (!(await confirmExit())) return;
  quitAllowed = true;
  if (restart && signed) require("electron-updater").autoUpdater.quitAndInstall(false, true);
  else app.quit();
}

function updates() {
  if (!signed) return;
  const { autoUpdater } = require("electron-updater");
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowDowngrade = false;
  autoUpdater.on("error", () => { /* An offline device retries at the next check. */ });
  autoUpdater.on("update-downloaded", async () => {
    if (!win || win.isDestroyed()) return;
    const { response } = await dialog.showMessageBox(win, {
      type: "info", buttons: ["Senare", "Starta om"], defaultId: 0, cancelId: 0,
      message: "En uppdatering till Stringer är klar.",
    });
    if (response === 1) void exit(true);
  });
  const check = () => void autoUpdater.checkForUpdates().catch(() => {});
  setTimeout(check, 30000).unref();
  setInterval(check, 6 * 3600000).unref();
}

function menus() {
  const closeItem = { label: "Avsluta Stringer", accelerator: "CommandOrControl+Q", click: () => void exit() };
  const botItem = { label: "Sök bot eller grupp", click: findBot };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: "Stringer", submenu: [
      { label: "Visa Stringer", click: show }, botItem, { type: "separator" },
      { label: "Om Stringer", click: () => app.showAboutPanel() },
      { label: "Dölj fönstret", accelerator: "CommandOrControl+W", click: () => win.close() },
      closeItem,
    ] },
    { label: "Redigera", submenu: [
      { role: "undo", label: "Ångra" }, { role: "redo", label: "Gör om" }, { type: "separator" },
      { role: "cut", label: "Klipp ut" }, { role: "copy", label: "Kopiera" },
      { role: "paste", label: "Klistra in" }, { role: "selectAll", label: "Markera allt" },
    ] },
    { label: "Visa", submenu: [
      { role: "zoomIn", label: "Zooma in" }, { role: "zoomOut", label: "Zooma ut" },
      { role: "resetZoom", label: "Normal storlek" }, { role: "togglefullscreen", label: "Helskärm" },
    ] },
  ]));
  const registered = globalShortcut.register(hotkey, findBot);
  const icon = nativeImage.createFromPath(asset(mac ? "trayTemplate.png" : "tray.png")).resize({ width: mac ? 18 : 24 });
  if (mac) icon.setTemplateImage(true);
  tray = new Tray(icon);
  const shortcut = registered ? (mac ? "⌘⇧K" : "Ctrl+Skift+K") : "";
  tray.setToolTip(shortcut ? "Stringer · " + shortcut : "Stringer");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Stringer " + app.getVersion(), enabled: false },
    { type: "separator" },
    { label: "Visa Stringer", click: show },
    { ...botItem, label: shortcut ? "Sök bot  ·  " + shortcut : botItem.label },
    { type: "separator" }, closeItem,
  ]));
  tray.on("click", show);
}

function create(landing = "/") {
  const ses = session.fromPartition("persist:stringer");
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    title: "Stringer", show: false, width: Math.min(width, 1240), height: Math.min(height, 840),
    minWidth: 620, minHeight: 520,
    backgroundColor: "#15140f", icon: asset("icon.png"), autoHideMenuBar: true,
    webPreferences: {
      session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false,
      nodeIntegrationInSubFrames: false, webviewTag: false, webSecurity: true,
      allowRunningInsecureContent: false, devTools: !app.isPackaged,
      navigateOnDragDrop: false, preload: path.join(__dirname, "gate-preload.cjs"),
    },
  });
  const wc = win.webContents;
  let state = { state: "checking" };
  let checking = false;
  let changing = false;
  const api = authApi(ses);
  const queueIdle = trackIdle(win, {
    canSleep: () => !!tray && !checking && !changing && !confirming && !quitAllowed &&
      ["ready", "expired", "limited", "offline", "error"].includes(state.state),
    sleep: () => {
      const old = win;
      sleeping = landing;
      pair = null;
      win = null;
      old.destroy();
    },
  });
  function render(next) {
    state = next;
    queueIdle();
    if (!wc.isDestroyed() && wc.getURL() === GATE) wc.send("pair:status", state);
  }
  async function gate(next) {
    pair.cancel();
    render({ state: next });
    if (wc.getURL() !== GATE || wc.isCrashed()) {
      await win.loadURL(GATE);
      wc.navigationHistory.clear();
    }
  }
  function loadApp() {
    changing = true;
    const target = SITE + landing;
    landing = "/";
    render({ state: "checking" });
    void win.loadURL(target).then(() => {
      if (!wc.isDestroyed()) wc.navigationHistory.clear();
    }).catch((error) => {
      if (!wc.isDestroyed() && error.code !== "ERR_ABORTED") void gate("offline");
    }).finally(() => { changing = false; });
  }
  async function check() {
    if (checking || changing) return;
    checking = true;
    render({ state: "checking" });
    try {
      if (await api.signedIn()) loadApp();
      else render({ state: "ready" });
    } catch { render({ state: "offline" }); }
    finally { checking = false; }
  }

  pair = createPairing({ api, render, openBrowser: (url) => shell.openExternal(url), connected: loadApp });
  restrictNavigation(win, (url) => {
    landing = returnPath(url);
    void gate("ready");
  });
  const onGate = (event, fn) => wc.ipc.on(event, ({ sender, senderFrame }) => {
    if (sender === wc && topFrameRequest(wc, senderFrame, GATE)) fn();
  });
  onGate("pair:ready", () => render(state));
  onGate("pair:begin", () => {
    if (!changing && !checking && ["ready", "expired", "limited"].includes(state.state)) void pair.start();
  });
  onGate("pair:open", () => void pair.open());
  onGate("pair:cancel", () => {
    if (!["connecting", "waiting"].includes(state.state)) return;
    pair.cancel();
    render({ state: "ready" });
  });
  onGate("pair:retry", () => {
    if (["error", "offline"].includes(state.state)) void check();
  });
  wc.on("render-process-gone", () => {
    if (!quitAllowed && win && !wc.isDestroyed() && win.webContents === wc) void gate("offline");
  });
  win.once("ready-to-show", show);
  win.on("close", (e) => {
    if (quitAllowed) return;
    e.preventDefault();
    if (tray) win.hide();
    else void exit();
  });
  void gate("checking").then(check);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", show);
  app.on("activate", show);
  app.on("window-all-closed", () => {
    if (sleeping === null && !quitAllowed) app.quit();
  });
  app.on("before-quit", (e) => {
    if (!quitAllowed && win && !win.isDestroyed()) {
      e.preventDefault();
      void exit();
      return;
    }
    pair?.cancel();
  });
  app.on("will-quit", () => {
    globalShortcut.unregisterAll();
    tray?.destroy();
  });
  app.whenReady().then(() => {
    secureSession(session.fromPartition("persist:stringer"), () => win);
    create();
    try { menus(); } catch { /* Without a tray the window closes the application. */ }
    updates();
  });
}
