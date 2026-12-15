"use strict";

// Only the local gate ever gets a JS bridge. The isolated preload in Stringer
// itself can drop unused Blink resources, never disk data or session storage.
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
  const { ipcRenderer, webFrame } = require("electron");
  ipcRenderer.on("memory:hidden", () => {
    if (!document.hidden || document.documentElement.hasAttribute("data-stringer-update-blocked")) return;
    const { images } = webFrame.getResourceUsage();
    if (images.size - images.liveSize >= 2 * 1024 * 1024) webFrame.clearCache();
  });
}
