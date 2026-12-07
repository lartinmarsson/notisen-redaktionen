import { expect, test } from "@playwright/test";
import { enableBrowser, logOutOfSite, openInBrowser, settled } from "./browser-helpers";
import { apiBot } from "./collab-helpers";
import { FakeSite, SITE } from "./fake-site";
import { PHONE, send, signIn } from "./helpers";
import { openBotOnPhone } from "./proactive-helpers";

/** On a phone: the login card in Väntar på dig, the live view scaled to the screen, tap and type. */
const site = new FakeSite();
test.beforeAll(async () => site.start());
test.afterAll(async () => site.stop());
// Klar marks the site (G-08, kept in the database since M8 C): log out so later specs start unmarked.
test.afterEach(async ({ page }) => logOutOfSite(page.request, SITE));

test.use(PHONE);

test("phone: answer a login request, the live view fits the screen, a tap is a click and the text field sends text", async ({ page }) => {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Mobilsurf");
  await enableBrowser(page.request, bot.id);
  await openBotOnPhone(page, bot.name);
  await openInBrowser(page, `${SITE}/logga-in`);
  await send(page, "logga in åt mig: Behöver logga in på telefonen");
  await expect(page.getByTestId("login-request-card").last()).toHaveAttribute("data-status", "pending");

  await page.goto("/vantar");
  const card = page.getByTestId("pending-list").getByTestId("login-request-card").filter({ hasText: "Behöver logga in på telefonen" });
  await expect(card).toBeVisible();
  // Thumb-sized actions.
  const open = card.getByTestId("login-open-browser");
  expect((await open.boundingBox())!.height).toBeGreaterThanOrEqual(44);

  const sent: { type: string; [k: string]: unknown }[] = [];
  page.on("websocket", (ws) => ws.on("framesent", (f) => typeof f.payload === "string" && sent.push(JSON.parse(f.payload))));
  await open.click();
  await expect(page.getByTestId("live-takeover")).toHaveText("Lämna tillbaka");
  await expect(page.getByTestId("live-screen")).not.toHaveAttribute("data-frames", "0");

  // Scaled to the screen: no sideways scrolling.
  const canvas = page.getByTestId("live-canvas");
  const box = (await canvas.boundingBox())!;
  expect(box.width).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  // A tap is a click.
  await canvas.tap({ position: { x: box.width / 2, y: box.height / 3 } });
  await expect.poll(() => sent.some((m) => m.type === "mouse" && m.action === "click")).toBe(true);

  // The text field sends text, and is empty again.
  const input = page.getByTestId("live-type-input");
  await expect(input).toBeVisible();
  await input.fill("anna");
  await page.getByTestId("live-type-send").tap();
  await expect.poll(() => sent).toContainEqual({ type: "text", text: "anna" });
  await expect(input).toHaveValue("");

  await page.getByTestId("login-request-card").getByTestId("login-done").tap();
  await expect(page.getByTestId("login-request-card")).toHaveAttribute("data-status", "done");
  await page.goto(`/bot/${bot.id}`);
  await settled(page);
});
