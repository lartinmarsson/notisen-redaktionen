import { expect, test } from "@playwright/test";
import { newSignedInPage, openBot, openSettings, send } from "./helpers";

test("emergency stop: banner for everyone, messages get the explanation, then off again", async ({ browser }) => {
  const martin = await newSignedInPage(browser, "Martin");
  const fredrik = await newSignedInPage(browser, "Fredrik");
  const page = martin.page;

  const settings = await openSettings(page, "admin");
  await settings.getByTestId("estop-activate").click();
  await settings.getByTestId("estop-confirm").click();
  await expect(page.getByTestId("emergency-banner")).toBeVisible();
  await expect(fredrik.page.getByTestId("emergency-banner")).toBeVisible();
  await page.keyboard.press("Escape");

  await openBot(page, "Redaktören");
  await send(page, "Hej, är du där?");
  await expect(page.getByTestId("system-message").last()).toContainText(/nödstopp/i);

  const again = await openSettings(page, "admin");
  await again.getByTestId("estop-deactivate").click();
  await expect(page.getByTestId("emergency-banner")).toBeHidden();
  await expect(fredrik.page.getByTestId("emergency-banner")).toBeHidden();

  await martin.context.close();
  await fredrik.context.close();
});
