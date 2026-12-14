import { expect, test } from "@playwright/test";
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

test("the first status acknowledges work only while a DM has actually started", async ({ page }) => {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Arbetsstatus");
  const run = {
    id: crypto.randomUUID(), botId: bot.id, groupId: null, trigger: "message", steps: 0,
    status: "running", statusLine: "Tänker …", waitingForExchangeId: null,
  };
  await page.route(`**/api/bots/${bot.id}/runs?*`, (route) => route.fulfill({ json: { runs: [run] } }));
  await page.goto(`/bot/${bot.id}`);
  const label = page.getByTestId("typing-label");
  await expect(label).toHaveText("Jag kollar på det direkt.");
  run.statusLine = "Hämtar sidan …";
  await page.reload();
  await expect(label).toHaveText("Hämtar sidan …");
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
