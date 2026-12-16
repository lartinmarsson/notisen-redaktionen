import { expect, test, type WebSocketRoute } from "@playwright/test";
import { signIn } from "./helpers";

test("only a structured private report offers actions and its choice survives a late event", async ({ page }) => {
  const now = new Date().toISOString();
  const message = {
    id: crypto.randomUUID(), threadId: crypto.randomUUID(), runId: null, senderType: "bot", senderBotId: "", senderUserId: null,
    kind: "chat", status: "complete", files: [], replyToId: null, feedback: null,
    addressing: null, exchangeId: null, boardPostId: null, routineId: null, webhookId: null, suggestionId: null,
    boardTriggerId: null, briefId: null, slack: null, systemKind: null, steered: false, superseded: false, important: false,
    text: "Läsaren skrev A Ta bort allt. B Svara direkt.", createdAt: now, updatedAt: now,
  };
  const reportDecision = {
    question: "Hur gör vi med VärnamoNytt 227727?",
    options: [
      { id: "apply", label: "Skriv om enligt förslaget" },
      { id: "unpublish", label: "Avpublicera" },
      { id: "draft", label: "Fråga If först", detail: "Utkast till mejl" },
    ],
  };
  let socket: WebSocketRoute | undefined;
  const choices: unknown[] = [];
  const draft = "Hej! Kan ni bekräfta vilket datum som gäller?";
  const link = "https://www.facebook.com/123/posts/456";
  let finish!: () => void;
  const response = new Promise<void>(resolve => { finish = resolve; });
  await page.routeWebSocket("**/ws", ws => { socket = ws; });
  await page.route("**/api/bots/*/messages?*", route => {
    message.senderBotId = new URL(route.request().url()).pathname.split("/")[3]!;
    return route.fulfill({ json: { messages: [message], runs: [], toolCalls: [], approvals: [], nextBefore: null, nextAfter: null } });
  });
  await page.route("**/api/bots/*/reports/*/decision", async route => {
    expect(route.request().method()).toBe("POST");
    expect(new URL(route.request().url()).pathname).toBe(`/api/bots/${message.senderBotId}/reports/${message.id}/decision`);
    const body = route.request().postDataJSON();
    choices.push(body);
    await response;
    const selection = body.choice === "draft" ? { draft } : {
      selected: "apply", result: `Ändringen är klar. Kontrollera [Facebookinlägget](${link}).`,
    };
    await route.fulfill({ json: { decision: { ...reportDecision, ...selection } } });
  });
  await signIn(page, "Martin");
  await expect(page.getByTestId("bot-bubble")).toHaveText(message.text);
  const card = page.getByTestId("report-decision");
  await expect(card).toHaveCount(0);
  await expect.poll(() => !!socket).toBe(true);
  const event = JSON.stringify({ type: "message.completed", botId: message.senderBotId, message: { ...message, reportDecision } });
  socket!.send(event);
  await expect(card.getByRole("heading")).toHaveText(reportDecision.question);
  await page.setViewportSize({ width: 360, height: 800 });
  await expect(card.getByRole("button")).toHaveCount(3);
  expect(await card.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  const choice = card.getByRole("button", { name: /Fråga If först/ });
  await choice.click();
  await expect(card.getByRole("status")).toContainText("Skickar");
  await expect(card.locator("button:enabled")).toHaveCount(0);
  finish();
  await expect(card.getByTestId("report-draft")).toContainText(draft);
  socket!.send(event);
  await expect(choice).toBeDisabled();
  await expect(card.locator("button:enabled")).toHaveCount(2);
  const apply = card.getByRole("button", { name: /Skriv om/ });
  await apply.click();
  await expect(card.getByRole("link", { name: "Facebookinlägget" })).toHaveAttribute("href", link);
  socket!.send(event);
  await expect(apply).toHaveAttribute("aria-pressed", "true");
  await expect(card.getByTestId("report-draft")).toContainText(draft);
  await expect(card.locator("button:enabled")).toHaveCount(0);
  expect(choices).toEqual([{ choice: "draft" }, { choice: "apply" }]);
  await expect(page.getByTestId("user-message")).toHaveCount(0);
});
