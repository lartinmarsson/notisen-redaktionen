import { expect, type Page, test } from "@playwright/test";
import { newSignedInPage, openBot, openBotSettings, openSettings, send, signIn } from "./helpers";

/**
 * Milestone 7: Inställningar → Personer (admin). Adding, editing, the hub's refusals in Swedish, and
 * switching a person off and on again – with that person signed in in another browser, so the
 * session really ends and a parked task really stops.
 */

function person(dialog: ReturnType<Page["getByTestId"]>, email: string) {
  return dialog.locator(`[data-testid="person-row"][data-person-email="${email}"]`);
}

test("people: list, add, duplicate e-mail, edit, and no self-deactivation", async ({ page }) => {
  await signIn(page, "Martin");
  const dialog = await openSettings(page, "people");
  const section = dialog.getByTestId("people-section");

  await expect(section.getByTestId("people-intro")).toContainText("I utvecklingsläget (bara lokalt) loggar man in genom att välja sig själv");
  await expect(section.getByTestId("people-intro")).not.toContainText("loggar in med Google");
  const martin = person(section, "martin@redaktionen.local");
  await expect(martin).toContainText("Du");
  await expect(martin).toContainText("Admin");
  await expect(martin.getByTestId("person-facts")).toContainText("Senast inloggad");
  await expect(martin.getByTestId("person-google")).toHaveText("Google inte kopplat");
  await expect(person(section, "fredrik@redaktionen.local")).toBeVisible();

  // Your own row: no role change, no switching yourself off.
  await martin.getByTestId("person-toggle").click();
  await expect(martin.getByTestId("person-role")).toBeDisabled();
  await expect(martin.getByTestId("person-editor")).toContainText("Du kan inte stänga av dig själv.");
  await expect(martin.getByTestId("person-deactivate")).toHaveCount(0);
  await martin.getByTestId("person-toggle").click();

  // Add: checked here first, then by the hub (an address that is taken, in any case).
  await section.getByTestId("people-add").click();
  const form = section.getByTestId("people-add-form");
  await form.getByLabel("Namn").fill("Selma");
  await form.getByLabel("E-post").fill("inte-en-adress");
  await form.getByTestId("people-add-save").click();
  await expect(form.getByRole("alert")).toHaveText("Ange en giltig e-postadress.");
  await form.getByLabel("E-post").fill("FREDRIK@redaktionen.local");
  await form.getByTestId("people-add-save").click();
  await expect(form.getByRole("alert")).toHaveText("En annan person har redan den här e-postadressen.");
  await form.getByLabel("E-post").fill("Selma@Redaktionen.local");
  await form.getByTestId("people-add-save").click();
  await expect(section.getByTestId("people-added")).toHaveText("Selma är tillagd.");
  const selma = person(section, "selma@redaktionen.local");
  await expect(selma).toContainText("Har inte loggat in");
  await expect(selma).toContainText("0 bots");

  // Edit: name and role; a taken address is refused in the hub's words.
  await selma.getByTestId("person-toggle").click();
  const editor = selma.getByTestId("person-editor");
  await expect(editor.getByTestId("person-email-note")).toHaveText("Används när Google-inloggningen är på.");
  await editor.getByLabel("Namn").fill("Selma Sund");
  await editor.getByTestId("person-email").fill("kristoffer@redaktionen.local");
  await editor.getByTestId("person-save").click();
  await expect(editor.getByRole("alert")).toHaveText("En annan person har redan den här e-postadressen.");
  await expect(editor.getByTestId("person-email")).toHaveAttribute("aria-invalid", "true");
  await editor.getByTestId("person-email").fill("selma@redaktionen.local");
  await editor.getByTestId("person-role").selectOption("admin");
  await editor.getByTestId("person-save").click();
  await expect(editor.getByTestId("person-saved")).toBeVisible();
  await expect(selma).toContainText("Selma Sund");
  await expect(selma.getByTestId("person-toggle")).toContainText("Admin");
  await editor.getByTestId("person-role").selectOption("member");
  await editor.getByTestId("person-save").click();
  await expect(editor.getByTestId("person-saved")).toBeVisible();
  await expect(selma.getByTestId("person-toggle")).not.toContainText("Admin");

  // The events list says what happened, and who did it.
  const events = section.getByTestId("people-events");
  await expect(events.getByTestId("people-event").filter({ hasText: "Person lades till" }).first()).toContainText("Selma Sund av Martin");
  await expect(events.getByTestId("people-event").filter({ hasText: "Person ändrades" }).first()).toContainText("Selma Sund: roll av Martin");

  // The new person can pick herself in the dev picker.
  await page.keyboard.press("Escape");
  await page.getByTestId("account-menu").click();
  await page.getByRole("menuitem", { name: "Logga ut" }).click();
  await expect(page.getByTestId("dev-user-Selma Sund")).toBeVisible();
  // The hub closes this window's socket on sign-out (4401): that is not "your session ended".
  await expect(page).toHaveURL(/\/logga-in$/);
  await expect(page.getByTestId("session-ended")).toHaveCount(0);
});

test("deactivate: the person is signed out, a parked task stops, nothing is deleted; reactivate", async ({ browser, page }) => {
  // Selma signs in in her own browser and leaves a task waiting for her approval.
  const { context, page: selmaPage } = await newSignedInPage(browser, "Selma Sund");
  await openBot(selmaPage, "Redaktören");
  await send(selmaPage, "mejla test@example.com hej");
  await expect(selmaPage.getByTestId("approval-card").last()).toHaveAttribute("data-status", "pending");

  await signIn(page, "Martin");
  // While she is active, her bot and she herself are offered to Martin.
  await page.reload();
  const selmaBot = page.getByTestId("colleague-bot-row").filter({ hasText: "Selma Sund" });
  await expect(selmaBot).toHaveCount(1);
  await openBot(page, "Redaktören");
  const access = await openBotSettings(page, "Samarbete");
  await expect(access.getByTestId("ask-entry-subject").locator("option", { hasText: "Selma Sund – alla bots" })).toHaveCount(1);
  const dialog = await openSettings(page, "people");
  const section = dialog.getByTestId("people-section");
  const selma = person(section, "selma@redaktionen.local");
  await expect(selma).toContainText("1 bot");
  await selma.getByTestId("person-toggle").click();
  await selma.getByTestId("person-deactivate").click();

  const confirm = page.getByTestId("deactivate-dialog");
  await expect(page.getByRole("dialog", { name: "Stäng av Selma Sund?" })).toBeVisible();
  await expect(confirm).toContainText("Hen loggas ut direkt på alla enheter");
  await expect(confirm).toContainText("Uppdrag som hens bots håller på med stoppas");
  await expect(confirm).toContainText("Arbete som väntar i kö ställs in");
  await expect(confirm).toContainText("Rutiner, bevakningar och genomsökningar pausas");
  await expect(confirm).toContainText("Slack-kopplingar stängs av");
  await expect(confirm).toContainText("Inget raderas");
  await confirm.getByTestId("active-confirm").click();
  await expect(confirm).toBeHidden();

  // Her browser is sent to the login page with a note; no reconnect loop, and she is not offered.
  await expect(selmaPage).toHaveURL(/\/logga-in\?returnTo=%2Fbot%2F.+&orsak=session$/);
  await expect(selmaPage.getByTestId("session-ended")).toHaveText("Din session har avslutats. Logga in igen för att fortsätta.");
  await expect(selmaPage.getByTestId("dev-user-Martin")).toBeVisible();
  await expect(selmaPage.getByTestId("dev-user-Selma Sund")).toHaveCount(0);

  // Hidden from Martin's lists while deactivated (GET /users, /bots/colleagues), not from Personer.
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(page.getByTestId("chat-title")).toHaveText("Redaktören");
  await expect(selmaBot).toHaveCount(0);
  const access2 = await openBotSettings(page, "Samarbete");
  await expect(access2.getByTestId("ask-entry-subject").locator("option", { hasText: "Martin" })).toHaveCount(0);
  await expect(access2.getByTestId("ask-entry-subject").locator("option", { hasText: "Fredrik – alla bots" })).toHaveCount(1);
  await expect(access2.getByTestId("ask-entry-subject").locator("option", { hasText: "Selma Sund" })).toHaveCount(0);
  await openSettings(page, "people");

  // Dimmed, last, under Avstängda.
  const inactive = section.getByTestId("people-inactive");
  await expect(inactive).toContainText("Avstängda (1)");
  const row = person(inactive, "selma@redaktionen.local");
  await expect(row).toHaveAttribute("data-active", "false");
  await expect(row).toContainText("Avstängd");
  await expect(section.getByTestId("people-event").filter({ hasText: "Person stängdes av" }).first()).toContainText(
    "Selma Sund av Martin · 1 session avslutades",
  );

  // Reactivate.
  await row.getByTestId("person-toggle").click();
  await row.getByTestId("person-reactivate").click();
  const back = page.getByTestId("reactivate-dialog");
  await expect(back).toContainText("Hen kan logga in igen.");
  await back.getByTestId("active-confirm").click();
  await expect(section.getByTestId("people-inactive")).toHaveCount(0);
  await expect(person(section.getByTestId("people-list"), "selma@redaktionen.local")).toHaveAttribute("data-active", "true");
  await expect(section.getByTestId("people-event").filter({ hasText: "Person återaktiverades" }).first()).toBeVisible();

  // She is back; the task that waited was stopped, and the thread is still there.
  await selmaPage.reload();
  await selmaPage.getByTestId("dev-user-Selma Sund").click();
  await expect(selmaPage).toHaveURL(/\/bot\//);
  await expect(selmaPage.getByTestId("chat-title")).toHaveText("Redaktören");
  await expect(selmaPage.getByText("stängdes av, så uppdraget stoppades").first()).toBeVisible();
  await expect(selmaPage.getByTestId("user-message").filter({ hasText: "mejla test@example.com hej" })).toBeVisible();
  await expect(selmaPage.getByTestId("approval-card").last()).not.toHaveAttribute("data-status", "pending");
  await context.close();
});
