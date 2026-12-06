import { expect, type Page, test } from "@playwright/test";
import { apiBot, idle } from "./collab-helpers";
import { lastBotMessage, newSignedInPage, openDetails, send, signIn } from "./helpers";

test.setTimeout(120_000);

function lastHandoffRow(page: Page) {
  return page.getByTestId("handoff-row").last();
}

/** S-07 between one person's own bots: a row at the sender, a card and the work at the recipient. */
test("hand-over between own bots: a row at the sender, a card and the work at the recipient, kvitterad", async ({ page }) => {
  await signIn(page, "Martin");
  const ekonomi = await apiBot(page.request, "Ekonomi");
  const salj = await apiBot(page.request, "Sälj");

  await page.goto(`/bot/${ekonomi.id}`);
  await send(page, `lämna över till ${salj.name}: Offerten till Kund AB är nästan klar återstår: Skicka den till kunden`);

  const row = lastHandoffRow(page);
  await expect(row).toHaveAttribute("data-status", /accepted|completed/, { timeout: 20_000 });
  await expect(row.getByTestId("handoff-title")).toHaveText(`${ekonomi.name} lämnade över till ${salj.name}`);
  await expect(row.getByTestId("exchange-status")).toHaveText(/Kvitterad|Klar/);
  await idle(page);
  // No card: own bots hand over without asking.
  await expect(page.getByTestId("approval-card")).toHaveCount(0);

  // Expanded: the summary and what remains; a link to the recipient's own thread.
  await row.getByRole("button", { name: /lämnade över/ }).click();
  await expect(row.getByTestId("handoff-summary")).toHaveText("Offerten till Kund AB är nästan klar");
  await expect(row.getByTestId("handoff-remaining")).toHaveText("Skicka den till kunden");
  await expect(row).toHaveAttribute("data-status", "completed", { timeout: 20_000 });
  await row.getByTestId("handoff-open").click();
  await expect(page).toHaveURL(new RegExp(`/bot/${salj.id}$`));

  // The recipient's thread: the hand-over as a card written by another bot, then the bot's work.
  const card = page.getByTestId("handoff-message");
  await expect(card).toBeVisible();
  await expect(card.getByTestId("handoff-message-sender")).toHaveText(`Överlämning från ${ekonomi.name}`);
  await expect(card).toContainText("inte av en person");
  await expect(card.getByTestId("handoff-message-summary")).toHaveText("Offerten till Kund AB är nästan klar");
  await expect(card.getByTestId("handoff-message-remaining")).toHaveText("Skicka den till kunden");
  await expect(lastBotMessage(page)).toContainText(`Jag har tagit över uppgiften från ${ekonomi.name}`);
  await expect(page.getByTestId("user-message")).toHaveCount(0);

  // The log keeps hand-overs apart from questions.
  await page.goto(`/bot/${ekonomi.id}`);
  const panel = await openDetails(page, "Logg");
  await expect(panel.getByTestId("exchange-log-row")).toHaveCount(0);
  await panel.getByTestId("exchange-kind").getByRole("radio", { name: "Överlämningar" }).click();
  const logRow = panel.getByTestId("exchange-log-row").first();
  await expect(logRow).toHaveAttribute("data-kind", "handoff");
  await expect(logRow).toContainText(`Lämnade över till ${salj.name}`);
  await expect(logRow).toContainText("Klar");
});

test("a declined hand-over shows the recipient's reason at the sender", async ({ page }) => {
  await signIn(page, "Martin");
  const ekonomi = await apiBot(page.request, "Ekonomi");
  const salj = await apiBot(page.request, "Sälj");
  await page.goto(`/bot/${ekonomi.id}`);
  await send(page, `lämna över till ${salj.name}: Avböj den här, tack`);
  const row = lastHandoffRow(page);
  await expect(row).toHaveAttribute("data-status", "declined", { timeout: 20_000 });
  await expect(row.getByTestId("exchange-status")).toHaveText("Avböjd");
  await expect(row.getByTestId("handoff-reason")).toHaveText(
    `${salj.name} tog inte överlämningen: ”Demomodellen avböjer eftersom sammanfattningen bad om det.”`,
  );
});

/** A colleague's bot: a permission card says it is a hand-over; the sender's owner never sees the work. */
test("hand-over to a colleague's bot: a hand-over card in Väntar på dig, the work stays with its owner", async ({ browser }) => {
  const martin = await newSignedInPage(browser, "Martin");
  const fredrik = await newSignedInPage(browser, "Fredrik");
  try {
    const ekonomi = await apiBot(martin.page.request, "Ekonomi");
    const salj = await apiBot(fredrik.page.request, "Sälj");
    await martin.page.goto(`/bot/${ekonomi.id}`);
    const summary = "Kunden i Luleå vill ha en ny offert";
    await send(martin.page, `lämna över till ${salj.name}: ${summary}`);

    const row = lastHandoffRow(martin.page);
    await expect(row).toHaveAttribute("data-status", "awaiting_permission", { timeout: 20_000 });
    await expect(row.getByTestId("handoff-title")).toHaveText(`${ekonomi.name} vill lämna över till ${salj.name} (Fredriks bot)`);
    await expect(row.getByTestId("exchange-status")).toHaveText("Väntar på tillstånd");

    await fredrik.page.getByTestId("pending-link").click();
    const card = fredrik.page.getByTestId("pending-list").getByTestId("ask-permission-card").filter({ hasText: summary });
    await expect(card).toHaveAttribute("data-kind", "handoff");
    await expect(card).toContainText(`${ekonomi.name} (Martins bot) vill lämna över en uppgift till ${salj.name}`);
    await expect(card).toContainText("Det här är en överlämning");
    await expect(card.getByTestId("ask-question")).toHaveText(summary);
    await expect(card.getByTestId("inbox-item-link")).toContainText("överlämning från en kollegas bot");
    await card.getByRole("button", { name: "Tillåt en gång" }).click();
    await expect(card).toHaveCount(0);

    // Martin: the status follows live; only status, no link to Fredrik's thread.
    await expect(row).toHaveAttribute("data-status", /accepted|completed/, { timeout: 20_000 });
    await row.getByRole("button", { name: /lämnade över/ }).click();
    await expect(row.getByTestId("handoff-colleague")).toContainText("Arbetet syns bara för Fredrik");
    await expect(row.getByTestId("handoff-open")).toHaveCount(0);

    // Fredrik sees the card and the work in Sälj's thread.
    await fredrik.page.goto(`/bot/${salj.id}`);
    await expect(fredrik.page.getByTestId("handoff-message-sender")).toHaveText(`Överlämning från ${ekonomi.name} (Martins bot)`);
    await expect(lastBotMessage(fredrik.page)).toContainText(`Jag har tagit över uppgiften från ${ekonomi.name}`);

    // Martin cannot read Sälj's thread.
    expect((await martin.page.request.get(`/api/bots/${salj.id}/messages`)).ok()).toBe(false);
    await martin.page.goto(`/bot/${salj.id}`);
    await expect(martin.page.getByText("Jag har tagit över uppgiften")).toHaveCount(0);
    await expect(martin.page.getByTestId("handoff-message")).toHaveCount(0);
  } finally {
    await martin.context.close();
    await fredrik.context.close();
  }
});
