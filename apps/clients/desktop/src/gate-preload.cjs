"use strict";

// Only the local gate gets the pairing bridge. The signed-in page has a
// separate, fixed-purpose update interface, never raw IPC or installation URLs.
if (process.isMainFrame && location.href === "stringer-shell://ui/") {
  const { contextBridge, ipcRenderer } = require("electron");
  contextBridge.exposeInMainWorld("stringer", {
    begin: () => ipcRenderer.send("pair:begin"),
    open: () => ipcRenderer.send("pair:open"),
    cancel: () => ipcRenderer.send("pair:cancel"),
    retry: () => ipcRenderer.send("pair:retry"),
    watch: (fn) => {
      ipcRenderer.on("pair:status", (_event, data) => fn(data));
      ipcRenderer.send("pair:ready");
    },
  });
} else if (process.isMainFrame && location.origin === "https://stringer.notisenmedia.se") {
  const { contextBridge, ipcRenderer, webFrame } = require("electron");
  // Bind an update to a real button activation (keyboard or pointer), even
  // when the web app spends a few seconds rechecking the deployment.
  let click;
  window.addEventListener("click", event => {
    if (!event.isTrusted) return;
    const button = event.target?.closest?.("button[data-stringer-update]:enabled");
    click = button ? { target: button.dataset.stringerUpdate, time: performance.now() } : undefined;
  }, true);
  contextBridge.exposeInMainWorld("stringerUpdates", {
    watch(fn) {
      const receive = (_event, status) => fn(status);
      ipcRenderer.on("update:status", receive);
      ipcRenderer.send("update:observe");
      return () => { ipcRenderer.removeListener("update:status", receive); };
    },
    check() { ipcRenderer.send("update:check"); },
    async apply(target) {
      const intent = click;
      click = undefined;
      if (!intent || intent.target !== target || performance.now() - intent.time > 8000 ||
          document.hidden || document.documentElement.hasAttribute("data-stringer-update-blocked")) return false;
      return ipcRenderer.invoke("update:apply", target);
    },
  });
  ipcRenderer.on("memory:hidden", () => {
    if (!document.hidden || document.documentElement.hasAttribute("data-stringer-update-blocked")) return;
    const { images } = webFrame.getResourceUsage();
    if (images.size - images.liveSize >= 2 * 1024 * 1024) webFrame.clearCache();
  });
}
