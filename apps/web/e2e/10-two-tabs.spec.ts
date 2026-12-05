import { expect, test } from "@playwright/test";
import { openBot, send, signIn } from "./helpers";

test("two tabs as the same person stay in sync", async ({ context }) => {
  const a = await context.newPage();
  await signIn(a, "Martin");
  await openBot(a, "Redaktören");
  const b = await context.newPage();
  await b.goto(a.url());
  await expect(b.getByTestId("chat-title")).toHaveText("Redaktören");

  const text = `Synkat meddelande ${Date.now()}`;
  await send(a, text);
  await expect(b.getByTestId("user-message").filter({ hasText: text })).toBeVisible();
  await expect(b.getByTestId("bot-message").filter({ hasText: text })).toHaveAttribute("data-status", "complete");

  // And the other way round, with an approval decided in the second tab.
  await send(b, "mejla synk@example.com hej");
  const cardA = a.getByTestId("approval-card").last();
  await expect(cardA).toHaveAttribute("data-status", "pending");
  await b.getByTestId("approval-card").last().getByRole("button", { name: "Neka" }).click();
  await expect(cardA).toHaveAttribute("data-status", "denied");
  await expect(a.getByTestId("pending-count")).toHaveText("0");
});
