import { expect, test } from "@playwright/test";
import { apiBot, askCard, lastExchangeRow } from "./collab-helpers";
import { newSignedInPage, openBotSettings, PHONE, send } from "./helpers";

test.setTimeout(120_000);

/** Stopping the asker's task cancels the question: the colleague's card goes away live. */
test("Stopp at the asker stops the question and removes the colleague's card", async ({ browser }) => {
  const martin = await newSignedInPage(browser, "Martin");
  const fredrik = await newSignedInPage(browser, "Fredrik");
  try {
    const asker = await apiBot(martin.page.request, "Ekonomi");
    const target = await apiBot(fredrik.page.request, "Sälj");
    await fredrik.page.goto("/vantar");

    await martin.page.goto(`/bot/${asker.id}`);
    await send(martin.page, `fråga ${target.name}: Ska stoppas`);
    const row = lastExchangeRow(martin.page);
    await expect(row).toHaveAttribute("data-status", "awaiting_permission", { timeout: 20_000 });
    const card = askCard(fredrik.page, "Ska stoppas");
    await expect(card).toBeVisible();

    await martin.page.getByTestId("stop-button").click();
    await expect(row).toHaveAttribute("data-status", "cancelled", { timeout: 20_000 });
    await expect(row.getByTestId("exchange-status")).toHaveText("Stoppad");
    await expect(row.getByTestId("exchange-reason")).toContainText("stoppades");
    await expect(martin.page.getByTestId("stop-button")).toBeHidden();
    await expect(card).toHaveCount(0);
  } finally {
    await martin.context.close();
    await fredrik.context.close();
  }
});

/** On a phone: the card in Väntar på dig, the row in the thread, and the Samarbete tab. */
test("phone: answer a colleague's question from Väntar på dig and read the answer in the thread", async ({ browser }) => {
  const martin = await newSignedInPage(browser, "Martin", PHONE);
  const fredrik = await newSignedInPage(browser, "Fredrik", PHONE);
  try {
    const asker = await apiBot(martin.page.request, "Ekonomi");
    const target = await apiBot(fredrik.page.request, "Sälj");
    await martin.page.goto(`/bot/${asker.id}`);
    await send(martin.page, `fråga ${target.name}: Från telefonen`);

    await fredrik.page.goto("/vantar");
    const card = askCard(fredrik.page, "Från telefonen");
    await expect(card).toBeVisible();
    // Big touch targets, nothing wider than the screen.
    const allow = card.getByRole("button", { name: "Tillåt en gång" });
    const box = await allow.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    const width = await fredrik.page.evaluate(() => document.documentElement.scrollWidth);
    expect(width).toBeLessThanOrEqual(390);
    await allow.tap();
    await expect(card).toHaveCount(0);

    const row = lastExchangeRow(martin.page);
    await expect(row).toHaveAttribute("data-status", "answered", { timeout: 20_000 });
    await row.getByRole("button", { name: /frågade/ }).tap();
    await expect(row.getByTestId("exchange-answer")).toBeVisible();
    const rowBox = await row.boundingBox();
    expect(rowBox!.x + rowBox!.width).toBeLessThanOrEqual(390);

    // The setting on a phone: the details sheet, the Samarbete tab.
    await fredrik.page.goto(`/bot/${target.id}`);
    const panel = await openBotSettings(fredrik.page, "Samarbete");
    await expect(panel.getByTestId("ask-policy")).toBeVisible();
    await panel.getByRole("radio", { name: /Bara de i listan/ }).check();
    await expect(panel.getByRole("radio", { name: /Bara de i listan/ })).toBeChecked();
  } finally {
    await martin.context.close();
    await fredrik.context.close();
  }
});
