import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { createBot, lastBotMessage, send, signIn, unique } from "./helpers";

async function checkWorkspace(page: Page) {
  const dimensions = await page.evaluate(() => {
    window.scrollTo(0, document.documentElement.scrollHeight);
    return {
      extraHeight: document.documentElement.scrollHeight - window.innerHeight,
      offset: window.scrollY,
    };
  });
  expect(dimensions).toEqual({ extraHeight: 0, offset: 0 });
  for (const id of ["new-bot", "account-menu", "chat-header", "composer-input"]) {
    await expect(page.getByTestId(id)).toBeInViewport({ ratio: 1 });
  }
}

test("long bot lists and conversations scroll independently inside the window", async ({ page }) => {
  await page.setViewportSize({ width: 1212, height: 802 });
  // The hidden status of a colleague below the fold used to extend the entire document.
  const ownerId = randomUUID();
  const bots = Array.from({ length: 18 }, (_, i) => ({
    id: randomUUID(), ownerId, ownerName: "Redaktionen", name: `Kollega ${i}`,
    label: null, area: null, avatar: { kind: "initial", initial: "K", color: "#3158D9" },
    status: "idle", archived: false,
  }));
  await page.route("**/api/bots/colleagues", (route) => route.fulfill({ json: { bots } }));
  await signIn(page, "Fredrik");
  await createBot(page, unique("Nyhetsdesk"));
  const nav = page.getByRole("navigation", { name: "Bots" });
  const last = nav.getByTestId("colleague-bot-row").last();
  await expect(last).toBeAttached();
  await expect(last).not.toBeInViewport();
  await checkWorkspace(page);

  await send(page, Array.from({ length: 75 }, (_, i) => `Nyhetsrad ${i + 1}`).join("\n"));
  await expect(lastBotMessage(page)).toHaveAttribute("data-status", "complete");
  const chat = page.getByTestId("transcript");
  const scrollTop = () => chat.evaluate((el) => el.scrollTop);
  await expect.poll(scrollTop).toBeGreaterThan(0);
  await chat.hover();
  await page.mouse.wheel(0, -10000);
  await expect.poll(scrollTop).toBe(0);
  await nav.hover();
  await page.mouse.wheel(0, 10000);
  await expect(last).toBeInViewport();
  expect(await scrollTop()).toBe(0);
  await checkWorkspace(page);

  await page.setViewportSize({ width: 1024, height: 580 });
  await chat.hover();
  await page.mouse.wheel(0, 10000);
  await expect.poll(scrollTop).toBeGreaterThan(0);
  await checkWorkspace(page);
});
