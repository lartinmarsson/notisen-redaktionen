import { expect, test } from "@playwright/test";
import { apiBot, lastExchangeRow } from "./collab-helpers";
import { addToolModel } from "./connector-helpers";
import { startFakeOpenAI } from "./fake-openai";
import { newSignedInPage, send } from "./helpers";

/**
 * One of Martin's bots asks another of his bots, which wants to send an e-mail. The card is in
 * Väntar på dig and the exchange view, and also in the asked bot's own chat, under the notice
 * that it works for the other bot: deciding there works and Väntar på dig follows live.
 */
test("a card from a bot-asks-bot run is shown, and decided, in the asked bot's chat", async ({ browser }) => {
  test.setTimeout(150_000);
  const openai = await startFakeOpenAI();
  const chat = await newSignedInPage(browser, "Martin");
  // A second tab of the same person, for Väntar på dig.
  const pending = { page: await chat.context.newPage() };
  try {
    const modelId = await addToolModel(chat.page.request, openai.baseUrl);
    const leads = await apiBot(chat.page.request, "Annonsleads", modelId);
    const sales = await apiBot(chat.page.request, "Head of Sales");
    const before = Number(await chat.page.getByTestId("pending-count").textContent());

    await chat.page.goto(`/bot/${sales.id}`);
    await send(chat.page, `fråga ${leads.name}: anropa send_email {"to":"kund@example.com","subject":"Offert","body":"Här kommer offerten."}`);
    await expect(lastExchangeRow(chat.page)).toHaveAttribute("data-status", "running", { timeout: 20_000 });

    // Väntar på dig in the other window: the card, working for Head of Sales.
    await pending.page.goto("/vantar");
    const inPending = pending.page.getByTestId("pending-list").getByTestId("approval-card").filter({ hasText: "kund@example.com" });
    await expect(inPending).toHaveAttribute("data-status", "pending", { timeout: 20_000 });
    await expect(inPending.getByTestId("inbox-asker")).toHaveText(`arbetar åt ${sales.name}`);
    await expect(pending.page.getByTestId("pending-count")).toHaveText(String(before + 1));

    // The asked bot's chat: the notice, and the same card under it.
    await chat.page.goto(`/bot/${leads.id}`);
    const notice = chat.page.getByTestId("chat-exchange-waiting");
    await expect(notice).toContainText(`${leads.name} arbetar åt ${sales.name} och väntar på ditt godkännande.`);
    await expect(notice.getByRole("link", { name: "Öppna frågan" })).toHaveAttribute("href", /^\/fraga\//);
    const inChat = chat.page.getByTestId("chat-exchange-approvals").getByTestId("approval-card");
    await expect(inChat).toHaveCount(1);
    await expect(inChat).toHaveAttribute("data-status", "pending");
    await expect(inChat.getByTestId("approval-summary")).toContainText("kund@example.com");
    // Never twice: the run is in the exchange's own thread, not in the transcript.
    await expect(chat.page.getByTestId("approval-card")).toHaveCount(1);
    if (process.env.SHOTS_DIR) await chat.page.screenshot({ path: `${process.env.SHOTS_DIR}/godkann-i-chatten.png` });

    // Decided here: the card and the notice leave, and Väntar på dig follows live in the other window.
    await inChat.getByRole("button", { name: "Tillåt en gång" }).click();
    await expect(chat.page.getByTestId("chat-exchange-approvals")).toHaveCount(0);
    await expect(notice).toHaveCount(0, { timeout: 20_000 });
    await expect(inPending).toHaveCount(0, { timeout: 20_000 });
    await expect(pending.page.getByTestId("pending-count")).toHaveText(String(before), { timeout: 20_000 });
    if (process.env.SHOTS_DIR) await chat.page.screenshot({ path: `${process.env.SHOTS_DIR}/godkann-i-chatten-efter.png` });

    // The e-mail went out and Head of Sales got its answer.
    await chat.page.goto(`/bot/${sales.id}`);
    await expect(lastExchangeRow(chat.page)).toHaveAttribute("data-status", "answered", { timeout: 20_000 });
  } finally {
    await chat.context.close();
    await openai.close();
  }
});
