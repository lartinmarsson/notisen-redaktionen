import { expect, test, type Page } from "@playwright/test";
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

const deskReplies = [
  "Jag testar kopplingen till Desk igen.",
  "Jag kollar om kontakten med Desk är tillbaka.",
  "Jag gör ett nytt försök med Desk.",
];
const mailReplies = [
  "Jag kollar vilka mejl som väntar på svar.",
  "Jag går igenom inkorgen och letar efter obesvarade mejl.",
  "Jag ser efter om något mejl är obesvarat.",
];

async function openAcknowledgementChat(page: Page, withMailQuestion = false) {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Arbetsstatus");
  const questionId = crypto.randomUUID();
  const run = {
    id: crypto.randomUUID(), botId: bot.id, groupId: null, trigger: "message", steps: 0,
    status: "running", statusLine: "Tänker …", waitingForExchangeId: null, triggerMessageId: crypto.randomUUID(),
  };
  // Only serve a local transcript. No message is sent and no inbox is accessed.
  const now = new Date().toISOString();
  const message = {
    threadId: crypto.randomUUID(), senderType: "user", kind: "chat", status: "complete", files: [],
    createdAt: now, updatedAt: now, replyToId: null, feedback: null, runId: run.id,
  };
  const messages = [{ ...message, id: run.triggerMessageId, text: "kolla nu igen koppling till desk" }];
  if (withMailQuestion) messages.unshift({
    ...message, id: questionId, text: "har det kommit in några mail på redaktion@example.test som är obesvarade",
  });
  await page.route(`**/api/bots/${bot.id}/runs?*`, (route) => route.fulfill({ json: { runs: [run] } }));
  await page.route(`**/api/bots/${bot.id}/messages?*`, (route) => route.fulfill({
    json: { messages, runs: [run], toolCalls: [], approvals: [], nextBefore: null, nextAfter: null },
  }));
  await page.goto(`/bot/${bot.id}`);
  const label = page.getByTestId("typing-label");
  await expect(page.getByTestId("user-message")).toHaveCount(messages.length);
  await expect(label).toContainText("Desk");
  const first = await label.innerText();
  expect(deskReplies).toContain(first);
  return { label, first, run, messages, questionId };
}

test("DM acknowledgements follow the question, keeping tool activity out of the conversation", async ({ page }) => {
  const { label, first, run, questionId } = await openAcknowledgementChat(page, true);
  run.steps = 2;
  await page.reload();
  await expect(page.getByTestId("user-message")).toHaveCount(2);
  await expect(label).toHaveText(first);
  // The earlier question triggered this run, even though a later instruction is visible.
  run.triggerMessageId = questionId;
  await page.reload();
  await expect(label).toContainText("mejl");
  expect(mailReplies).toContain(await label.innerText());
  await expect(page.getByTestId("bot-message")).toHaveCount(0);
  run.statusLine = "Hämtar sidan …";
  await page.reload();
  await expect(label).toContainText("mejl");
  await expect(page.getByTestId("status-line")).toHaveText("Arbetar");
  await expect(page.getByTestId("transcript")).not.toContainText("Hämtar sidan");
  run.status = "queued";
  run.statusLine = "I kö";
  await page.reload();
  await expect(label).toHaveText("I kö");
  run.status = "waiting_approval";
  run.statusLine = "Väntar på ditt godkännande";
  await page.reload();
  await expect(page.getByTestId("status-line")).toContainText("godkännande");
  await expect(label).toHaveCount(0);
});

test("repeating the same Desk question in the same chat gets a different acknowledgement", async ({ page }) => {
  const { label, first, run, messages } = await openAcknowledgementChat(page);
  const original = messages[0]!;
  const later = new Date(Date.parse(original.createdAt) + 1000).toISOString();
  run.id = crypto.randomUUID();
  run.triggerMessageId = crypto.randomUUID();
  messages.push({ ...original, id: run.triggerMessageId, runId: run.id, createdAt: later, updatedAt: later });
  await page.reload();
  await expect(page.getByTestId("user-message").filter({ hasText: original.text })).toHaveCount(2);
  await expect(label).toContainText("Desk");
  const second = await label.innerText();
  expect(deskReplies).toContain(second);
  expect(second).not.toBe(first);
  await expect(page.getByTestId("bot-message")).toHaveCount(0);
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
