const { _electron: electron } = require("playwright-core");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");

async function smoke() {
  const app = await electron.launch({
    executablePath: require("electron"),
    args: [path.resolve(__dirname, "../test/fixture.cjs")],
    timeout: 25000,
  });
  const dir = path.join(__dirname, "../test-output");
  fs.mkdirSync(dir, { recursive: true });
  const capture = async (name) => {
    const bytes = await app.evaluate(async ({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents;
      const picture = await contents.capturePage(undefined, { stayHidden: true, stayAwake: true });
      return picture.toPNG().toString("base64");
    });
    fs.writeFileSync(path.join(dir, name + ".png"), Buffer.from(bytes, "base64"));
  };
  try {
    let page = await app.firstWindow();
    let action;
    const errors = [];
    async function waitForGate() {
      page.setDefaultTimeout(12000);
      page.on("pageerror", (e) => errors.push(e.message));
      action = page.getByRole("button", { name: "Koppla den här datorn" });
      await action.waitFor();
    }
    const idle = () => app.evaluate(({ app }) => app.testIdle());
    const metrics = () => app.evaluate(({ app, BrowserWindow, session }) => {
      const all = app.getAppMetrics();
      return {
        windows: BrowserWindow.getAllWindows().length,
        processes: all.length,
        workingSetKiB: all.reduce((n, p) => n + p.memory.workingSetSize, 0),
        privateKiB: all.reduce((n, p) => n + (p.memory.privateBytes ?? 0), 0),
        listeners: session.fromPartition("persist:stringer").listenerCount("will-download"),
      };
    });
    await waitForGate();
    assert.equal(await page.evaluate(() => typeof window.require), "undefined");
    assert.equal(await page.evaluate(() => typeof window.stringer.begin), "function");
    await capture("start");
    for (let i = 0; i < 2; i++) {
      await new Promise(resolve => setTimeout(resolve, 750));
      const before = await metrics();
      await idle();
      await new Promise(resolve => setTimeout(resolve, 750));
      const sleeping = await metrics();
      assert.equal(sleeping.windows, 0);
      const start = Date.now();
      const wake = app.waitForEvent("window", { timeout: 10000 });
      await app.evaluate(({ app }) => app.testHotkey());
      page = await wake;
      await waitForGate();
      console.log("Signed-out idle", { before, sleeping, wakeMs: Date.now() - start });
      assert.equal((await metrics()).listeners, before.listeners);
    }
    await action.evaluate(button => button.click());
    await page.getByText("ABCD-EFGH").waitFor();
    await idle();
    assert.equal((await metrics()).windows, 1);
    assert.ok(!(await page.content()).includes("a".repeat(64)));
    await capture("code");
    await page.getByRole("button", { name: "Avbryt" }).evaluate(button => button.click());
    await action.evaluate(button => button.click());
    await page.getByText("ABCD-EFGH").waitFor();
    await page.getByText("Testkonto").waitFor();
    const events = await app.evaluate(({ app }) => app.testEvents);
    assert.equal(events.filter(x => x === "browser").length, 2);
    assert.equal(events.filter(x => x === "/api/auth/me").length, 4);
    assert.equal(events.filter(x => x === "/api/auth/device/start").length, 2);
    assert.ok(events.includes("/api/auth/device/cancel"));
    assert.deepEqual(await page.evaluate(() => [typeof window.stringer, typeof window.require, typeof window.process]),
      ["undefined", "undefined", "undefined"]);
    await page.evaluate(() => {
      sessionStorage.setItem("draft", "utkast");
      document.documentElement.setAttribute("data-stringer-update-blocked", "true");
      const area = document.createElement("textarea");
      area.value = "osparad text";
      document.body.append(area);
    });
    await idle();
    assert.equal(await page.locator("textarea").inputValue(), "osparad text");
    await page.evaluate(() => document.documentElement.removeAttribute("data-stringer-update-blocked"));
    await idle();
    assert.equal(await page.evaluate(() => sessionStorage.getItem("draft")), "utkast");
    assert.equal(await page.locator("textarea").inputValue(), "osparad text");
    assert.deepEqual(errors, []);
    await page.getByText("Logga ut").evaluate(link => link.click());
    await action.waitFor();
    console.log("OK · Idle, wake, pairing, cancel, HTTP cookies, app isolation, drafts, sign out");
  } catch (e) {
    console.error(await app.evaluate(({ app }) => app.testEvents).catch(() => []));
    console.error(await app.firstWindow({ timeout: 1500 }).then((page) => page.locator("body").innerText({ timeout: 1000 })).catch(() => ""));
    throw e;
  } finally { await app.close(); }
}

smoke().catch((e) => { console.error(e); process.exitCode = 1; });
