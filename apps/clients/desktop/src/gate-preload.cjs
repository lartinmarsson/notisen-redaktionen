"use strict";

// Nothing is installed in Stringer's remote pages or in subframes.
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
}
