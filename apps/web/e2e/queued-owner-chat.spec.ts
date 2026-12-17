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
  emit({ type: "run.updated", run: { ...run, id: crypto.randomUUID(), trigger: "message" } });
  await expect(input).toHaveAttribute("placeholder", /Styr uppdraget/);
  await expect(page.getByTestId("tier-choice")).toHaveCount(0);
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
