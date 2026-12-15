import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createBot, signIn, unique } from "./helpers";

const shots = process.env.SHOTS_DIR;
const button = (page: Page) => page.getByTestId("update-apply");
const attr = "data-stringer-update-blocked";
const candidate = { buildId: "mock-next-build" };
const release = {
  version: "0.2.0+2", desktopVersion: "0.2.0", date: "2026-12-15",
  title: "Snabbare nyhetsbevakning",
  changes: ["Sök i flera källor samtidigt.", "Spara sökningar från nyhetsflödet."],
};
const previous = {
  version: "0.1.9", desktopVersion: "0.1.9", date: "2026-12-10",
  title: "Tydligare uppdrag",
  changes: ["Se vem som ansvarar för varje uppdrag."],
};
const seenKey = "stringer:seen-release";
const historyDialog = (page: Page) => page.getByRole("dialog", { name: "Nytt i Stringer" });

async function chat(page: Page) {
  await signIn(page, "Fredrik");
  await createBot(page, unique("Nyhetsdesk"));
  await expect(page.getByTestId("composer-input")).toBeVisible();
}

test("the public version endpoint matches this Next build, with caching disabled", async ({ request }) => {
  const version = await request.get("/version");
  expect(version.status()).toBe(200);
  expect(version.headers()["cache-control"]).toContain("no-store");
  const id = await readFile(join(import.meta.dirname, "../.next-e2e/BUILD_ID"), "utf8");
  const body = await version.json();
  const versionNumber = expect.stringMatching(/^\d+\.\d+\.\d+(?:\+\d+)?$/);
  expect(body).toMatchObject({
    buildId: id.trim(),
    release: {
      version: versionNumber, desktopVersion: versionNumber, date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      title: expect.stringMatching(/\S/), changes: expect.arrayContaining([expect.stringMatching(/\S/)]),
    },
  });
  const history = await request.get("/version/history");
  expect(history.status()).toBe(200);
  expect(history.headers()["cache-control"]).toContain("no-store");
  expect((await history.json()).releases[0]).toEqual(body.release);
});

test("the release card stays clear of chat controls and fetches changes only on demand", async ({ page }) => {
  let requests = 0;
  await page.route("**/version", (route) => route.fulfill({ json: { ...candidate, release } }));
  await page.route("**/version/history", (route) => {
    requests++;
    return route.fulfill({ json: { releases: [release, previous] } });
  });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await chat(page);
  const input = page.getByTestId("composer-input");
  const send = page.getByTestId("send-button");
  const notice = page.getByTestId("update-notice");
  await input.fill("Rubrikförslag");
  await expect(notice).toContainText(release.version);
  await expect(notice).toContainText(release.title);
  await expect(button(page)).toBeEnabled();
  await expect(page.getByTestId("release-installed")).toBeHidden();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  for (const [width, height] of [[1440, 900], [1280, 720], [320, 580], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await expect(notice).toBeInViewport({ ratio: 1 });
    const card = (await notice.boundingBox())!;
    expect(width - card.x - card.width).toBeLessThanOrEqual(40);
    expect(card.y + card.height).toBeGreaterThan(height * 0.6);
    if (width >= 1280) expect(card.x).toBeGreaterThan(width / 2);
    for (const target of [input, send]) {
      const box = (await target.boundingBox())!;
      expect(card.y + card.height <= box.y || card.x >= box.x + box.width ||
        card.y >= box.y + box.height || card.x + card.width <= box.x).toBe(true);
      // Check hit testing without sending the draft.
      await target.click({ trial: true });
    }
    if (shots && (width === 1440 || width === 390)) {
      await page.screenshot({ path: `${shots}/versionsnotis-${width}.png` });
    }
  }
  expect(requests).toBe(0);
  await notice.getByRole("button", { name: "Visa ändringar" }).click();
  const dialog = historyDialog(page);
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(release.title);
  await expect(dialog).toContainText(previous.title);
  await expect(dialog.getByRole("link", { name: "Datorappen · " + release.desktopVersion, exact: true })).toHaveAttribute("href", "/desktop");
  for (const change of [...release.changes, ...previous.changes]) await expect(dialog).toContainText(change);
  expect(requests).toBe(1);
  const text = await dialog.innerText();
  expect(text).toContain(release.version);
  expect(text).toContain(previous.version);
  expect(text.indexOf(release.version)).toBeLessThan(text.indexOf(previous.version));
  if (shots) await page.screenshot({ path: `${shots}/versionshistorik-mobil.png` });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(button(page)).toBeEnabled();
  await expect(input).toHaveValue("Rubrikförslag");
});

test("the account menu can retry loading history even with no pending update", async ({ page }) => {
  let requests = 0;
  await page.route("**/version/history", (route) => {
    requests++;
    if (requests === 1) return route.fulfill({ status: 503 });
    return route.fulfill({ json: { releases: [release, previous] } });
  });
  await signIn(page, "Martin");
  await expect(page.getByTestId("update-notice")).toBeHidden();
  await page.getByTestId("account-menu").click();
  await expect(page.getByTestId("menu-releases")).toBeVisible();
  expect(requests).toBe(0);
  await page.getByTestId("menu-releases").click();
  const dialog = historyDialog(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await dialog.getByRole("button", { name: "Försök igen" }).click();
  await expect(dialog).toContainText(previous.title);
  expect(requests).toBe(2);
  if (shots) await page.screenshot({ path: `${shots}/versionshistorik.png` });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("account-menu")).toBeVisible();
});

test("only returning users see an installed release, once per version", async ({ page }) => {
  const current = (await (await page.request.get("/version")).json()).release;
  const seen = () => page.evaluate((key) => localStorage.getItem(key), seenKey);
  const installed = page.getByTestId("release-installed");
  await signIn(page, "Fredrik");
  await expect.poll(seen).toBe(current.version);
  await expect(installed).toBeHidden();
  await page.evaluate((key) => localStorage.setItem(key, "0.0.1"), seenKey);
  await page.reload();
  await expect(installed).toBeVisible();
  await expect(installed).toContainText(current.version);
  await expect(installed).toContainText(current.title);
  await expect(button(page)).toBeHidden();
  await expect(page.getByTestId("update-notice")).toBeHidden();
  if (shots) await page.screenshot({ path: `${shots}/version-installerad.png` });
  await installed.getByRole("button", { name: "Stäng nyheten" }).click();
  await expect(installed).toBeHidden();
  await expect.poll(seen).toBe(current.version);
  await page.reload();
  await expect(page.getByTestId("chat-title")).toBeVisible();
  await expect(installed).toBeHidden();
  await expect.poll(seen).toBe(current.version);
});

test("blocked release storage does not interrupt first sign-in or announce an unconfirmed update", async ({ page }) => {
  await page.addInitScript((key) => {
    const { getItem, setItem } = Storage.prototype;
    Storage.prototype.getItem = function (name) {
      if (name === key) throw new DOMException("Storage unavailable", "SecurityError");
      return getItem.call(this, name);
    };
    Storage.prototype.setItem = function (name, value) {
      if (name === key) throw new DOMException("Storage unavailable", "SecurityError");
      setItem.call(this, name, value);
    };
  }, seenKey);
  const version = page.waitForResponse("**/version");
  await signIn(page, "Fredrik");
  await version;
  await expect(page.getByTestId("composer-input")).toBeVisible();
  await expect(page.getByTestId("release-installed")).toBeHidden();
  await expect(page.getByTestId("update-notice")).toBeHidden();
});

test("a saved draft survives manual refresh and prevents closing the desktop app", async ({ page }) => {
  const current = await (await page.request.get("/version")).json();
  let next = candidate;
  await page.route("**/version", (route) => route.fulfill({ json: next }));
  await chat(page);
  const input = page.getByTestId("composer-input");
  await input.fill("Det här är ett utkast.");
  await expect(page.locator("html")).toHaveAttribute(attr, "true");
  await expect(button(page)).toBeEnabled();
  if (shots) await page.screenshot({ path: `${shots}/ny-version.png` });

  // Simulate the new document being current after the click.
  await page.route("**/version", async (route) => {
    await route.fulfill({ json: candidate });
    next = current;
  }, { times: 1 });
  await Promise.all([page.waitForEvent("load"), button(page).click()]);
  await expect(input).toHaveValue("Det här är ett utkast.");
  await expect(button(page)).toHaveCount(0);
  await input.fill("");
  await expect(page.locator("html")).not.toHaveAttribute(attr, "true");
});

test("update waits for dictation, uploads and attachments, then can be postponed", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", { value: {
      getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
    } });
    class Recorder {
      static isTypeSupported() { return true; }
      state = "inactive";
      start() { this.state = "recording"; }
      stop() { this.state = "inactive"; }
    }
    Object.defineProperty(window, "MediaRecorder", { value: Recorder });
  });
  await page.route("**/api/voice", (route) => route.fulfill({ json: { host: "test.invalid" } }));
  await page.route("**/version", (route) => route.fulfill({ json: candidate }));
  await chat(page);
  await page.getByRole("button", { name: "Diktera", exact: true }).click();
  await page.getByRole("button", { name: "Spela in", exact: true }).click();
  await expect(button(page)).toBeDisabled();
  await expect(page.getByTestId("update-notice")).toContainText("dikteringen");
  await expect(page.locator("html")).toHaveAttribute(attr, "true");
  await page.getByRole("button", { name: "Avbryt diktering" }).click();
  await expect(button(page)).toBeEnabled();

  let release!: () => void;
  const gate = new Promise<void>((done) => { release = done; });
  await page.route("**/api/workspace/file?**", async (route) => {
    await gate;
    await route.fulfill({ json: { file: { path: "test.txt", size: 4, name: "test.txt" } } });
  });
  await page.getByTestId("composer-file-input").setInputFiles({ name: "test.txt", mimeType: "text/plain", buffer: Buffer.from("test") });
  try {
    await expect(button(page)).toBeDisabled();
    await expect(page.getByTestId("update-notice")).toContainText("laddas upp");
  } finally { release(); }
  await expect(page.getByTestId("composer-file")).toHaveAttribute("data-state", "done");
  await expect(button(page)).toBeDisabled();
  await page.getByRole("button", { name: "Ta bort test.txt" }).click();
  await expect(button(page)).toBeEnabled();
  await page.getByRole("button", { name: "Påminn mig om 30 minuter" }).click();
  await expect(button(page)).toHaveCount(0);
  await expect(page.getByTestId("composer-input")).toBeVisible();
});

test("a draft with unavailable storage, failed verification or rollback cannot trigger reload", async ({ page }) => {
  await page.addInitScript(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith("redaktionen:draft:")) throw new Error("storage unavailable");
      set.call(this, key, value);
    };
  });
  const current = await (await page.request.get("/version")).json();
  await page.route("**/version", (route) => route.fulfill({ json: candidate }));
  await chat(page);
  const input = page.getByTestId("composer-input");
  await input.fill("Osparat utkast");
  await expect(button(page)).toBeDisabled();
  await expect(input).toHaveValue("Osparat utkast");
  await input.fill("");
  await expect(button(page)).toBeEnabled();
  await page.evaluate(() => { document.documentElement.dataset.initialDocument = "yes"; });
  await page.route("**/version", (route) => route.fulfill({ status: 503 }), { times: 1 });
  await button(page).click();
  await expect(page.getByTestId("update-notice")).toContainText("Försök igen");
  await page.route("**/version", (route) => route.fulfill({ json: current }));
  await button(page).click();
  await expect(button(page)).toHaveCount(0);
  await expect(page.locator("html")).toHaveAttribute("data-initial-document", "yes");
});
