import { expect, test, type WebSocketRoute } from "@playwright/test";
import { signIn } from "./helpers";

test("bell links reach the exact card or a handled proposal without inflating the inbox", async ({ page }) => {
  const botId = crypto.randomUUID(), createdAt = new Date().toISOString();
  const items = ["Första", "Andra"].map(text => ({
    kind: "report_decision", botId, messageId: crypto.randomUUID(), createdAt, text,
    decision: { question: text + " frågan?", options: [{ id: "apply", label: "Rätta" }, { id: "leave", label: "Låt stå" }] },
  }));
  const messageId = items[1]!.messageId;
  const proposal = { botId, id: crypto.randomUUID(), status: "accepted", title: "Äldre förslag", botName: "Ricke",
    runId: crypto.randomUUID(), decidedAt: createdAt, updatedAt: createdAt };
  const notifications = [
    { type: "report_decision", id: messageId },
    { type: "bot", id: botId },
    { type: "suggestion", id: proposal.id },
  ].map((link, index) => ({
    id: crypto.randomUUID(), link, botId, botName: "Test", kind: "suggestion", createdAt, deliveredAt: createdAt,
    title: "Notis " + index, body: "Andra frågan?", read: true, urgent: false,
  }));
  await page.routeWebSocket("**/ws", () => {});
  await page.route("**/api/inbox", route => route.fulfill({ json: { count: items.length, items } }));
  await page.route("**/api/notifications?*", route => route.fulfill({ json: { notifications, unreadCount: 0, nextBefore: null } }));
  await page.route("**/api/suggestions/" + proposal.id, route => route.fulfill({ json: { suggestion: proposal } }));
  await signIn(page, "Martin");
  await expect(page.getByTestId("pending-count")).toHaveText("2");
  await page.getByTestId("notification-bell").click();
  const links = page.getByTestId("notification-link");
  const target = `/vantar?beslut=${messageId}&chatt=${botId}`;
  await expect(links.nth(0)).toHaveAttribute("href", target);
  await expect(links.nth(1)).toHaveAttribute("href", target);
  await links.nth(0).click();
  const linked = page.getByTestId("linked-notification");
  await expect(linked).toContainText("Andra frågan?");
  await expect(page.getByTestId("report-decision")).toHaveCount(2);
  await page.getByTestId("notification-bell").click();
  await links.nth(2).click();
  await expect(linked.getByTestId("past-suggestion")).toContainText("Godtaget");
  await expect(linked.getByRole("link", { name: /Visa uppdraget/ })).toHaveAttribute("href", `/bot/${botId}?flik=aktivitet&uppdrag=${proposal.runId}`);
  await expect(page.getByTestId("pending-header-count")).toHaveText("2");
});

test("inbox shows the current decision, preserves rechecks and removes only answered cards", async ({ page }) => {
  const botId = crypto.randomUUID();
  const cards = Array.from({ length: 3 }, (_, i) => ({
    kind: "report_decision", botId, messageId: crypto.randomUUID(), createdAt: new Date().toISOString(),
    text: `Underlag ${i + 1} med [källan](https://example.org/nyhet)`,
    decision: {
      question: `Vad gör vi med kommentar ${i + 1}?`,
      options: [{ id: "check_comment", label: "Kontrollera igen" }, { id: "keep_comment", label: "Låt stå" }],
    },
  }));
  const first = cards[0]!;
  let socket: WebSocketRoute | undefined;
  const choices: string[] = [];
  await page.routeWebSocket("**/ws", ws => { socket = ws; });
  await page.route("**/api/inbox", route => route.fulfill({ json: { count: cards.length, items: cards } }));
  await page.route("**/api/bots/*/reports/*/decision", route => {
    expect(new URL(route.request().url()).pathname).toBe(`/api/bots/${botId}/reports/${first.messageId}/decision`);
    const { choice } = route.request().postDataJSON();
    choices.push(choice);
    if (choice === "check_comment") {
      first.text = "Nu är kommentaren bekräftad.";
      first.decision.options[0] = { id: "hide_comment", label: "Dölj kommentaren" };
      return route.fulfill({ json: { decision: first.decision } });
    }
    cards.shift();
    return route.fulfill({ json: { decision: { ...first.decision, selected: choice } } });
  });
  await signIn(page, "Martin");
  await expect(page.getByTestId("pending-count")).toHaveText("3");
  await page.getByTestId("pending-link").click();
  const list = page.getByTestId("inbox-report-decision");
  await expect(list).toHaveCount(3);
  await expect(list.first()).toContainText(first.text.split(" med")[0]!);
  await expect(list.first().getByRole("link", { name: /Visa i chatten/ })).toHaveAttribute("href", `/bot/${botId}?meddelande=${first.messageId}`);
  await page.setViewportSize({ width: 360, height: 800 });
  expect(await list.first().evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await list.first().getByRole("button", { name: /Kontrollera igen/ }).click();
  await expect(list.first()).toContainText("Nu är kommentaren bekräftad.");
  await expect(list.first().getByRole("button", { name: /Dölj kommentaren/ })).toBeVisible();
  await expect(page.getByTestId("pending-header-count")).toHaveText("3");
  await list.first().getByRole("button", { name: /Låt stå/ }).click();
  await expect(list).toHaveCount(2);
  await expect(list.first()).toContainText("Underlag 2");
  await expect(page.getByTestId("pending-header-count")).toHaveText("2");
  await expect.poll(() => !!socket).toBe(true);
  cards.length = 0;
  socket!.send(JSON.stringify({ type: "inbox.updated", count: 0 }));
  await expect(list).toHaveCount(0);
  await expect(page.getByTestId("pending-header-count")).toHaveText("0");
  await expect(page.getByText("Inget väntar på dig.", { exact: true })).toBeVisible();
  expect(choices).toEqual(["check_comment", "keep_comment"]);
});
