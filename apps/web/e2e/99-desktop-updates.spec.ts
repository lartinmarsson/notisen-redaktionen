import { expect, test, type Page } from "@playwright/test";
import type { DesktopStatus } from "../src/lib/desktop-updates";
import { createBot, signIn, unique } from "./helpers";

test.use({
  userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Stringer/0.1.1 Electron/45.7.0 Safari/537.36",
  viewport: { width: 1440, height: 900 }, colorScheme: "dark", reducedMotion: "reduce",
});

const shots = process.env.SHOTS_DIR;
const release = {
  version: "0.1.2", desktopVersion: "0.1.2", date: "2026-12-15",
  title: "Följ arbetet när du vill",
  changes: [
    "Dra en bot till en sektion eller tillbaka till Mina bots.",
    "Öppna Visa info medan boten arbetar. Panelen ligger kvar när svaret är klart.",
    "Läs nyheterna och välj när du vill starta om Stringer.",
  ],
};
const next = { buildId: "desktop-next-web-build", release };
const preview: DesktopStatus = { installed: "0.1.1", signed: false, phase: "idle" };
const update = (page: Page) => page.getByTestId("update-apply");
const notice = (page: Page) => page.getByTestId("update-notice");
const history = (page: Page) => page.getByRole("dialog", { name: "Nytt i Stringer" });

test.beforeEach(async ({ page }) => {
  await page.route("**/version/history", route => route.fulfill({ json: { releases: [release] } }));
  await page.route("**/desktop/version", route => route.fulfill({
    json: { version: release.desktopVersion, preview: true, files: [] },
  }));
});

async function openChat(page: Page) {
  await signIn(page, "Fredrik");
  await createBot(page, unique("Nyhetsdesk"));
  const input = page.getByTestId("composer-input");
  await expect(input).toBeVisible();
  return input;
}

// Keep requests in the test process so an unintended navigation can't erase them.
async function bridge(page: Page, initial: DesktopStatus) {
  const requests: string[] = [];
  await page.exposeFunction("recordUpdate", (target: string) => {
    requests.push(target);
    return true;
  });
  await page.addInitScript(status => {
    const record = (target: string): Promise<boolean> => Reflect.get(window, "recordUpdate")(target);
    window.stringerUpdates = {
      watch(fn) {
        const change = (event: Event) => fn((event as CustomEvent<DesktopStatus>).detail);
        window.addEventListener("test-update", change);
        fn(status);
        return () => window.removeEventListener("test-update", change);
      },
      check: () => { void record("check"); },
      apply: target => record(target),
    };
  }, initial);
  return requests;
}

test("legacy Electron shows news, restores a postponed update from the menu and reloads with the draft intact", async ({ page }) => {
  const current = await (await page.request.get("/version")).json();
  let applied = false;
  await page.route(url => url.pathname === "/version", route => route.fulfill({ json: applied ? current : next }));
  const input = await openChat(page);
  const chat = page.url();
  await input.fill("Gå igenom morgonens nyhetstips.");
  await expect(notice(page)).toContainText(release.title);
  await expect(update(page)).toHaveText("Uppdatera och starta om");
  await expect(update(page)).toBeEnabled();
  if (shots) await page.screenshot({ path: shots + "/desktop-nyheter.png" });

  await notice(page).getByRole("button", { name: "Visa nyheter" }).click();
  await expect(history(page)).toContainText(release.changes[0]!);
  await expect(history(page)).toContainText("Installerad datorapp · 0.1.1");
  await expect(history(page).getByRole("link", { name: /Hämta datorappen/ })).toHaveAttribute("href", "/desktop");
  await expect(notice(page)).toBeHidden();
  await expect(history(page).getByTestId("update-apply")).toBeEnabled();
  if (shots) await page.screenshot({ path: shots + "/desktop-historik.png" });
  await page.keyboard.press("Escape");
  await notice(page).getByRole("button", { name: "Påminn mig om 30 minuter" }).click();
  await expect(notice(page)).toBeHidden();
  await page.getByTestId("account-menu").click();
  await page.getByTestId("menu-releases").click();
  const apply = history(page).getByTestId("update-apply");
  await expect(apply).toBeEnabled();

  // The final verification still sees the new build. The next document is up to date.
  await page.route(url => url.pathname === "/version", route => {
    applied = true;
    return route.fulfill({ json: next });
  }, { times: 1 });
  await Promise.all([page.waitForEvent("load"), apply.click()]);
  await expect(page).toHaveURL(chat);
  await expect(input).toHaveValue("Gå igenom morgonens nyhetstips.");
  await expect(update(page)).toHaveCount(0);
});

test("a preview with a restart bridge requests only the revalidated web build", async ({ page }) => {
  // An available-version event without a signed channel must not enable an installer.
  const requests = await bridge(page, { ...preview, phase: "available", version: release.desktopVersion });
  await page.route(url => url.pathname === "/version", route => route.fulfill({ json: next }));
  await openChat(page);
  await expect(update(page)).toBeEnabled();
  expect(requests).toEqual([]);
  await update(page).click();
  await expect.poll(() => requests).toEqual(["web:" + next.buildId]);
});

test("a signed desktop update waits for drafts, shows progress and never asks to install twice", async ({ page }) => {
  const available: DesktopStatus = { ...preview, signed: true, phase: "available", version: release.desktopVersion };
  const requests = await bridge(page, available);
  const input = await openChat(page);
  await expect(notice(page)).toContainText(release.desktopVersion);
  await input.fill("Sparat i den här sessionen");
  await expect(update(page)).toBeDisabled();
  await notice(page).getByRole("button", { name: "Visa nyheter" }).click();
  await expect(history(page).getByTestId("update-apply")).toBeDisabled();
  await expect.poll(() => requests).toEqual(["check"]);
  await page.keyboard.press("Escape");
  await input.fill("");
  await expect(update(page)).toBeEnabled();
  await update(page).click();
  await expect.poll(() => requests).toEqual(["check", "desktop:" + release.desktopVersion]);
  await page.evaluate(status => window.dispatchEvent(new CustomEvent("test-update", {
    detail: { ...status, phase: "downloading", percent: 63 },
  })), available);
  await expect(notice(page)).toContainText(/63\s*%/);
  await expect(notice(page).getByRole("progressbar")).toHaveAttribute("value", "63");
  await expect(update(page)).toBeDisabled();
  if (shots) await page.screenshot({ path: shots + "/desktop-hamtar.png" });
  expect(requests).toEqual(["check", "desktop:" + release.desktopVersion]);
});
