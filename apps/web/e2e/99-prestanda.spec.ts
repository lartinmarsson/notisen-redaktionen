import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import type { Run, RunDetailResponse, RunTiming, ToolCall } from "@redaktionen/shared";
import { elapsedTimes, runMetrics } from "../src/lib/run-metrics";
import { apiBot } from "./collab-helpers";
import { closeRunInfo, openRunInfo, PHONE, runAnswers, signIn } from "./helpers";

const id = () => crypto.randomUUID();
const start = Date.now() - 90_000;
const at = (seconds: number) => new Date(start + seconds * 1000).toISOString();
const shots = process.env.SHOTS_DIR;
const progress = "Söker i 3 delar … 1 klar";

function timing(kind: RunTiming["kind"], second: number, part?: number): RunTiming {
  return {
    at: at(second), kind, part, model: kind === "read" ? "Lätt" : "Redaktionsmodell", ms: 2000, ttftMs: null,
    tokensIn: 1000, cachedIn: 750, tokensOut: 100, toolCalls: 0,
  };
}

function fixture(botId: string): RunDetailResponse {
  const run: Run = {
    id: id(), botId, threadId: id(), trigger: "message", triggerMessageId: id(), status: "running",
    exchangeId: null, boardPostId: null, groupId: null, routineId: null, routineRunId: null,
    webhookId: null, webhookEventId: null, suggestionId: null, briefId: null, boardTriggerId: null,
    boardTriggerEventId: null, manual: false, skillId: null, skillName: null, skillVersion: null,
    waitingForExchangeId: null, statusLine: progress, error: null, modelId: id(), modelName: "Redaktionsmodell",
    tier: "standard", tierReason: null, tierNote: null, fallbackFromModelName: null,
    selfCheck: null, answerTier: null, important: false, review: null, reflectionId: null,
    slackThreadId: null, steps: 4, tokensIn: 4000, tokensOut: 400, costUsd: 0.02, costEstimated: false,
    startedAt: at(0), endedAt: null, createdAt: at(0), updatedAt: at(65),
    timings: [timing("research", 1, 1), timing("research", 1, 2), timing("research", 7, 2), timing("read", 60)],
  };
  const call = (tool: string, from: number, until: number): ToolCall => ({
    id: id(), botId, runId: run.id, tool, toolClass: "read", categories: [], arguments: {}, outcome: "ok",
    error: null, errorCode: null, durationMs: (until - from) * 1000, approvalId: null, connectorId: null,
    connectorName: null, exchangeId: null, code: null, createdAt: at(from), finishedAt: at(until),
  });
  return {
    run,
    toolCalls: [call("delegate_research", 0, 10), call("web_fetch", 3, 5), call("web_search", 4, 6), call("web_fetch", 5, 6)],
    approvalTimes: [{ id: id(), createdAt: at(10), decidedAt: at(40) }, { id: id(), createdAt: at(35), decidedAt: at(55) }],
  };
}

test("decisions count once, only inside the run, including open and cancelled requests", () => {
  const data = fixture(id());
  data.approvalTimes!.push(
    { id: id(), createdAt: at(-3), decidedAt: at(2) },
    { id: id(), createdAt: at(65), decidedAt: null },
  );
  expect(elapsedTimes(data, start + 70_000)).toEqual({ total: 70_000, waiting: 52_000, active: 18_000 });
  data.run.endedAt = at(75);
  expect(elapsedTimes(data, start + 90_000)).toEqual({ total: 75_000, waiting: 57_000, active: 18_000 });
  delete data.approvalTimes;
  expect(elapsedTimes(data, start + 90_000)?.active).toBeNull();
  data.run.startedAt = null;
  expect(elapsedTimes(data, start + 90_000)).toBeNull();
});

test("parallel calls use actual execution intervals, separate research rounds and known cache data", () => {
  const { run, toolCalls } = fixture(id());
  const [delegate, first, search, last] = toolCalls;
  const m = runMetrics([
    ...run.timings!, timing("memory", 400),
    { ...timing("research", 26, 2), cachedIn: null },
    { ...timing("read", 70), cachedIn: 2000 },
  ], [
    { ...last!, createdAt: at(1) }, // Earlier request, execution begins at 5 when first finishes.
    first!, search!, { ...delegate!, id: id(), createdAt: at(23), finishedAt: at(28) }, delegate!,
    { ...first!, id: id(), outcome: "denied", durationMs: null },
    { ...first!, id: id(), outcome: "error", durationMs: null },
    { ...first!, id: id(), connectorId: id() },
  ]);
  expect(m).toMatchObject({
    peak: 2, webOk: 3, refused: 1, webErrors: 1, aiCalls: 6, inputWithCacheData: 5000, cached: 4000, readInput: 250,
  });
  expect(m.rows.find((row) => row.label === "Sidinläsning")).toMatchObject({ count: 4, ms: 3000 });
  expect(m.research).toHaveLength(3);
  expect(m.research[0]).toMatchObject({ calls: 2, ms: 8000 });
});

// All activity and events below are local fixtures. There is no model request or real web lookup.
async function openChat(page: Page, streaming = false) {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Reportern");
  const data = fixture(bot.id);
  const { run } = data;
  const question = {
    id: run.triggerMessageId, threadId: run.threadId, runId: run.id, senderType: "user", kind: "chat",
    text: "Kan du kolla vad kommunen beslutade om de nya bostäderna?", status: "complete",
    createdAt: at(0), updatedAt: at(0), files: [], replyToId: null, feedback: null,
  };
  const reply = {
    ...question, id: id(), senderType: "bot", senderBotId: bot.id, status: "streaming",
    text: "Kommunen godkände planen", createdAt: at(65), updatedAt: at(65),
  };
  let requests = 0;
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket("**/ws", (ws) => { socket = ws; });
  await page.route(`**/api/bots/${bot.id}/runs?*`, (route) => route.fulfill({ json: { runs: [run] } }));
  await page.route(`**/api/bots/${bot.id}/messages?*`, (route) => route.fulfill({ json: {
    messages: streaming ? [question, reply] : [question], runs: [run], toolCalls: data.toolCalls,
    approvals: [], nextBefore: null, nextAfter: null,
  } }));
  await page.route(`**/api/runs/${run.id}`, (route) => {
    requests++;
    return route.fulfill({ json: data });
  });
  await page.goto(`/bot/${bot.id}`);
  const chat = page.getByTestId("transcript");
  const menu = chat.getByRole("button", { name: "Fler val för uppdraget" });
  await expect(menu).toHaveCount(1);
  await expect(chat.getByTestId("tool-row")).toHaveCount(0);
  await expect(chat).not.toContainText(/AI-anrop|Tidsfördelning|Steg på vägen/);
  await expect(chat).not.toContainText(progress);
  await expect(page.getByTestId("chat-header")).not.toContainText(progress);
  expect(requests).toBe(0);
  return {
    chat, menu, run,
    finish() {
      run.status = "completed";
      run.statusLine = null;
      run.endedAt = run.updatedAt = at(90);
      socket!.send(JSON.stringify({ type: "message.completed", botId: bot.id, message: {
        ...reply, text: reply.text + " för 35 nya bostäder.", status: "complete", updatedAt: at(90),
      } }));
      socket!.send(JSON.stringify({ type: "run.updated", botId: bot.id, run: { ...run, timings: null } }));
    },
  };
}

test("hover opens live info, which follows the answer without filling the transcript", async ({ page }) => {
  const { chat, menu, run, finish } = await openChat(page);
  await page.mouse.move(0, 0);
  await expect(menu).toHaveCSS("opacity", "0");
  await chat.getByTestId("typing-bubble").hover();
  await expect(menu).toHaveCSS("opacity", "1");
  if (shots) await page.screenshot({ path: `${shots}/prestanda-chatt.png`, animations: "disabled" });
  await menu.click();
  await page.getByRole("menuitem", { name: "Visa info" }).click();
  const info = page.getByTestId("run-info");
  await expect(info).toHaveAttribute("data-run-id", run.id);
  await expect(info.getByTestId("run-current-activity")).toHaveText(progress);
  await expect(chat).not.toContainText(progress);
  await expect(info.getByTestId("run-performance")).toContainText("Tid hittills");
  await expect(info.getByTestId("run-metrics")).not.toHaveAttribute("open");
  finish();
  await expect(info.getByTestId("run-info-duration")).toHaveText("1 min 30 s");
  await expect(info.getByTestId("run-current-activity")).toHaveCount(0);
  await expect(info.getByTestId("run-wait")).toHaveText("45 s · 50 %");
  await expect(info.getByTestId("run-active-time")).toHaveText("45 s");
  await expect(info.getByTestId("run-performance")).toContainText("Upp till 2 samtidigt");
  await expect(info.getByTestId("run-tokens")).toContainText("75 %");
  await expect(info.getByTestId("research-parts")).toContainText("8 s");
  if (shots) await page.screenshot({ path: `${shots}/prestanda-info.png`, animations: "disabled" });
  await info.getByTestId("run-metrics").locator("summary").click();
  await expect(info.getByTestId("run-metrics").getByText("Sidinläsning")).toBeVisible();
  await closeRunInfo(page);
  await expect(runAnswers(chat)).toContainText("35 nya bostäder");
  await expect(chat.getByTestId("tool-row")).toHaveCount(0);
  await expect(chat.getByTestId("run-performance")).toHaveCount(0);
  const reopened = await openRunInfo(page, runAnswers(chat));
  await expect(reopened.getByTestId("run-wait")).toHaveText("45 s · 50 %");
});

test.describe("phone", () => {
  test.use(PHONE);
  test("streaming reply offers a touch menu with no hover", async ({ page }) => {
    const { menu, chat } = await openChat(page, true);
    await expect(chat.getByTestId("bot-message")).toHaveAttribute("data-status", "streaming");
    await expect(menu).toHaveCSS("opacity", "1");
    await menu.tap();
    await page.getByRole("menuitem", { name: "Visa info" }).tap();
    await expect(page.getByTestId("run-current-activity")).toHaveText(progress);
    await expect(chat).not.toContainText(progress);
    const card = page.getByTestId("run-performance");
    await expect(card).toContainText("Tid hittills");
    expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    if (shots) await page.screenshot({ path: `${shots}/prestanda-mobil.png`, animations: "disabled" });
  });
});
