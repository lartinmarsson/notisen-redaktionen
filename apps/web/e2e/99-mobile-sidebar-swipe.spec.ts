import { expect, test, type Locator, type Page } from "@playwright/test";
import { apiBot } from "./collab-helpers";
import { lastBotMessage, PHONE, send, signIn } from "./helpers";

test.use(PHONE);

async function setup(page: Page) {
  await signIn(page, "Martin");
  const editor = await apiBot(page.request, "Redaktör");
  const reporter = await apiBot(page.request, "Reporter");
  await page.goto("/bot/" + editor.id);
  await expect(page.getByTestId("chat-title")).toHaveText(editor.name);
  const drawer = page.getByRole("dialog", { name: "Sidopanel" });
  const other = drawer.locator('a[data-bot-link][href="/bot/' + reporter.id + '"]');
  return { editor, reporter, drawer, other };
}

// CDP lets Chromium decide when to scroll, cancel the pointer or synthesize a click.
// Start on the name side of the row. The avatar has its own section drag gesture.
async function swipe(
  page: Page, target: Locator, dx: number, dy: number,
  held?: () => Promise<void>, finish: "touchEnd" | "touchCancel" = "touchEnd",
) {
  await target.tap({ trial: true });
  const box = (await target.boundingBox())!;
  const from = { x: box.x + box.width * 0.75, y: box.y + box.height / 2 };
  const session = await page.context().newCDPSession(page);
  try {
    await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
    for (let i = 1; i <= 8; i++) {
      const x = from.x + dx * i / 8;
      const y = from.y + dy * i / 8;
      await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y }] });
    }
    await held?.();
    await session.send("Input.dispatchTouchEvent", { type: finish, touchPoints: [] });
  } finally {
    await session.detach();
  }
}

test("swiping left from a different bot reveals the same chat at the same line with the draft intact", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "CDP touch events require Chromium");
  const { editor, drawer, other } = await setup(page);
  await send(page, Array.from({ length: 75 }, (_, i) => "Anteckning " + (i + 1)).join("\n"));
  await expect(lastBotMessage(page)).toHaveAttribute("data-status", "complete");
  const input = page.getByTestId("composer-input");
  const draft = "Utkast till morgonmötet";
  await input.fill(draft);
  const chat = page.getByTestId("transcript");
  await chat.evaluate((el) => { el.scrollTop = 245; });
  await expect(page.getByTestId("jump-to-bottom")).toBeVisible();
  const position = () => chat.evaluate((el) => {
    const { x, y } = el.getBoundingClientRect();
    return { x, y, top: el.scrollTop };
  });
  const before = await position();
  expect(before.top).toBeGreaterThan(0);
  await page.getByTestId("open-sidebar").tap();
  await swipe(page, other, -144, 5, async () => {
    await expect.poll(() => drawer.evaluate((el) => el.getBoundingClientRect().x)).toBeLessThan(-60);
    await expect(drawer).toBeInViewport();
    expect(await position()).toEqual(before);
    if (process.env.SHOTS_DIR) await page.screenshot({ path: process.env.SHOTS_DIR + "/mobil-sidopanel-svep.png" });
  });
  await expect(drawer).toBeHidden();
  await expect(page).toHaveURL(new RegExp("/bot/" + editor.id + "$"));
  await expect(page.getByTestId("chat-title")).toHaveText(editor.name);
  await expect(input).toHaveValue(draft);
  expect(await position()).toEqual(before);

  await page.getByTestId("open-sidebar").tap();
  await drawer.getByRole("button", { name: "Stäng sidopanel" }).tap();
  await expect(drawer).toBeHidden();
  await expect(input).toHaveValue(draft);
  expect(await position()).toEqual(before);
});

test("short swipes snap back, vertical swipes scroll the list and an ordinary tap switches chats", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "CDP touch events require Chromium");
  await page.setViewportSize({ width: 390, height: 480 });
  const { editor, reporter, drawer, other } = await setup(page);
  await page.getByTestId("open-sidebar").tap();
  await swipe(page, other, -30, 2);
  await expect.poll(() => drawer.evaluate((el) => el.getBoundingClientRect().x)).toBe(0);
  await expect(page.getByTestId("chat-title")).toHaveText(editor.name);

  const list = drawer.getByRole("navigation", { name: "Bots", exact: true });
  await list.evaluate((el) => { el.scrollTop = 0; });
  // A tap while the native fling is moving only stops the scroll.
  const [offset] = await Promise.all([
    list.evaluate((el) => new Promise<number>((resolve) => {
      function stop() {
        if (el.scrollTop === 0) return;
        el.removeEventListener("scrollend", stop);
        resolve(el.scrollTop);
      }
      el.addEventListener("scrollend", stop);
    })),
    swipe(page, list, -12, -110),
  ]);
  expect(offset).toBeGreaterThan(20);
  await expect(drawer).toBeVisible();
  await expect(page.getByTestId("chat-title")).toHaveText(editor.name);
  await other.tap();
  await expect(drawer).toBeHidden();
  await expect(page.getByTestId("chat-title")).toHaveText(reporter.name);
});

test("a cancelled touch restores the drawer and the next swipe works with reduced motion", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "CDP touch events require Chromium");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signIn(page, "Martin");
  const original = page.url();
  await page.getByTestId("open-sidebar").tap();
  const drawer = page.getByRole("dialog", { name: "Sidopanel" });
  const search = drawer.getByTestId("quick-switch");
  const left = () => drawer.evaluate((el) => el.getBoundingClientRect().x);
  await swipe(page, search, -135, 0, async () => {
    await expect.poll(left).toBeLessThan(-60);
  }, "touchCancel");
  await expect.poll(left).toBe(0);
  await expect(drawer).toBeVisible();
  await swipe(page, search, -135, 0);
  await expect(drawer).toBeHidden();
  await expect(page.getByRole("dialog", { name: "Byt samtal" })).toBeHidden();
  await expect(page).toHaveURL(original);
});
