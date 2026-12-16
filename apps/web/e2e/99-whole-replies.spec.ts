import { expect, test, type WebSocketRoute } from "@playwright/test";
import { apiBot } from "./collab-helpers";
import { signIn } from "./helpers";

test("reopening a group hides drafts until completion unless live text is explicitly enabled", async ({ page }) => {
  await signIn(page, "Martin");
  const first = await apiBot(page.request, "Text");
  const second = await apiBot(page.request, "Bild");
  const res = await page.request.post("/api/groups", { data: { botIds: [first.id, second.id] } });
  expect(res.status()).toBe(201);
  const { group } = await res.json();
  const now = new Date().toISOString();
  const draft = {
    id: crypto.randomUUID(), threadId: group.threadId, runId: null, senderType: "bot", senderBotId: first.id, senderUserId: null,
    kind: "chat", status: "streaming", files: [], replyToId: null, feedback: null,
    addressing: null, exchangeId: null, boardPostId: null, routineId: null, webhookId: null, suggestionId: null,
    boardTriggerId: null, briefId: null, slack: null, systemKind: null, steered: false, superseded: false, important: false,
    text: "Det här är ett pågående utkast.", createdAt: now, updatedAt: now,
  };
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket("**/ws", (ws) => { socket = ws; });
  await page.route(`**/api/groups/${group.id}/messages?*`, (route) => route.fulfill({
    json: { messages: [draft], runs: [], toolCalls: [], approvals: [], nextBefore: null, nextAfter: null },
  }));
  await page.goto(`/grupp/${group.id}`);
  const chat = page.getByTestId("group-view");
  const dots = chat.getByTestId("typing-bubble");
  const reply = chat.getByTestId("bot-message");
  await expect(dots).toBeVisible();
  await expect(reply).not.toContainText(draft.text);
  await expect.poll(() => !!socket).toBe(true);

  // An explicit choice in another tab can reveal the buffered text and hide it again.
  const changeLive = (value: "on" | "off") => page.evaluate((choice) => {
    localStorage.setItem("stringer:live-replies", choice);
    window.dispatchEvent(new StorageEvent("storage", { key: "stringer:live-replies" }));
  }, value);
  await changeLive("on");
  await expect(reply.getByTestId("live-reply")).toHaveText(draft.text);
  await expect(dots).toHaveCount(0);
  await changeLive("off");
  await expect(dots).toBeVisible();
  await expect(reply).not.toContainText(draft.text);

  // A stale event, even with more text, must not turn a finished answer back into dots.
  const final = { ...draft, status: "complete", text: "Hela **svaret**." };
  socket!.send(JSON.stringify({ type: "group.message.completed", groupId: group.id, botId: first.id, message: final }));
  socket!.send(JSON.stringify({ type: "group.message.created", groupId: group.id, botId: first.id, message: draft }));
  await expect(reply.getByTestId("bot-bubble")).toHaveText("Hela svaret.");
  await expect(dots).toHaveCount(0);
});
