"use strict";

// Only constructed in a signed, packaged app. The updater owns the feed, OS
// compatibility, signature and checksum checks. No renderer-supplied URLs.
function createUpdates({ updater, publish, canInstall, install }) {
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.autoRunAppAfterInstall = true;
  updater.allowDowngrade = false;
  updater.allowPrerelease = false;
  updater.disableWebInstaller = true;

  let state = Object.freeze({ phase: "idle" });
  let lookup;
  let applying = false;
  function set(next) {
    state = Object.freeze(next);
    publish(state);
  }
  function offer(version) {
    set(version ? { phase: "available", version } : { phase: "idle" });
  }

  // Background checks and a click may overlap. The signed channel only ships
  // stable versions. Never forward provider metadata, installer paths or errors.
  function latest() {
    return lookup ??= updater.checkForUpdates().then(result => {
      const version = result?.updateInfo?.version;
      if (result?.isUpdateAvailable === true && typeof version === "string" &&
          /^\d{1,16}\.\d{1,16}\.\d{1,16}$/.test(version)) return version;
      return undefined;
    }).finally(() => { lookup = undefined; });
  }

  async function check() {
    if (applying || state.phase === "installing") return;
    try {
      const version = await latest();
      if (!applying && version !== state.version) offer(version);
    } catch { /* Offline. Preserve the last offer for an explicit retry. */ }
  }

  updater.on("error", () => {
    // Checks and downloads also reject their promises. Installation can
    // instead signal a failure after quitAndInstall has returned.
    if (state.phase === "installing") set({ phase: "error", version: state.version });
  });

  async function download(version) {
    let verified = false;
    const downloaded = info => { verified = info?.version === version; };
    const progress = info => {
      if (!Number.isFinite(info?.percent)) return;
      const percent = Math.max(0, Math.min(100, Math.floor(info.percent)));
      if (percent !== state.percent) set({ phase: "downloading", version, percent });
    };
    updater.once("update-downloaded", downloaded);
    updater.on("download-progress", progress);
    try {
      await updater.downloadUpdate();
      if (!verified) throw new Error("Missing matching update");
    } finally {
      updater.off("update-downloaded", downloaded);
      updater.off("download-progress", progress);
    }
  }

  async function apply(version) {
    if (applying || version !== state.version || !["available", "ready", "error"].includes(state.phase)) return;
    applying = true;
    const cached = state.phase === "ready";
    try {
      set({ phase: "downloading", version });
      const target = await latest();
      // A rollback or superseding release invalidates the original click.
      if (target !== version) return offer(target);
      if (!cached) await download(version);
      // Editing or hiding the window while the download ran cancels the
      // restart. Clearing that condition later must never install silently.
      if (!(await canInstall())) return set({ phase: "ready", version });
      set({ phase: "installing", version });
      install();
    } catch {
      set({ phase: "error", version });
    } finally {
      applying = false;
    }
  }

  return { snapshot: () => state, check, apply };
}

module.exports = { createUpdates };
