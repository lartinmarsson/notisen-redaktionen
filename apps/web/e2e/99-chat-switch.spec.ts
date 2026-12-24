import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { apiBot } from "./collab-helpers";
import { openBot, sidebarBot, signIn } from "./helpers";

function historyRows(botId: string, count: number) {
  const threadId = randomUUID();
  return Array.from({ length: count }, (_, i) => ({
    id: randomUUID(), threadId, senderType: "bot", senderBotId: botId, runId: null,
    text: `Svar nummer ${i + 1} i historiken`, kind: "chat", status: "complete", files: [],
    createdAt: new Date(Date.now() - (count - i) * 1000).toISOString(),
    replyToId: null as string | null,
  }));
}

test("cached DMs switch locally, reveal older rows before fetching and keep reply targets", async ({ page }) => {
  await signIn(page, "Fredrik");
  const first = await apiBot(page.request, "Historik");
  const second = await apiBot(page.request, "Utkast");
  const rows = historyRows(first.id, 100);
  // Outside the mounted tail, but far enough from the top not to trigger
  // the normal 300px prefetch for the previous network page.
  rows[99]!.replyToId = rows[70]!.id;
  const requests: string[] = [];
  await page.route(url => url.pathname === `/api/bots/${first.id}/messages`, route => {
    const url = new URL(route.request().url());
    requests.push(url.search);
    const before = url.searchParams.get("before");
    return route.fulfill({ json: {
      messages: before ? rows.slice(0, 50) : rows.slice(50), runs: [], toolCalls: [], approvals: [],
      nextBefore: before ? null : rows[50]!.id, nextAfter: null,
    } });
  });
  await page.goto(`/bot/${first.id}`);
  const log = page.getByTestId("transcript");
  const newest = log.locator(`#msg-${rows[99]!.id}`);
  const quoted = log.locator(`#msg-${rows[70]!.id}`);
  await expect(newest).toBeInViewport();
  const routes: string[] = [];
  page.on("request", req => {
    const u = new URL(req.url());
    if (u.pathname.startsWith("/bot/") && (req.isNavigationRequest() || req.headers().rsc)) routes.push(u.pathname);
  });
  const edit = page.getByTestId("composer-input");
  await edit.fill("Första utkastet");
  await openBot(page, second.name);
  await expect(edit).toBeFocused();
  await expect(edit).toHaveValue("");
  await edit.fill("Andra utkastet");
  const reads = requests.length;
  await openBot(page, first.name);
  await expect(edit).toBeFocused();
  await expect(edit).toHaveValue("Första utkastet");
  await expect(newest).toBeInViewport();
  await expect(quoted).toHaveCount(0);
  await newest.getByTestId("reply-quote").click();
  await expect(quoted).toBeInViewport();
  expect(requests).toHaveLength(reads);
  await openBot(page, second.name);
  await openBot(page, first.name);
  await log.evaluate(el => { el.scrollTop = 0; });
  await expect(quoted).toBeAttached();
  await expect.poll(() => log.evaluate(el => el.scrollTop)).toBeGreaterThan(300);
  expect(requests).toHaveLength(reads);
  await log.evaluate(el => { el.scrollTop = 0; });
  await expect(log.locator(`#msg-${rows[0]!.id}`)).toBeAttached();
  expect(requests.filter(q => q.includes("before="))).toHaveLength(1);
  expect(routes).toEqual([]);
  await page.goBack();
  await expect(page.getByTestId("chat-title")).toHaveText(second.name);
  await expect(edit).toHaveValue("Andra utkastet");
  await expect(sidebarBot(page, second.name).getByRole("link")).toHaveAttribute("aria-current", "page");
  await page.goForward();
  await expect(page.getByTestId("chat-title")).toHaveText(first.name);
  await expect(edit).toHaveValue("Första utkastet");
  await expect(page).toHaveURL(new RegExp(`/bot/${first.id}$`));
});

test("an older open decision stays available after a switch, a trip to the inbox and a reload", async ({ page }) => {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Beslut");
  const reportDecision = {
    question: "Hur gör vi med rubriken?",
    options: [{ id: "apply", label: "Ändra rubriken" }, { id: "keep", label: "Låt stå" }],
  };
  const messages = historyRows(bot.id, 50).map((row, i) => i === 4 ? { ...row, reportDecision } : row);
  await page.route(url => url.pathname === `/api/bots/${bot.id}/messages`, route => route.fulfill({
    json: { messages, runs: [], toolCalls: [], approvals: [], nextBefore: null, nextAfter: null },
  }));
  // Leave the original server-rendered bot page through a local switch.
  await page.reload();
  await openBot(page, bot.name);
  const card = page.getByTestId("report-decision");
  await expect(card.getByRole("heading")).toHaveText(reportDecision.question);
  await expect(page.getByTestId("bot-message").last()).toBeInViewport();
  await page.getByTestId("pending-link").click();
  await expect(page.getByTestId("pending-header-count")).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId("chat-title")).toHaveText(bot.name);
  await expect(card.getByRole("button", { name: /Ändra rubriken/ })).toBeEnabled();
  await page.reload();
  await expect(page.getByTestId("chat-title")).toHaveText(bot.name);
  await expect(card.getByRole("heading")).toHaveText(reportDecision.question);
});

test("a failed chat load sends no read receipt and a successful retry sends one", async ({ page }) => {
  await signIn(page, "Fredrik");
  const first = await apiBot(page.request, "Olästa");
  const second = await apiBot(page.request, "Annan");
  await page.goto(`/bot/${second.id}`);
  await expect(page.getByTestId("chat-title")).toHaveText(second.name);
  const res = await page.request.post(`/api/bots/${first.id}/messages`, { data: { text: "Svara med en rad" } });
  expect(res.status()).toBe(201);
  const count = sidebarBot(page, first.name).getByTestId("unread-count");
  await expect(count).toBeVisible();
  let receipts = 0;
  page.on("request", req => {
    if (new URL(req.url()).pathname === `/api/bots/${first.id}/read`) receipts++;
  });
  const messages = (url: URL) => url.pathname === `/api/bots/${first.id}/messages`;
  await page.route(messages, route => route.fulfill({ status: 403, json: {} }));
  await openBot(page, first.name);
  await expect(page.getByTestId("transcript").getByRole("alert")).toBeVisible();
  await openBot(page, second.name);
  await expect(count).toBeVisible();
  expect(receipts).toBe(0);
  await page.unroute(messages);
  await openBot(page, first.name);
  await expect.poll(() => receipts).toBe(1);
  await expect(count).toHaveCount(0);
  await openBot(page, second.name);
  await openBot(page, first.name);
  await expect(page.getByTestId("composer-input")).toBeFocused();
  expect(receipts).toBe(1);
});
