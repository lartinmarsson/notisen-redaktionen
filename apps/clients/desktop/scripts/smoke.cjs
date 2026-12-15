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
    const page = await app.firstWindow();
    page.setDefaultTimeout(12000);
    page.on("pageerror", (e) => console.error("Page error", e.message));
    const action = page.getByRole("button", { name: "Koppla den här datorn" });
    await action.waitFor();
    assert.equal(await page.evaluate(() => typeof window.require), "undefined");
    assert.equal(await page.evaluate(() => typeof window.stringer.begin), "function");
    await capture("start");
    await action.evaluate(button => button.click());
    await page.getByText("ABCD-EFGH").waitFor();
    assert.ok(!(await page.content()).includes("a".repeat(64)));
    await capture("code");
    await page.getByRole("button", { name: "Avbryt" }).evaluate(button => button.click());
    await action.evaluate(button => button.click());
    await page.getByText("ABCD-EFGH").waitFor();
    await page.getByText("Testkonto").waitFor();
    const events = await app.evaluate(({ app }) => app.testEvents);
    assert.equal(events.filter(x => x === "browser").length, 2);
    assert.equal(events.filter(x => x === "/api/auth/me").length, 2);
    assert.ok(events.includes("/api/auth/device/cancel"));
    assert.deepEqual(await page.evaluate(() => [typeof window.stringer, typeof window.require, typeof window.process]),
      ["undefined", "undefined", "undefined"]);
    await page.getByText("Logga ut").evaluate(link => link.click());
    await action.waitFor();
    console.log("OK · Electron login, cancel, HTTP cookies, app isolation, sign out");
  } catch (e) {
    console.error(await app.evaluate(({ app }) => app.testEvents).catch(() => []));
    console.error(await app.firstWindow().then((page) => page.locator("body").innerText({ timeout: 1000 })).catch(() => ""));
    throw e;
  } finally { await app.close(); }
}

smoke().catch((e) => { console.error(e); process.exitCode = 1; });
