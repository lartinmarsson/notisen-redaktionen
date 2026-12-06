import { createHmac, randomUUID } from "node:crypto";
import { expect, request as pwRequest, test } from "@playwright/test";
import { apiBot } from "./collab-helpers";
import { automationRow } from "./automation-helpers";
import { newSignedInPage, openBot, openDetails, signIn, unique } from "./helpers";

/** Webhook triggers (R-06, R-07) and board triggers (R-08). */

function sign(secret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}

test("webhook: created with the secret shown once; a test event and a signed event run in the thread; a wrong signature never does", async ({ page }) => {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Webhookboten");
  await page.reload();
  await openBot(page, bot.name);
  const panel = await openDetails(page, "Automatik");
  const list = panel.getByTestId("automation-list");
  await list.getByTestId("new-event").click();
  await page.getByTestId("new-webhook").click();
  const hooks = page.getByRole("dialog", { name: "Ny webhook" });
  const name = unique("Nya prenumeranter");
  await hooks.getByTestId("webhook-name").fill(name);
  await hooks.getByTestId("webhook-task").fill("Sammanfatta eventet i en mening.");
  await hooks.getByTestId("webhook-create").click();

  // The URL and the secret, once, with a copy button and how to sign.
  const reveal = hooks.getByTestId("webhook-secret-reveal");
  await expect(reveal).toBeVisible();
  await expect(reveal).toContainText("Hemligheten visas bara nu");
  await expect(reveal.getByTestId("webhook-signing-note")).toContainText("X-Redaktionen-Signature");
  const url = (await reveal.getByTestId("webhook-url").textContent())!.trim();
  const secret = (await reveal.getByTestId("webhook-secret").textContent())!.trim();
  expect(url).toMatch(/\/hooks\/[0-9a-f-]{36}$/);
  expect(secret.length).toBeGreaterThanOrEqual(20);
  await expect(reveal.getByTestId("webhook-secret-copy")).toBeVisible();
  await reveal.getByTestId("webhook-secret-done").click();
  await expect(hooks).toBeHidden();
  await expect(page.locator("body")).not.toContainText(secret);
  // Never again from the API either.
  expect(await (await page.request.get(`/api/bots/${bot.id}/webhooks`)).text()).not.toContain(secret);

  const listRow = automationRow(list, name);
  await expect(listRow).toHaveAttribute("data-status", "active");
  await listRow.getByTestId("automation-open").click();
  const row = page.getByTestId("automation-detail");
  await expect(row.getByTestId("status")).toHaveText("Aktiv");

  // A test event: a row in the history and a run in the thread.
  await row.getByTestId("detail-run-now").click();
  const history = row.getByTestId("webhook-history");
  await expect(history.getByTestId("webhook-event-row")).toHaveCount(1);
  await expect(history.getByTestId("webhook-event-row").first()).toHaveAttribute("data-status", "completed", { timeout: 20_000 });
  await expect(history.getByTestId("webhook-event-row").first()).toHaveAttribute("data-test", "true");
  const cards = page.getByTestId("webhook-message").filter({ hasText: name });
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText("Innehåll utifrån");

  // A signed event from outside: accepted and run.
  const outside = await pwRequest.newContext();
  try {
    const body = JSON.stringify({ event: "subscriber.created", email: "ny@example.com" });
    const ts = String(Math.floor(Date.now() / 1000));
    const ok = await outside.post(url, {
      data: body,
      headers: { "content-type": "application/json", "x-redaktionen-timestamp": ts, "x-redaktionen-signature": sign(secret, ts, body), "x-redaktionen-event-id": randomUUID() },
    });
    expect(ok.status(), await ok.text()).toBe(202);
    await expect(history.getByTestId("webhook-event-row")).toHaveCount(2);
    await expect(history.getByTestId("webhook-event-row").first()).toHaveAttribute("data-status", "completed", { timeout: 20_000 });
    await expect(history.getByTestId("webhook-event-row").first()).toHaveAttribute("data-test", "false");
    await expect(cards).toHaveCount(2);

    // A wrong signature: 401, no row in the history and no run in the thread.
    const bad = await outside.post(url, {
      data: body,
      headers: { "content-type": "application/json", "x-redaktionen-timestamp": ts, "x-redaktionen-signature": sign("fel-hemlighet", ts, body), "x-redaktionen-event-id": randomUUID() },
    });
    expect(bad.status()).toBe(401);

    // Rotate: a new secret is shown once; the old one stops working.
    await row.getByTestId("row-menu").click();
    await page.getByTestId("row-menu-rotate").click();
    await page.getByTestId("confirm-action").click();
    const rotated = row.getByTestId("webhook-secret-reveal");
    await expect(rotated).toBeVisible();
    const fresh = (await rotated.getByTestId("webhook-secret").textContent())!.trim();
    expect(fresh).not.toBe(secret);
    await rotated.getByTestId("webhook-secret-done").click();
    const ts2 = String(Math.floor(Date.now() / 1000));
    const old = await outside.post(url, {
      data: body,
      headers: { "content-type": "application/json", "x-redaktionen-timestamp": ts2, "x-redaktionen-signature": sign(secret, ts2, body), "x-redaktionen-event-id": randomUUID() },
    });
    expect(old.status()).toBe(401);

    // Paused: the sender gets 409 and the test button waits.
    await row.getByTestId("detail-toggle").click();
    await expect(row.getByTestId("status")).toHaveText("Pausad");
    await expect(row.getByTestId("detail-run-now")).toHaveCount(0);
    const paused = await outside.post(url, {
      data: body,
      headers: { "content-type": "application/json", "x-redaktionen-timestamp": ts2, "x-redaktionen-signature": sign(fresh, ts2, body), "x-redaktionen-event-id": randomUUID() },
    });
    expect(paused.status()).toBe(409);
    await row.getByTestId("detail-toggle").click();
    await expect(row.getByTestId("status")).toHaveText("Aktiv");
  } finally {
    await outside.dispose();
  }

  // Still two events and two runs: the refused deliveries left nothing behind.
  await page.reload();
  await expect(page.getByTestId("webhook-message").filter({ hasText: name })).toHaveCount(2);
  const again = await openDetails(page, "Automatik");
  await automationRow(again.getByTestId("automation-list"), name).getByTestId("automation-open").click();
  await expect(page.getByTestId("automation-detail").getByTestId("webhook-event-row")).toHaveCount(2);
});

test("board trigger: a matching post starts a run, a post that does not match does not; history and pause", async ({ page, browser }) => {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Tavelvakten");
  await page.reload();
  await openBot(page, bot.name);
  const panel = await openDetails(page, "Automatik");
  const list = panel.getByTestId("automation-list");
  await list.getByTestId("new-event").click();
  await page.getByTestId("new-board-trigger").click();
  const triggers = page.getByRole("dialog", { name: "Ny tavelbevakning" });
  const word = `kampanj${Math.random().toString(36).slice(2, 6)}`;

  await triggers.getByTestId("board-trigger-new").click();
  const name = unique("Kampanjvakt");
  await triggers.getByTestId("board-trigger-name").fill(name);
  await triggers.getByTestId("board-trigger-task").fill("Säg vad inlägget handlar om.");
  await triggers.getByTestId("board-trigger-area").fill("Annons");
  await triggers.getByTestId("board-trigger-kind").selectOption("question");
  await triggers.getByTestId("board-trigger-words").fill(`${word}, rea`);
  await triggers.getByTestId("board-trigger-create").click();
  await expect(triggers).toBeHidden();
  const listRow = automationRow(list, name);
  await expect(listRow.getByTestId("automation-when")).toContainText("Annons");
  await expect(listRow.getByTestId("automation-when")).toContainText(word);

  // A matching question from a colleague: a run in the bot's thread.
  const other = await newSignedInPage(browser, "Fredrik");
  const fredrik = other.page.request;
  try {
    const post = async (title: string, area: string, kind: "finding" | "question") => {
      const res = await fredrik.post("/api/board", { data: { title, body: `Om ${word} i vår.`, area, kind } });
      expect(res.status(), await res.text()).toBe(201);
    };
    await post(unique("Fel typ"), "Annonsavdelningen", "finding");
    await post(unique("Fel område"), "Redaktionen", "question");
    const title = unique("Vårens kampanj");
    await post(title, "Annonsavdelningen", "question");

    await listRow.getByTestId("automation-open").click();
    const row = page.getByTestId("automation-detail");
    const events = row.getByTestId("board-trigger-event-row");
    await expect(events).toHaveCount(1);
    await expect(events.first()).toContainText(title);
    await expect(events.first()).toHaveAttribute("data-status", "completed", { timeout: 20_000 });
    const card = page.getByTestId("board-trigger-message").filter({ hasText: title });
    await expect(card).toBeVisible();
    await expect(card).toContainText("Innehåll utifrån");

    // Paused: new matching posts are not picked up.
    await row.getByTestId("detail-toggle").click();
    await expect(row.getByTestId("status")).toHaveText("Pausad");
    await post(unique("Under pausen"), "Annonsavdelningen", "question");
    await row.getByTestId("detail-toggle").click();
    await expect(row.getByTestId("status")).toHaveText("Aktiv");
    await page.reload();
    const again = await openDetails(page, "Automatik");
    await automationRow(again.getByTestId("automation-list"), name).getByTestId("automation-open").click();
    await expect(page.getByTestId("automation-detail").getByTestId("board-trigger-event-row")).toHaveCount(1);
  } finally {
    await other.context.close();
  }
});
