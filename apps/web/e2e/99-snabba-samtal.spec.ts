import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { apiBot } from "./collab-helpers";
import { createBot, sidebarBot, signIn, unique } from "./helpers";

test("hover reads only, Ctrl+K switches conversations and each draft survives", async ({ page }) => {
  await signIn(page, "Martin");
  const first = unique("Planeraren");
  const second = unique("Reportern");
  await createBot(page, first);
  const id = page.url().split("/").pop()!;
  await createBot(page, second);
  await page.reload();
  await expect(page.getByTestId("chat-title")).toHaveText(second);
  const edit = page.getByTestId("composer-input");
  await edit.fill("Utkast för reportern");
  const paths: string[] = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.pathname.startsWith(`/api/bots/${id}/`)) paths.push(`${req.method()} ${url.pathname.split("/").pop()}`);
  });
  await sidebarBot(page, first).getByRole("link").hover();
  await expect.poll(() => paths).toEqual(expect.arrayContaining(["GET messages", "GET runs"]));
  expect(paths.filter((p) => p.startsWith("POST"))).toEqual([]);
  await expect(page.getByTestId("chat-title")).toHaveText(second);
  await edit.press("Control+k");
  const picker = page.getByRole("combobox", { name: "Sök bot eller grupp" });
  await expect(picker).toBeFocused();
  await page.keyboard.type("inget sådant namn");
  await expect(page.getByText("Ingen träff. Prova ett annat namn.")).toBeVisible();
  await picker.fill(first);
  await picker.press("Enter");
  await expect(page.getByTestId("chat-title")).toHaveText(first);
  await expect(edit).toHaveValue("");
  await edit.fill("Plan");
  await page.getByRole("button", { name: /Planera ett uppdrag/ }).click();
  await expect(edit).toHaveValue(/^Plan\nGör en plan/);
  await sidebarBot(page, second).getByRole("link").click();
  await expect(edit).toHaveValue("Utkast för reportern");
  await sidebarBot(page, first).getByRole("link").click();
  await expect(edit).toHaveValue(/^Plan\nGör en plan/);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId("open-sidebar").click();
  await page.getByRole("dialog", { name: "Sidopanel" }).getByTestId("quick-switch").click();
  await expect(picker).toBeFocused();
  await page.keyboard.type(second);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("chat-title")).toHaveText(second);
  await expect(edit).toHaveValue("Utkast för reportern");
});

test("a delayed receipt does not erase the next draft, a failed send keeps it", async ({ page }) => {
  await signIn(page, "Martin");
  await createBot(page, unique("Anteckningar"));
  const edit = page.getByTestId("composer-input");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const path = "**/api/bots/*/messages";
  await page.route(path, async (route) => {
    await gate;
    await route.continue();
  }, { times: 1 });
  await edit.fill("Första frågan");
  await edit.press("Enter");
  await expect(page.getByTestId("send-button")).toBeDisabled();
  await edit.fill("Nästa fråga");
  release();
  await expect(page.getByTestId("user-message").last()).toContainText("Första frågan");
  await expect(page.getByTestId("send-button")).toBeEnabled();
  await expect(edit).toHaveValue("Nästa fråga");
  await page.route(path, (route) => route.abort(), { times: 1 });
  await edit.press("Enter");
  await expect(page.locator("p[role=alert]")).toBeVisible();
  await expect(edit).toHaveValue("Nästa fråga");
});

test("phone layout keeps the input, long replies and the jump to latest in reach", async ({ page }) => {
  await signIn(page, "Martin");
  await createBot(page, unique("Mobil"));
  await page.setViewportSize({ width: 360, height: 720 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  const edit = page.getByTestId("composer-input");
  await edit.fill("Testa radbrytning " + "x".repeat(2200));
  await edit.press("Enter");
  await expect(page.getByTestId("bot-message").last()).toHaveAttribute("data-status", "complete", { timeout: 20000 });
  const log = page.getByTestId("transcript");
  expect(await log.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await log.evaluate((el) => { el.scrollTop = 0; });
  const jump = page.getByTestId("jump-to-bottom");
  await jump.click();
  await expect(jump).toBeHidden();
  await expect.poll(() => log.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(3);
  await expect(edit).toBeInViewport();
});

async function openAcknowledgementChat(page: Page) {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Arbetsstatus");
  const start = Date.now();
  const at = (ms: number) => new Date(start + ms).toISOString();
  const run = {
    id: crypto.randomUUID(), botId: bot.id, groupId: null, trigger: "message", steps: 0,
    threadId: crypto.randomUUID(), triggerMessageId: crypto.randomUUID(), waitingForExchangeId: null,
    status: "running", statusLine: "Tänker …", createdAt: at(0), updatedAt: at(0),
  };
  const question = {
    id: run.triggerMessageId, threadId: run.threadId, runId: run.id, senderType: "user", senderBotId: null as string | null,
    kind: "chat", status: "complete", files: [], replyToId: null, feedback: null,
    text: "Kan du kolla hur vi kan fånga upp felanmälningarna?", createdAt: at(0), updatedAt: at(0),
  };
  const messages = [question];
  const botMessage = (kind: "ack" | "chat", text: string, ms: number) => ({
    ...question, id: crypto.randomUUID(), senderType: "bot", senderBotId: bot.id, kind, text, createdAt: at(ms), updatedAt: at(ms),
  });
  // Supply both the real-time events and the history after a reload locally.
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket("**/ws", (ws) => { socket = ws; });
  await page.route(`**/api/bots/${bot.id}/runs?*`, (route) => route.fulfill({ json: { runs: [run] } }));
  await page.route(`**/api/bots/${bot.id}/messages?*`, (route) => route.fulfill({
    json: { messages, runs: [run], toolCalls: [], approvals: [], nextBefore: null, nextAfter: null },
  }));
  await page.goto(`/bot/${bot.id}`);
  const chat = page.getByTestId("transcript");
  const ack = chat.getByTestId("bot-ack");
  const dots = chat.getByTestId("typing-bubble");
  await expect(chat.getByTestId("user-message")).toHaveText(/felanmälningarna/);
  await expect(dots).toBeVisible();
  await expect(dots).toHaveText("");
  await expect(ack).toHaveCount(0);
  await expect.poll(() => !!socket).toBe(true);
  return {
    chat, ack, dots,
    receive(kind: "ack" | "chat", text: string, ms: number) {
      const message = botMessage(kind, text, ms);
      messages.push(message);
      socket!.send(JSON.stringify({ type: "message.created", botId: bot.id, message }));
      socket!.send(JSON.stringify({ type: "message.completed", botId: bot.id, message }));
    },
    update(status: string, statusLine: string | null, ms: number) {
      Object.assign(run, { status, statusLine, updatedAt: at(ms) });
      socket!.send(JSON.stringify({ type: "run.updated", botId: bot.id, run }));
    },
  };
}

test("a saved acknowledgement stays in its own bubble through live work, decisions, the answer and reload", async ({ page }) => {
  const { chat, ack, dots, receive, update } = await openAcknowledgementChat(page);
  const first = "Okej, jag kollar hur vi kan fånga upp felanmälningarna.";
  const answer = "Vi kan samla felanmälningarna i en gemensam inkorg.";
  const ackText = ack.getByTestId("bot-bubble");
  receive("ack", first, 950);
  await expect(ackText).toHaveText(first);
  await expect(ack.getByTestId("message-actions")).toHaveCount(0);
  await expect(ackText).toBeVisible();
  await expect(chat.getByTestId("typing-bubble")).toHaveCount(1);
  update("running", "Hämtar sidan …", 1200);
  await expect(page.getByTestId("status-line")).toHaveText("Arbetar");
  await expect(chat).not.toContainText("Hämtar sidan");
  await expect(dots).toHaveText("");
  await expect(ackText).toHaveText(first);
  update("waiting_approval", "Väntar på ditt godkännande", 1500);
  await expect(page.getByTestId("status-line")).toContainText("godkännande");
  await expect(dots).toHaveCount(0);
  await expect(ackText).toHaveText(first);
  update("running", "Läser underlaget", 1700);
  await expect(dots).toBeVisible();
  receive("chat", answer, 2100);
  update("completed", null, 2200);
  await expect(dots).toHaveCount(0);
  await expect(chat.getByTestId("bot-bubble")).toHaveText([first, answer]);
  await expect(chat.getByTestId("message-actions")).toHaveCount(1);
  await page.reload();
  await expect(chat.getByTestId("bot-bubble")).toHaveText([first, answer]);
  await expect(ack).toHaveCount(1);
  await expect(dots).toHaveCount(0);
});

test("a fast answer shows no extra receipt or temporary progress text", async ({ page }) => {
  const { chat, ack, dots, receive, update } = await openAcknowledgementChat(page);
  const answer = "Vi har redan en inkorg för felanmälningar.";
  receive("chat", answer, 150);
  update("completed", null, 160);
  await expect(chat.getByTestId("bot-bubble")).toHaveText(answer);
  await expect(ack).toHaveCount(0);
  await expect(dots).toHaveCount(0);
});

test("an older read receipt cannot bring back a completed group turn", async ({ page }) => {
  await signIn(page, "Martin");
  const first = await apiBot(page.request, "Text");
  const second = await apiBot(page.request, "Bild");
  const res = await page.request.post("/api/groups", { data: { botIds: [first.id, second.id] } });
  const { group } = await res.json();
  expect(group.observedAt).toBeGreaterThan(0);
  const old = { ...group, activeRunId: crypto.randomUUID(), activeBotId: first.id };
  await page.route(`**/api/groups/${group.id}/read`, (route) => route.fulfill({ json: { group: old } }));
  const receipt = page.waitForResponse(`**/api/groups/${group.id}/read`);
  await page.goto(`/grupp/${group.id}`);
  await (await receipt).finished();
  await expect(page.getByTestId("group-status")).toBeVisible();
  await expect(page.getByTestId("stop-button")).toHaveCount(0);
});
