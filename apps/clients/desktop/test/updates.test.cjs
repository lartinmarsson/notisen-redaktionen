"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createUpdates } = require("../src/updates.cjs");

const version = "1.2.3";
const feed = (tag = version) => ({
  isUpdateAvailable: true,
  updateInfo: { version: tag, releaseNotes: "private metadata", files: [{ url: "not for IPC" }] },
});

function setup() {
  const updater = new EventEmitter();
  const states = [];
  const calls = [];
  const actions = {
    check: () => feed(),
    download: () => updater.emit("update-downloaded", { version, downloadedFile: "private path" }),
    guard: () => true,
    install: () => {},
  };
  updater.checkForUpdates = async () => { calls.push("check"); return actions.check(); };
  updater.downloadUpdate = async () => { calls.push("download"); return actions.download(); };
  const updates = createUpdates({
    updater,
    publish: state => states.push(state),
    canInstall: async () => { calls.push("guard"); return actions.guard(); },
    install: () => { calls.push("install"); actions.install(); },
  });
  return { ...updates, updater, states, calls, actions };
}

test("checks are quiet, coalesced and never download or install on their own", async () => {
  const { updater, snapshot, apply, check, states, calls, actions } = setup();
  assert.equal(updater.autoDownload, false);
  assert.equal(updater.autoInstallOnAppQuit, false);
  assert.equal(updater.autoRunAppAfterInstall, true);
  assert.equal(updater.allowDowngrade, false);
  assert.equal(updater.allowPrerelease, false);
  assert.equal(updater.disableWebInstaller, true);
  await apply(version);
  updater.emit("update-downloaded", { version });
  assert.deepEqual(snapshot(), { phase: "idle" });
  await Promise.all([check(), check()]);
  assert.deepEqual(states, [{ phase: "available", version }]);
  for (const bad of [null, {}, "2.0.0", "1.2.3-beta", undefined]) await apply(bad);
  assert.deepEqual(calls, ["check"]);
  actions.check = () => { throw new Error("offline"); };
  await check();
  assert.equal(states.length, 1);
});

test("an explicit click checks again, publishes only integer progress and installs exactly once", async () => {
  const { updater, check, apply, calls, actions, states } = setup();
  await check();
  actions.download = () => {
    for (const percent of [null, NaN, 12.1, 12.9, 100.1]) updater.emit("download-progress", { percent });
    updater.emit("update-downloaded", { version, downloadedFile: "private path" });
  };
  await Promise.all([check(), apply(version), apply(version), check()]);
  await apply(version);
  await check();
  assert.deepEqual(calls, ["check", "check", "download", "guard", "install"]);
  assert.deepEqual(states, [
    { phase: "available", version }, { phase: "downloading", version },
    { phase: "downloading", version, percent: 12 }, { phase: "downloading", version, percent: 100 },
    { phase: "installing", version },
  ]);
  assert.equal(updater.listenerCount("download-progress"), 0);
  assert.equal(updater.listenerCount("update-downloaded"), 0);
});

test("a rollback, replacement or malformed release invalidates the click", async () => {
  for (const next of [null, { ...feed(), isUpdateAvailable: false }, feed("1.2.4-rc"), feed("<bad>"), feed("1.2.4")]) {
    const { check, apply, calls, actions, snapshot } = setup();
    await check();
    actions.check = () => next;
    await apply(version);
    assert.deepEqual(calls, ["check", "check"]);
    assert.deepEqual(snapshot(), next?.updateInfo.version === "1.2.4"
      ? { phase: "available", version: "1.2.4" } : { phase: "idle" });
  }
});

test("work begun during download requires a fresh click after the guard clears", async () => {
  const { updater, check, apply, actions, snapshot, calls } = setup();
  const downloading = Promise.withResolvers();
  const finish = Promise.withResolvers();
  actions.download = async () => {
    downloading.resolve();
    await finish.promise;
    updater.emit("update-downloaded", { version });
  };
  await check();
  const pending = apply(version);
  await downloading.promise;
  actions.guard = () => false;
  await apply(version);
  finish.resolve();
  await pending;
  actions.guard = () => true;
  await check();
  assert.deepEqual(snapshot(), { phase: "ready", version });
  assert.deepEqual(calls, ["check", "check", "download", "guard", "check"]);
  await apply(version);
  assert.deepEqual(calls.slice(5), ["check", "guard", "install"]);
});

test("a previously verified package cannot be installed after its release was withdrawn", async () => {
  const { check, apply, actions, snapshot, calls } = setup();
  actions.guard = () => false;
  await check();
  await apply(version);
  actions.check = () => ({ ...feed(), isUpdateAvailable: false });
  actions.guard = () => true;
  await apply(version);
  assert.deepEqual(snapshot(), { phase: "idle" });
  assert.equal(calls.includes("install"), false);
});

test("requires both a matching download event and successful completion, and supports retry", async () => {
  const { updater, check, apply, actions, snapshot, calls } = setup();
  await check();
  const success = actions.download;
  for (const fail of [() => {}, () => updater.emit("update-downloaded", { version: "1.0.1" }), () => {
    success();
    updater.emit("error", new Error("verification failed"));
    throw new Error("verification failed");
  }]) {
    actions.download = fail;
    await apply(version);
    success(); // A stray completion after failure must not trigger installation.
    assert.deepEqual(snapshot(), { phase: "error", version });
    assert.equal(calls.includes("guard"), false);
    assert.equal(updater.listenerCount("update-downloaded"), 0);
  }
  actions.download = success;
  await apply(version);
  assert.deepEqual(calls.slice(-4), ["check", "download", "guard", "install"]);
});

test("foreground check and installer errors allow retry without sharing exception details", async () => {
  const { updater, check, apply, actions, snapshot } = setup();
  await check();
  const failed = { phase: "error", version };
  const fail = () => { throw new Error("private path"); };
  actions.check = fail;
  await apply(version);
  assert.deepEqual(snapshot(), failed);
  actions.check = () => feed();
  actions.install = fail;
  await apply(version);
  assert.deepEqual(snapshot(), failed);
  actions.install = () => {};
  await apply(version);
  assert.deepEqual(snapshot(), { phase: "installing", version });
  updater.emit("error", new Error("OS error"));
  assert.deepEqual(snapshot(), failed);
});
