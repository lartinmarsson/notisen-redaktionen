import { expect, test } from "@playwright/test";
import { apiBot, askCard, lastExchangeRow } from "./collab-helpers";
import { addToolModel } from "./connector-helpers";
import { startFakeOpenAI } from "./fake-openai";
import { newSignedInPage, send } from "./helpers";

/**
 * S-05/S-12: a colleague's bot asks Martin's bot, which wants to send an e-mail with Martin's
 * tools. The card goes to Martin — in Väntar på dig and the exchange view, never in the bot's DM —
 * explains why, and has no Tillåt alltid.
 */
test("a writing tool in an exchange: a card for the recipient's owner, without Tillåt alltid", async ({ browser }) => {
  test.setTimeout(150_000);
  const openai = await startFakeOpenAI();
  const martin = await newSignedInPage(browser, "Martin");
  const fredrik = await newSignedInPage(browser, "Fredrik");
  try {
    const modelId = await addToolModel(martin.page.request, openai.baseUrl);
    const target = await apiBot(martin.page.request, "Utskick", modelId);
    const asker = await apiBot(fredrik.page.request, "Säljaren");

    await fredrik.page.goto(`/bot/${asker.id}`);
    await send(fredrik.page, `fråga ${target.name}: anropa send_email {"to":"kund@example.com","subject":"Offert","body":"Här kommer offerten."}`);
    const row = lastExchangeRow(fredrik.page);
    await expect(row).toHaveAttribute("data-status", "awaiting_permission", { timeout: 20_000 });

    // Martin lets the question through.
    await martin.page.goto("/vantar");
    await askCard(martin.page, "anropa send_email").getByRole("button", { name: "Tillåt en gång" }).click();
    await expect(row).toHaveAttribute("data-status", "running", { timeout: 20_000 });

    // The e-mail needs Martin: the card lands in Väntar på dig (live), explained, without Tillåt alltid.
    const card = martin.page.getByTestId("pending-list").getByTestId("approval-card").filter({ hasText: "kund@example.com" });
    await expect(card).toHaveAttribute("data-status", "pending", { timeout: 20_000 });
    await expect(card.getByTestId("asked-by-other-note")).toContainText(`${asker.name} (Fredriks bot)`);
    await expect(card.getByTestId("approval-summary")).toContainText("kund@example.com");
    await expect(card.getByRole("button", { name: "Tillåt en gång" })).toBeVisible();
    await expect(card.getByRole("button", { name: "Tillåt alltid" })).toHaveCount(0);
    await expect(card.getByTestId("inbox-item-link")).toContainText("Öppna frågan");
    // Who it works for comes from the inbox item (asker: bot and owner).
    await expect(card.getByTestId("inbox-asker")).toHaveText(`arbetar åt ${asker.name} (Fredriks bot)`);

    // Not in the bot's DM transcript: the header says where it waits, a notice points to the
    // exchange, and the same card (without Tillåt alltid) is under the notice to decide there too.
    await martin.page.goto(`/bot/${target.id}`);
    await expect(martin.page.getByTestId("status-line")).toHaveText(`Väntar på dig i en fråga från ${asker.name} (Fredriks bot)`);
    await expect(martin.page.getByTestId("chat-exchange-waiting")).toContainText(
      `${target.name} arbetar åt ${asker.name} (Fredriks bot) och väntar på ditt godkännande.`,
    );
    const inChat = martin.page.getByTestId("chat-exchange-approvals").getByTestId("approval-card");
    await expect(inChat).toHaveAttribute("data-status", "pending");
    await expect(inChat.getByTestId("asked-by-other-note")).toContainText(`${asker.name} (Fredriks bot)`);
    await expect(inChat.getByRole("button", { name: "Tillåt alltid" })).toHaveCount(0);
    await expect(martin.page.getByTestId("approval-card")).toHaveCount(1);
    await martin.page.getByTestId("chat-exchange-waiting").getByRole("link", { name: "Öppna frågan" }).click();

    // The exchange view has the same card among the bot's steps; decide it there.
    await expect(martin.page).toHaveURL(/\/fraga\//);
    const inView = martin.page.getByTestId("exchange-steps").getByTestId("approval-card");
    await expect(inView).toHaveAttribute("data-status", "pending");
    await expect(inView.getByRole("button", { name: "Tillåt alltid" })).toHaveCount(0);
    await inView.getByRole("button", { name: "Tillåt en gång" }).click();
    await expect(inView).toHaveAttribute("data-status", "allowed_once");
    await expect(martin.page.getByTestId("exchange-outcome")).toContainText("Verktyget svarade", { timeout: 20_000 });

    // Fredrik gets the answer; the asker's owner never sees Martin's card or steps.
    await expect(row).toHaveAttribute("data-status", "answered", { timeout: 20_000 });
    await row.getByRole("button", { name: /frågade/ }).click();
    await expect(row.getByTestId("exchange-answer")).toContainText("Verktyget svarade");
    await row.getByTestId("exchange-open").click();
    await expect(fredrik.page.getByTestId("exchange-steps")).toHaveCount(0);
    await expect(fredrik.page.getByTestId("approval-card")).toHaveCount(0);
  } finally {
    await martin.context.close();
    await fredrik.context.close();
    await openai.close();
  }
});
