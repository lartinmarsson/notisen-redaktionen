import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { apiBot } from "./collab-helpers";
import { openBot, signIn } from "./helpers";

async function fixture(page: Page) {
  await signIn(page, "Martin");
  const { id: botId, name } = await apiBot(page.request, "Privat kö");
  const { user } = await (await page.request.get("/api/auth/me")).json();
  const now = new Date().toISOString();
  const run = {
    id: crypto.randomUUID(), botId, threadId: crypto.randomUUID(), groupId: null,
    status: "running", trigger: "handoff", triggerMessageId: crypto.randomUUID(),
    waitingForExchangeId: null, manual: false, steps: 1, createdAt: now, updatedAt: now,
  };
  const message = {
    id: crypto.randomUUID(), threadId: run.threadId, runId: null, senderType: "bot", senderBotId: botId,
    kind: "chat", status: "complete", files: [], replyToId: null, feedback: null, text: "Tidigare svar.",
    createdAt: now, updatedAt: now,
  };
  const history = {
    messages: [message] as object[], runs: [] as object[], toolCalls: [], approvals: [], nextAfter: null, nextBefore: null,
  };
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket("**/ws", ws => { socket = ws; });
  const path = `**/api/bots/${botId}`;
  await page.route(path + "/runs?*", route => route.fulfill({ json: { runs: history.runs } }));
  await page.route(path + "/messages?*", route => route.fulfill({ json: history }));
  return {
    run, message, history, path, user, name,
    async open() {
      await page.goto("/bot/" + botId);
      await expect(page.getByTestId("bot-bubble")).toHaveText(message.text);
      await expect.poll(() => !!socket).toBe(true);
    },
    emit(event: object) { socket!.send(JSON.stringify({ botId, ...event })); },
  };
}

test("desktop sidebar switches focus to the new bot, keeps both drafts and leaves search focused on realtime updates", async ({ page }) => {
  const { open, emit, name, message } = await fixture(page);
  const other = await apiBot(page.request, "Källgranskaren");
  await open();
  const input = page.getByTestId("composer-input");
  await input.fill("Första utkastet");
  await openBot(page, other.name);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("");
  await page.keyboard.type("Andra utkastet");
  await openBot(page, name);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("Första utkastet");

  await page.getByTestId("search-toggle").click();
  const search = page.getByTestId("search-input");
  await expect(search).toBeFocused();
  const update = { ...message, id: crypto.randomUUID(), text: "Ny uppgift i bakgrunden.", createdAt: new Date().toISOString() };
  emit({ type: "message.completed", message: update });
  await expect(page.getByTestId("transcript")).toContainText(update.text);
  await expect(search).toBeFocused();
  await page.getByTestId("search-toggle").click();
  await openBot(page, other.name);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("Andra utkastet");
});

test("owner can queue an independent question with a tier and stop the handoff, even during a quiet check", async ({ page }) => {
  const { run, message, history, open, path, user, emit } = await fixture(page);
  const quiet = { ...run, id: crypto.randomUUID(), threadId: crypto.randomUUID(), trigger: "routine", triggerMessageId: null };
  history.runs.push(quiet, run);
  const sent: unknown[] = [];
  await page.route(path + "/messages", route => {
    const body = route.request().postDataJSON();
    sent.push(body);
    return route.fulfill({ json: {
      message: { ...message, id: crypto.randomUUID(), senderType: "user", senderBotId: null, senderUserId: user.id, text: body.text },
      runId: null, steered: false,
    } });
  });
  const stopped: string[] = [];
  await page.route("**/api/runs/*/stop", route => {
    stopped.push(new URL(route.request().url()).pathname);
    history.runs = [quiet];
    return route.fulfill({ json: { run: { ...run, status: "cancelled", updatedAt: new Date().toISOString() } } });
  });
  await open();
  const input = page.getByTestId("composer-input");
  await expect(input).toHaveAttribute("placeholder", /köas/);
  await expect(page.getByTestId("composer-hint")).toContainText("Enter köar");
  await expect(page.getByTestId("stop-button")).toBeVisible();
  await page.getByTestId("tier-choice").click();
  await page.locator('[data-testid="tier-option"][data-tier="light"]').click();
  await input.fill("Vilka källor har vi?");
  await page.getByRole("button", { name: "Lägg meddelandet i kö" }).click();
  await expect(input).toHaveValue("");
  expect(sent).toEqual([{ text: "Vilka källor har vi?", tier: "light" }]);
  await page.getByTestId("stop-button").click();
  await expect(page.getByTestId("stop-button")).toHaveCount(0);
  expect(stopped).toEqual([`/api/runs/${run.id}/stop`]);

  // An ordinary private job still supports steering and retains its current tier.
  const privateRun = { ...run, id: crypto.randomUUID(), trigger: "message" };
  // The composer also refetches the active runs after sending. Serve the
  // same state as the socket, including the still-running private task.
  history.runs.push(privateRun);
  emit({ type: "run.updated", run: privateRun });
  await expect(input).toHaveAttribute("placeholder", /Styr uppdraget/);
  await expect(page.getByTestId("tier-choice")).toHaveCount(0);
  await input.fill("Gör en separat analys");
  await page.getByRole("button", { name: "Eget uppdrag", exact: true }).click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("Gör en separat analys");
  await expect(input).toHaveAttribute("placeholder", /Nytt uppdrag/);
  await page.getByTestId("tier-choice").click();
  await page.locator('[data-testid="tier-option"][data-tier="heavy"]').click();
  await input.press("Enter");
  await expect(input).toHaveValue("");
  expect(sent[1]).toEqual({ text: "Gör en separat analys", tier: "heavy", independent: true });
  await expect(input).toHaveAttribute("placeholder", /Styr uppdraget/);
  await expect(page.getByTestId("tier-choice")).toHaveCount(0);
});

test("a delayed send shows pending feedback, never a false receipt or an automatic retry", async ({ page }) => {
  const { open, path } = await fixture(page);
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  let posts = 0;
  await page.route(path + "/messages", async route => {
    posts++;
    await hold;
    await route.abort("connectionreset");
  });
  await open();
  const input = page.getByTestId("composer-input");
  const progress = page.getByTestId("send-progress");
  const text = "Kontrollera läget för uppdraget.";
  await input.fill(text);
  await input.press("Enter");
  try {
    await expect(progress).toHaveText("Skickar …");
    await expect(page.getByTestId("send-button")).toBeDisabled();
    await input.press("Enter");
    await expect(progress).toContainText("Väntar på bekräftelse");
    await expect(page.getByTestId("user-message")).toHaveCount(0);
    await expect(page.getByTestId("typing-bubble")).toHaveCount(0);
    await expect(input).toHaveValue(text);
  } finally { release(); }
  await expect(page.getByText(/Kontrollera chatten och kön innan du skickar igen/)).toBeVisible();
  await expect(progress).toHaveCount(0);
  await expect(input).toHaveValue(text);
  await expect(page.getByTestId("send-button")).toBeEnabled();
  expect(posts).toBe(1);
});

test("a direct task shows its current step early without log bubbles and yields to decisions", async ({ page }) => {
  const { run, open, emit, history } = await fixture(page);
  const at = (ms: number) => new Date(Date.now() - ms).toISOString();
  const task = { ...run, trigger: "message", statusLine: "Tänker …", startedAt: at(3_000), createdAt: at(3_000) };
  history.runs.push(task);
  await open();
  const progress = page.getByTestId("run-progress");
  const log = page.getByTestId("transcript");
  await expect(progress).toContainText("Väntar på modellen");
  await expect(progress).not.toContainText("Tid sedan start");
  const call = {
    id: crypto.randomUUID(), botId: task.botId, runId: task.id, createdAt: at(100), outcome: "running",
    tool: "web_search", toolClass: "read", arguments: { query: "Internt underlag" }, categories: [], finishedAt: null,
  };
  emit({ type: "tool_call.started", toolCall: call });
  await expect(progress).toContainText("Söker på webben");
  await expect(progress).not.toContainText("Internt underlag");
  await expect(log.getByTestId("typing-bubble")).toHaveCount(1);
  await expect(log).not.toContainText("Söker på webben");
  emit({ type: "tool_call.finished", toolCall: { ...call, outcome: "ok", finishedAt: at(1) } });
  emit({ type: "tool_call.started", toolCall: { ...call, id: crypto.randomUUID(), tool: "read_file", createdAt: at(0) } });
  await expect(progress).toContainText("Läser en fil");
  await expect(progress).toContainText("1 steg");
  if (process.env.SHOTS_DIR) await page.screenshot({ path: process.env.SHOTS_DIR + "/chat-progress.png", animations: "disabled" });
  emit({ type: "run.updated", run: { ...task, status: "waiting_approval",
    statusLine: "Väntar på ditt godkännande", updatedAt: at(0) } });
  await expect(page.getByTestId("status-line")).toContainText("godkännande");
  await expect(progress).toHaveCount(0);
  await expect(log.getByTestId("typing-bubble")).toHaveCount(0);
});

test("the queue and long-running task stay separate and the progress row opens the correct task", async ({ page }) => {
  const { run, history, open, emit, path, message } = await fixture(page);
  await page.route(path + "/queued-messages", route => route.fulfill({ json: {
    messages: ["Första frågan", "Andra frågan"].map(text => ({ ...message, id: crypto.randomUUID(), senderType: "user", text })),
  } }));
  const startedAt = new Date(Date.now() - 46_000).toISOString();
  const active = {
    ...run, createdAt: startedAt, startedAt, endedAt: null, statusLine: "Tänker …",
    modelName: "Demo", tier: "standard", tokensIn: 100, tokensOut: 0, costUsd: 0, timings: [],
  };
  history.runs.push(active);
  await page.route("**/api/runs/" + run.id, route => route.fulfill({ json: {
    run: active, toolCalls: [], approvalTimes: [],
  } }));
  await open();
  const progress = page.getByTestId("run-progress");
  await expect(progress).toBeVisible();
  await expect(progress).toContainText("Väntar på modellen");
  const bots = (await (await page.request.get("/api/bots")).json()).bots;
  const bot = bots.find((b: { id: string }) => b.id === run.botId);
  const queue = page.getByText("2 meddelanden i kö", { exact: true });
  const pending = (queuedMessages: number) => emit({ type: "bot.updated", bot: { ...bot, queuedMessages } });
  pending(2);
  await expect(queue).toBeVisible();
  await expect(page.getByTestId("queued-messages")).toContainText("Andra frågan");
  await progress.click();
  await expect(page.getByTestId("run-info")).toHaveAttribute("data-run-id", run.id);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("run-info")).toBeHidden();
  await expect(page.getByTestId("queued-messages")).toHaveCount(1);
  pending(0);
  await expect(queue).toHaveCount(0);
  await expect(page.getByTestId("queued-messages")).toHaveCount(0);
  await expect(progress).toBeVisible();
  history.runs.length = 0;
  emit({ type: "run.updated", run: { ...active, status: "completed", endedAt: new Date().toISOString() } });
  await expect(progress).toHaveCount(0);
});

test("a delayed queue read cannot restore a drained queue or overwrite the next question", async ({ page }) => {
  const { queue, path, messages, pending, second } = await openQueue(page);
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  let reads = 0;
  await page.route(path + "/queued-messages", async route => {
    const snapshot = [...messages];
    if (++reads === 1) await hold;
    await route.fulfill({ json: { messages: snapshot } });
  });
  messages.shift();
  pending();
  await expect.poll(() => reads).toBe(1);
  messages.length = 0;
  pending();
  await expect(queue).toHaveCount(0);
  const latest = { ...second, id: crypto.randomUUID(), text: "Ny fråga efter tömd kö." };
  messages.push(latest);
  pending();
  try {
    await expect.poll(() => reads).toBe(2);
    await expect(queue).toContainText(latest.text);
  } finally {
    release();
  }
  await expect(queue).toContainText(latest.text);
  await expect(queue).not.toContainText(second.text);
});

async function openQueue(page: Page) {
  const { run, history, open, emit, path, user, message } = await fixture(page);
  const bots = (await (await page.request.get("/api/bots")).json()).bots;
  const bot = bots.find((b: { id: string }) => b.id === run.botId);
  const first = { ...message, id: crypto.randomUUID(), senderType: "user", senderBotId: null, senderUserId: user.id,
    text: "Granska siffrorna.", files: [{ path: "/workspace/siffror.pdf", name: "siffror.pdf", size: 189 }] };
  const second = { ...first, id: crypto.randomUUID(), text: "Skriv sedan ett förslag.", files: [] };
  const messages = [first, second];
  const pending = () => emit({ type: "bot.updated", bot: { ...bot, queuedMessages: messages.length } });
  history.runs.push(run);
  history.messages.push(...messages);
  await page.route(path + "/queued-messages", route => route.fulfill({ json: { messages } }));
  await open();
  pending();
  const queue = page.getByTestId("queued-messages");
  await expect(queue).toContainText(first.text);
  return { queue, path, messages, first, second, emit, pending };
}

test("fold, edit and undo a queued message without extra sends or changing a separate draft", async ({ page }) => {
  const { queue, messages, path, first, second, emit, pending } = await openQueue(page);
  const changedAt = new Date(Date.parse(first.updatedAt) + 10_000).toISOString();
  const writes: unknown[] = [];
  await page.route(path + "/messages", route => { writes.push("new send"); return route.abort(); });
  await page.route(path + "/queued-messages/" + first.id + "**", async route => {
    const request = route.request();
    if (request.method() === "PATCH") {
      writes.push(request.postDataJSON());
      const edited = { ...first, text: request.postDataJSON().text, updatedAt: changedAt };
      messages[0] = edited;
      return route.fulfill({ json: { message: edited } });
    }
    writes.push([request.method(), new URL(request.url()).searchParams.get("expectedUpdatedAt")]);
    const stopped = { ...messages.shift()!, status: "stopped", updatedAt: new Date(Date.parse(changedAt) + 1).toISOString() };
    emit({ type: "message.completed", message: stopped });
    pending();
    return route.fulfill({ json: { message: stopped } });
  });
  const composer = page.getByTestId("composer-input");
  await composer.fill("Utkast till nästa fråga");
  const toggle = queue.getByRole("button", { name: /2 meddelanden i kö/ });
  await toggle.click();
  await expect(queue.getByRole("list")).toBeHidden();
  await toggle.click();
  await expect(queue.getByText("siffror.pdf")).toBeVisible();
  if (process.env.SHOTS_DIR) await page.screenshot({ path: process.env.SHOTS_DIR + "/queue-desktop.png", animations: "disabled" });
  const edit = queue.getByRole("button", { name: "Redigera meddelande 1" });
  const input = queue.getByRole("textbox");
  await edit.click();
  await expect(input).toHaveValue(first.text);
  await input.press("Escape");
  await expect(composer).toHaveValue("Utkast till nästa fråga");
  await edit.click();
  const text = "Kontrollera även totalsumman.";
  await input.fill(text);
  await queue.getByRole("button", { name: "Spara" }).click();
  await expect(queue).toContainText(text);
  await expect(page.getByTestId("transcript")).toContainText(text);
  await expect(queue.getByText("siffror.pdf")).toBeVisible();
  emit({ type: "message.created", message: first });
  await queue.getByRole("button", { name: "Ångra meddelande 1" }).click();
  await expect(queue).toContainText("1 meddelande i kö");
  await expect(queue).toContainText(second.text);
  await expect(queue).not.toContainText(text);
  await expect(page.getByTestId("queue-cancelled")).toBeVisible();
  await expect(composer).toHaveValue("Utkast till nästa fråga");
  expect(writes).toEqual([{ text, expectedUpdatedAt: first.updatedAt }, ["DELETE", changedAt]]);
});

test("narrow queue keeps edited text available when the bot starts before save", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const { queue, path, messages, first, pending } = await openQueue(page);
  let attempts = 0;
  await page.route(path + "/queued-messages/" + first.id, route => {
    attempts++;
    messages.length = 0;
    pending();
    return route.fulfill({ status: 409, json: { error: { code: "conflict", message: "Kön har ändrats." } } });
  });
  expect(await queue.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await queue.getByRole("button", { name: "Redigera meddelande 1" }).click();
  const input = queue.getByRole("textbox");
  await input.fill("Behåll min redigering");
  await expect(page.locator("html")).toHaveAttribute("data-stringer-update-blocked", "true");
  if (process.env.SHOTS_DIR) await page.screenshot({ path: process.env.SHOTS_DIR + "/queue-mobile.png", animations: "disabled" });
  await input.press("Control+Enter");
  await expect(queue.getByRole("alert")).toContainText("lämnat kön");
  await expect(input).toHaveValue("Behåll min redigering");
  await queue.getByRole("button", { name: "Stäng", exact: true }).click();
  await expect(page.locator("html")).not.toHaveAttribute("data-stringer-update-blocked", "true");
  await expect(queue).toHaveCount(0);
  expect(attempts).toBe(1);
});

test("a stale reconnect snapshot cannot lose a new decision or leave a deleted card behind", async ({ page }) => {
  const { history, message, path, user, open, emit } = await fixture(page);
  await open();
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let reads = 0;
  await page.route(path + "/messages?*", async route => {
    const snapshot = { ...history, messages: [...history.messages] };
    if (++reads === 1) await pending;
    await route.fulfill({ json: snapshot });
  });
  const reconnect = () => emit({ type: "hello", userId: user.id });
  reconnect();
  await expect.poll(() => reads).toBe(1);
  const decision = {
    ...message, id: crypto.randomUUID(), text: "Uppgiften är osäker.", createdAt: new Date().toISOString(),
    reportDecision: {
      question: "Vill du ändra uppgiften?",
      options: [{ id: "apply", label: "Rätta" }, { id: "draft", label: "Förbered mejl" }],
    },
  };
  history.messages.push(decision);
  emit({ type: "message.completed", message: decision });
  const card = page.getByTestId("report-decision");
  await expect(card).toBeVisible();
  release();
  await expect.poll(() => reads).toBe(2);
  await expect(card).toBeVisible();
  history.messages.pop();
  reconnect();
  await expect(card).toHaveCount(0);
});
