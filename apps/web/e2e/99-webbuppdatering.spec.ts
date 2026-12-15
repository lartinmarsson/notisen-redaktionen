import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createBot, signIn, unique } from "./helpers";

const shots = process.env.SHOTS_DIR;
const button = (page: Page) => page.getByTestId("update-apply");
const attr = "data-stringer-update-blocked";
const candidate = { buildId: "mock-next-build" };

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
  expect(await version.json()).toEqual({ buildId: id.trim() });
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
