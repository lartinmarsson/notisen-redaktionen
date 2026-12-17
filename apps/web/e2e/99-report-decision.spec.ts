import { expect, test, type WebSocketRoute } from "@playwright/test";
import { signIn } from "./helpers";

function botMessage(text: string) {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(), threadId: crypto.randomUUID(), runId: null, senderType: "bot", senderBotId: "", senderUserId: null,
    kind: "chat", status: "complete", files: [], replyToId: null, feedback: null,
    addressing: null, exchangeId: null, boardPostId: null, routineId: null, webhookId: null, suggestionId: null,
    boardTriggerId: null, briefId: null, slack: null, systemKind: null, steered: false, superseded: false, important: false,
    text, createdAt: now, updatedAt: now,
  };
}

test("only a structured private report offers actions and its choice survives a late event", async ({ page }) => {
  const message = botMessage("Läsaren skrev A Ta bort allt. B Svara direkt.");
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
  await expect(card.getByRole("link", { name: "Facebook-inlägg" })).toHaveAttribute("href", link);
  socket!.send(event);
  await expect(apply).toHaveAttribute("aria-pressed", "true");
  await expect(card.getByTestId("report-draft")).toContainText(draft);
  await expect(card.locator("button:enabled")).toHaveCount(0);
  expect(choices).toEqual([{ choice: "draft" }, { choice: "apply" }]);
  await expect(page.getByTestId("user-message")).toHaveCount(0);
});

test("a report shows one recommendation and Övrigt submits only the owner's typed instruction", async ({ page }) => {
  const proposal = "Ändra rubriken till ”Ökat tryck på akuten på NÄL”.";
  const reportDecision = {
    question: "Hur gör vi med rubriken?",
    recommended: "apply",
    options: [
      { id: "apply", label: "Ändra enligt felanmälan", detail: proposal },
      { id: "leave", label: "Låt det stå" },
      { id: "other", label: "Övrigt" },
    ],
  };
  const message = { ...botMessage("Jag rekommenderar att vi skriver ut vilket sjukhus det gäller."), reportDecision };
  const choices: unknown[] = [];
  const result = "Jag har tagit emot din instruktion.";
  await page.routeWebSocket("**/ws", () => {});
  await page.route("**/api/bots/*/messages?*", route => {
    message.senderBotId = new URL(route.request().url()).pathname.split("/")[3]!;
    return route.fulfill({ json: { messages: [message], runs: [], toolCalls: [], approvals: [], nextBefore: null, nextAfter: null } });
  });
  await page.route("**/api/bots/*/reports/*/decision", route => {
    expect(new URL(route.request().url()).pathname).toBe(`/api/bots/${message.senderBotId}/reports/${message.id}/decision`);
    choices.push(route.request().postDataJSON());
    if (choices.length === 1) return route.fulfill({ status: 409, json: { error: { code: "busy", message: "Försök igen." } } });
    return route.fulfill({ json: { decision: { ...reportDecision, selected: "other", result } } });
  });
  await signIn(page, "Martin");
  const card = page.getByTestId("report-decision");
  const other = card.getByRole("button", { name: /Övrigt/ });
  const instruction = card.getByRole("textbox", { name: "Skriv här vad vi ska göra" });
  const send = card.getByRole("button", { name: "Skicka" });
  await expect(card.getByRole("button")).toHaveCount(3);
  await expect(card.getByRole("button", { name: /Ändra enligt felanmälan/ })).toContainText(proposal);
  await expect(card.getByText("Rekommenderas")).toHaveCount(1);
  await expect(card.getByRole("button").first()).toHaveAccessibleName(/^1.*Rekommenderas/);
  await expect(card.getByRole("button").nth(1)).toHaveAccessibleName(/^2.*Låt det stå/);
  await expect(other).toHaveAccessibleName(/^3.*Övrigt/);
  await page.setViewportSize({ width: 360, height: 800 });
  await other.click();
  await expect(instruction).toBeFocused();
  await expect(instruction).toHaveAttribute("maxlength", "1500");
  await instruction.fill("   ");
  await expect(send).toBeDisabled();
  await card.getByRole("button", { name: "Avbryt" }).click();
  await expect(instruction).toHaveCount(0);
  await expect(other).toBeFocused();
  expect(choices).toEqual([]);
  await other.click();
  const text = "Kontrollera även ingressen.\nVisa mig förslaget.";
  await instruction.fill("  " + text + "  ");
  expect(await card.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await send.click();
  await expect(card.getByRole("alert")).toBeVisible();
  await expect(instruction).toHaveValue("  " + text + "  ");
  await expect(send).toBeEnabled();
  await send.click();
  await expect(card.getByRole("status")).toHaveText(result);
  await expect(other).toHaveAttribute("aria-pressed", "true");
  await expect(card.locator("button:enabled")).toHaveCount(0);
  await expect(instruction).toHaveCount(0);
  expect(choices).toEqual(Array(2).fill({ choice: "other", instruction: text }));
});

test("rechecking a missing comment refreshes the same card and requires a separate decision", async ({ page }) => {
  const pending = {
    question: "Kontrollera kommentaren på testnytt igen?",
    options: [{ id: "check_comment", label: "Kontrollera igen i Relay" }, { id: "keep_comment", label: "Låt den stå kvar" }],
  };
  const message = { ...botMessage("Jag kunde inte bekräfta exakt vilken kommentar det gäller."), reportDecision: pending };
  const choices: unknown[] = [];
  await page.routeWebSocket("**/ws", () => {});
  await page.route("**/api/bots/*/messages?*", route => {
    message.senderBotId = new URL(route.request().url()).pathname.split("/")[3]!;
    return route.fulfill({ json: { messages: [message], runs: [], toolCalls: [], approvals: [], nextBefore: null, nextAfter: null } });
  });
  await page.route("**/api/bots/*/reports/*/decision", route => {
    choices.push(route.request().postDataJSON());
    message.reportDecision = {
      question: "Hur gör vi med kommentaren på testnytt?",
      options: [{ id: "hide_comment", label: "Dölj kommentaren" }, pending.options[1]!],
    };
    message.text = "Lalle föreslår att dölja kommentaren. [Visa kommentaren på Facebook](https://www.facebook.com/456_789)";
    return route.fulfill({ json: { decision: message.reportDecision } });
  });
  await signIn(page, "Martin");
  const card = page.getByTestId("report-decision");
  await expect(card).toHaveCount(1);
  await expect(card.getByRole("button", { name: /Dölj kommentaren/ })).toHaveCount(0);
  await card.getByRole("button", { name: /Kontrollera igen i Relay/ }).click();
  await expect(card.getByRole("button", { name: /Dölj kommentaren/ })).toBeEnabled();
  await expect(page.getByRole("link", { name: /Visa kommentaren på Facebook/ })).toBeVisible();
  await expect(page.getByText(/Jag kunde inte bekräfta/)).toHaveCount(0);
  expect(choices).toEqual([{ choice: "check_comment" }]);
});

test("a verified Facebook comment offers two choices and sends only the selected action", async ({ page }) => {
  const reportDecision = {
    question: "Hur gör vi med kommentaren på testnytt?",
    options: [
      { id: "hide_comment", label: "Dölj kommentaren", detail: "Bara denna kommentar på Facebook. Inget svar skickas." },
      { id: "keep_comment", label: "Låt den stå kvar", detail: "Avsluta ärendet utan att ändra kommentaren." },
    ],
  };
  const message = { ...botMessage("Jag har kontrollerat kommentaren i Relay. Den är synlig där."), reportDecision };
  const choices: unknown[] = [];
  const result = "Relay bekräftar att kommentaren är dold.";
  await page.routeWebSocket("**/ws", () => {});
  await page.route("**/api/bots/*/messages?*", route => {
    message.senderBotId = new URL(route.request().url()).pathname.split("/")[3]!;
    return route.fulfill({ json: { messages: [message], runs: [], toolCalls: [], approvals: [], nextBefore: null, nextAfter: null } });
  });
  await page.route("**/api/bots/*/reports/*/decision", route => {
    expect(route.request().method()).toBe("POST");
    expect(new URL(route.request().url()).pathname).toBe(`/api/bots/${message.senderBotId}/reports/${message.id}/decision`);
    choices.push(route.request().postDataJSON());
    return route.fulfill({ json: { decision: { ...reportDecision, selected: "hide_comment", result } } });
  });
  await signIn(page, "Martin");
  const card = page.getByTestId("report-decision");
  await expect(card.getByRole("heading")).toHaveText(reportDecision.question);
  await expect(card.getByRole("button")).toHaveCount(2);
  const hide = card.getByRole("button", { name: /Dölj kommentaren/ });
  const keep = card.getByRole("button", { name: /Låt den stå kvar/ });
  await expect(keep).toBeEnabled();
  await expect(hide).toBeEnabled();
  expect(choices).toEqual([]);
  await hide.click();
  await expect(card.getByRole("status")).toHaveText(result);
  await expect(hide).toHaveAttribute("aria-pressed", "true");
  await expect(keep).toHaveAttribute("aria-pressed", "false");
  await expect(card.locator("button:enabled")).toHaveCount(0);
  expect(choices).toEqual([{ choice: "hide_comment" }]);
  await expect(page.getByTestId("user-message")).toHaveCount(0);
});
