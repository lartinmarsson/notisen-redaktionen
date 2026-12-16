import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { apiBot } from "./collab-helpers";
import { automationRow } from "./automation-helpers";
import { openDetails, signIn, unique } from "./helpers";

const id = () => crypto.randomUUID();

test("the Slack watch link opens a private setup form and never replays an app token", async ({ page }) => {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Slackbevakaren");
  const res = await page.request.post("/api/bots/" + bot.id + "/routines", { data: {
    name: unique("Kanalen"), delivery: "decision", schedule: { kind: "interval", minutes: 15 },
    task: "Läs nya meddelanden i Slack #test (C0123456789).",
  } });
  expect(res.status()).toBe(201);
  const { routine } = await res.json();
  const dummy = "xapp-test-local-only";
  let connected = false;
  let attempts = 0;
  await page.route("**/api/routines/*/slack-watch", async route => {
    const request = route.request();
    expect(new URL(request.url()).pathname).toBe("/api/routines/" + routine.id + "/slack-watch");
    if (request.method() === "POST") {
      expect(request.postDataJSON()).toEqual({ teamId: "T0123456789", appId: "A0123456789", appToken: dummy });
      if (++attempts === 1) return route.fulfill({ status: 400, json: { error: { code: "invalid", message: dummy } } });
      connected = true;
    }
    if (request.method() === "DELETE") connected = false;
    await route.fulfill({ json: {
      eligible: true, connected, configured: connected, channel: "C0123456789", label: "#test",
      status: connected ? "connected" : "off", lastEventAt: null,
    } });
  });
  try {
    await page.goto("/automationer?rutin=" + routine.id + "#slack");
    const panel = page.getByTestId("slack-watch");
    const token = panel.getByTestId("slack-watch-token");
    await expect(token).toHaveAttribute("type", "password");
    await expect(panel).toContainText("varje kvart");
    await panel.getByLabel("Arbetsytans id").fill("T0123456789");
    await panel.getByLabel("App-id").fill("A0123456789");
    await token.fill(dummy);
    await panel.getByTestId("slack-watch-connect").click();
    await expect(panel.getByRole("alert")).toBeVisible();
    await expect(panel).not.toContainText(dummy);
    await expect(token).toHaveValue("");
    await token.fill(dummy);
    await panel.getByTestId("slack-watch-connect").click();
    await expect(panel.getByRole("status")).toHaveText("Ansluten");
    await expect(token).toHaveCount(0);
    await panel.getByRole("button", { name: "Koppla från realtid" }).click();
    await panel.getByRole("button", { name: "Koppla från", exact: true }).click();
    await expect(token).toHaveValue("");
    expect(connected).toBe(false);
  } finally { await page.request.delete("/api/routines/" + routine.id); }
});

// Only local fixtures. Never run a real search, take an external action or send a message.
async function quietChat(page: Page) {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Bevakaren");
  const start = Date.now() - 10_000;
  const at = (n: number) => new Date(start + n * 1000).toISOString();
  const run = {
    id: id(), botId: bot.id, threadId: id(), groupId: null, routineId: id(), trigger: "routine",
    triggerMessageId: null as string | null, manual: false, waitingForExchangeId: null, steps: 1,
    status: "running", statusLine: "Läser källor", createdAt: at(1), updatedAt: at(2),
  };
  const message = (senderType: string, text: string, n: number) => ({
    id: id(), threadId: run.threadId, runId: run.id, senderType, senderBotId: senderType === "bot" ? bot.id : null,
    kind: "chat", text, status: "complete", files: [], replyToId: null, feedback: null,
    createdAt: at(n), updatedAt: at(n),
  });
  const history = {
    runs: [run],
    messages: [] as object[],
    approvals: [] as object[],
    toolCalls: [{
      id: id(), botId: bot.id, runId: run.id, tool: "web_search", toolClass: "read", categories: [], arguments: {},
      outcome: "ok", error: null, errorCode: null, durationMs: 115, approvalId: null, connectorId: null,
      connectorName: null, exchangeId: null, code: null, createdAt: at(2), finishedAt: at(3),
    }],
    nextBefore: null, nextAfter: null,
  };
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket("**/ws", (ws) => { socket = ws; });
  await page.route(`**/api/bots/${bot.id}/runs?*`, (route) => route.fulfill({ json: { runs: history.runs } }));
  await page.route(`**/api/bots/${bot.id}/messages?*`, (route) => route.fulfill({ json: history }));
  await page.route(`**/api/bots/${bot.id}/routines`, (route) => route.fulfill({
    json: { routines: [{ id: run.routineId, botId: bot.id, delivery: "updates", name: "Pressrum", updatedAt: at(4) }] },
  }));
  const chat = page.getByTestId("transcript");
  return {
    run, history, message, chat,
    async open() {
      await page.goto(`/bot/${bot.id}`);
      await expect(chat).toBeVisible();
      await expect.poll(() => !!socket).toBe(true);
    },
    steer() {
      const m = { ...message("user", "Ta med regionen också.", 5), steered: true };
      socket!.send(JSON.stringify({ type: "message.created", botId: bot.id, message: m }));
    },
  };
}

test("a quiet run shows neither steps nor typing until its owner steers it", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("stringer.steg-i-chatten", "1"));
  const { open, chat, history, message, steer } = await quietChat(page);
  history.messages.push({ ...message("user", "Min tidigare fråga", 0), runId: null });
  await open();
  await expect(chat).toContainText("Min tidigare fråga");
  await expect(chat.getByTestId("typing-bubble")).toHaveCount(0);
  await expect(chat.getByTestId("tool-row")).toHaveCount(0);
  await expect(chat.getByTestId("routine-message")).toHaveCount(0);
  steer();
  await expect(chat).toContainText("Ta med regionen också.");
  await expect(chat.getByTestId("typing-bubble")).toBeVisible();
  await expect(chat.getByTestId("tool-row")).toHaveCount(1);
});

test("a silent manual run keeps its pending approval without any messages, then shows its decision as a normal reply", async ({ page }) => {
  const { open, chat, run, history, message } = await quietChat(page);
  run.manual = true;
  run.status = "waiting_approval";
  history.approvals.push({
    id: id(), botId: run.botId, runId: run.id, createdAt: run.updatedAt, status: "pending", tool: "remember",
    reason: "external_content", summary: "Spara förslaget i minnet?", arguments: { text: "Bevaka regionen." },
    connectorId: null, categories: [], choice: null, exchangeId: null, groupId: null, browser: null, slack: null, editedArguments: null,
  });
  await open();
  await expect(chat.getByTestId("approval-card")).toHaveAttribute("data-status", "pending");
  await page.reload();
  await expect(chat.getByTestId("approval-card")).toHaveAttribute("data-status", "pending");
  await expect(chat.getByTestId("tool-row")).toHaveCount(0);
  await expect(chat.getByTestId("typing-bubble")).toHaveCount(0);
  history.approvals = [];
  run.status = "completed";
  history.messages.push(message("bot", "Ska vi lägga till regionens pressrum?", 6));
  await page.reload();
  await expect(chat.getByTestId("bot-bubble")).toContainText("Ska vi lägga till regionens pressrum?");
  await expect(chat.getByTestId("routine-message")).toHaveCount(0);
});

test("changing delivery hides the old automatic start card, preserving manual cards and every reply", async ({ page }) => {
  const { open, chat, run, history, message } = await quietChat(page);
  run.status = "completed";
  run.triggerMessageId = id();
  const manual = { ...run, id: id(), triggerMessageId: id(), manual: true };
  history.runs.push(manual);
  const card = { ...message("system", "Rutin: Pressrum", 1), kind: "routine", routineId: run.routineId, id: run.triggerMessageId };
  history.messages.push(
    { ...message("user", "Min tidigare fråga", 0), runId: null },
    card,
    message("bot", "Inget nytt att rapportera.", 3),
    { ...card, id: manual.triggerMessageId, runId: manual.id, createdAt: manual.updatedAt },
  );
  await open();
  await expect(chat.getByTestId("routine-message")).toHaveCount(1);
  await expect(chat.locator(`[data-item-id="m-${manual.triggerMessageId}"]`)).toBeVisible();
  await expect(chat).toContainText("Min tidigare fråga");
  await expect(chat).toContainText("Inget nytt att rapportera.");
});

test("both quiet delivery modes are selectable and the sidebar has an always-available switch and full details", async ({ page }) => {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Källbevakning");
  await page.goto(`/bot/${bot.id}`);
  const panel = await openDetails(page, "Automatik");
  const list = panel.getByTestId("automation-list");
  await list.getByTestId("new-routine").click();
  const dialog = page.getByTestId("new-routine-dialog");
  await dialog.getByTestId("routine-text").fill("varje fredag 15.00: sammanställ nya beslut");
  await dialog.getByTestId("routine-parse").click();
  const delivery = dialog.getByTestId("routine-delivery");
  await delivery.selectOption({ label: "Bara nya händelser" });
  await expect(delivery).toHaveValue("updates");
  await delivery.selectOption({ label: "Bara när jag behöver agera" });
  await expect(delivery).toHaveValue("decision");
  await expect(dialog).toContainText("Godkännanden visas alltid");
  const name = unique("Beslut");
  await dialog.getByTestId("routine-name").fill(name);
  await dialog.getByTestId("routine-save").click();
  await expect(dialog).toBeHidden();
  const row = automationRow(list, name);
  const toggle = row.getByRole("switch", { name: `Aktiv rutin: ${name}` });
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(row).toContainText("Pausad");
  await expect(toggle).not.toBeChecked();
  await expect(page.getByTestId("automation-detail")).toBeHidden();
  await toggle.press("Space");
  await expect(toggle).toBeChecked();
  await row.getByTestId("automation-open").click();
  const details = page.getByTestId("automation-detail");
  await expect(details.getByTestId("detail-delivery")).toHaveText("Bara när jag behöver agera");
  await expect(details.getByTestId("detail-next-runs")).toBeVisible();
  await expect(details.getByTestId("detail-task")).toContainText(/sammanställ nya beslut/i);
  await expect(details).toContainText("Rutinen har inte körts än.");
});
