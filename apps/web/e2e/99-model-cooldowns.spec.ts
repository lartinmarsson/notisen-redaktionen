import { expect, test } from "@playwright/test";
import { openSettings, signIn } from "./helpers";
import { apiBot } from "./collab-helpers";

test("Usage lets the owner opt in one eligible bot, persists the choice and keeps locked bots disabled", async ({ page }) => {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Kvotval");
  const locked = await apiBot(page.request, "Modellås");
  const { bots } = await (await page.request.get("/api/bots")).json();
  for (const b of bots) {
    if (b.id !== bot.id && b.id !== locked.id) continue;
    b.modelId = "gpt";
    b.standardFallbackModelId = "claude";
    b.lockedModelId = b.id === locked.id ? "gpt" : null;
    b.lockedTier = null;
  }
  const common = { enabled: true, purpose: "chat", providerName: "CLIProxy", providerId: "mock" };
  const models = [
    { ...common, id: "gpt", name: "gpt-5", displayName: "GPT", vendor: "OpenAI" },
    { ...common, id: "claude", name: "claude-sonnet-4", displayName: "Claude", vendor: "Anthropic" },
  ];
  await page.route("**/api/bots", route => route.fulfill({ json: { bots } }));
  await page.route("**/api/admin/models", route => route.fulfill({ json: { models } }));
  const open = async () => {
    await page.reload();
    await page.getByTestId("account-menu").click();
    await page.getByRole("menuitem", { name: "Usage", exact: true }).click();
    const dialog = page.getByTestId("settings-dialog");
    await dialog.getByText("Automatisk kvotstyrning per bot").click();
    await expect(dialog.getByRole("checkbox", { name: new RegExp(locked.name) })).toBeDisabled();
    return dialog.getByRole("checkbox", { name: bot.name, exact: true });
  };
  const checkbox = await open();
  await expect(checkbox).not.toBeChecked();
  await checkbox.click();
  await expect(checkbox).toBeChecked();
  const saved = await open();
  await expect(saved).toBeChecked();
  await saved.click();
  await expect(saved).not.toBeChecked();
});

test("admin shows only current model cooldowns and polls only in the foreground every 30 seconds", async ({ page }) => {
  await page.clock.install();
  await signIn(page, "Martin");
  const models = ["Kort", "Lång", "Utgången"].map((displayName, index) => ({
    id: "model-" + index, name: "gpt-" + index, displayName, providerId: "mock", providerName: "CLIProxy",
    enabled: true, purpose: "chat", vendor: "OpenAI",
  }));
  await page.route("**/api/admin/models", route => route.fulfill({ json: { models } }));
  let requests = 0;
  const now = await page.evaluate(() => Date.now());
  const until = (ms: number) => new Date(now + ms).toISOString();
  await page.route("**/api/admin/model-cooldowns", route => {
    requests++;
    return route.fulfill({ json: { cooldowns: requests < 3 ? [
      { modelId: "model-1", until: until(requests === 1 ? 180_000 : 240_000) },
      { modelId: "model-0", until: until(20_000) },
      { modelId: "model-2", until: until(-1) },
      { modelId: "deleted-model", until: until(180_000) },
    ] : [] } });
  });
  const dialog = await openSettings(page, "general");
  expect(requests).toBe(0);
  const status = dialog.getByTestId("model-cooldowns");
  await dialog.getByTestId("settings-nav-admin").click();
  await expect(status.getByRole("listitem")).toHaveCount(2);
  await expect(dialog.getByRole("region", { name: "Delad kvot hos CLIProxy" })).toHaveCount(0);
  await expect(status.getByRole("listitem").first()).toContainText("Kort");
  await expect(status.locator("time").first()).toHaveAttribute("datetime", until(20_000));
  await expect(status).toContainText("modellås");
  await dialog.getByTestId("settings-nav-general").click();
  await dialog.getByTestId("settings-nav-admin").click();
  await page.clock.fastForward(22_000);
  await expect(status.getByRole("listitem")).toHaveCount(1);
  await expect(status).toContainText("Lång");
  expect(requests).toBe(1);

  const hide = (hidden: boolean) => page.evaluate((value) => {
    Object.defineProperty(document, "hidden", { configurable: true, value });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: value ? "hidden" : "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
  await hide(true);
  await expect(status).toHaveCount(0);
  await page.clock.fastForward(45_000);
  expect(requests).toBe(1);
  await hide(false);
  await expect(status.locator("time")).toHaveAttribute("datetime", until(240_000));
  expect(requests).toBe(2);
  await page.clock.fastForward(31_000);
  await expect(status).toHaveCount(0);
  expect(requests).toBe(3);
  await dialog.getByTestId("settings-nav-general").click();
  await page.clock.fastForward(45_000);
  expect(requests).toBe(3);
});

test("Usage shows anonymous CLIProxy quota separately and retires reset or stale readings", async ({ page }) => {
  await page.clock.install();
  await signIn(page, "Martin");
  const dialog = await openSettings(page, "general");
  const now = await page.evaluate(() => Date.now());
  const at = (ms: number) => new Date(now + ms).toISOString();
  const quota = {
    measuredAt: at(-39 * 60_000 - 10_000),
    accounts: [
      { provider: "codex", slot: 1, fiveHour: { remaining: 0, resetAt: at(20_000) }, week: { remaining: 72.5, resetAt: null } },
      { provider: "claude", slot: 1, fiveHour: null, week: { remaining: 8, resetAt: at(86_400_000) } },
      { provider: "claude", slot: 2, fiveHour: { remaining: 100, resetAt: null }, week: null },
    ],
  };
  await page.route("**/api/admin/model-cooldowns", route => route.fulfill({ json: { cooldowns: [], quota } }));
  await page.route(/\/api\/admin\/usage\?/, route => route.fulfill({ json: { days: 1, since: at(0), bots: [] } }));
  await dialog.getByTestId("settings-nav-usage").click();
  const panel = dialog.getByRole("region", { name: "Delad kvot hos CLIProxy" });
  await expect(panel.locator("time").first()).toHaveAttribute("datetime", quota.measuredAt);
  await expect(dialog.getByTestId("model-cooldowns")).toHaveCount(0);
  const codex = panel.getByRole("row", { name: /Codex 1/ }).getByRole("cell");
  await expect(codex.first()).toContainText("0 %");
  await expect(codex.first().locator("time")).toHaveAttribute("datetime", at(20_000));
  await expect(codex.last()).toContainText("72,5 %");
  await expect(codex.last().locator("time")).toHaveCount(0);
  await expect(panel.getByRole("row", { name: /Claude 1/ })).toContainText("Okänt");
  await expect(panel.getByRole("row", { name: /Claude 2/ })).toContainText("100 %");
  await page.clock.fastForward(22_000);
  await expect(codex.first()).toHaveText("Inväntar ny mätning");
  await expect(codex.last()).toContainText("72,5 %");
  await page.clock.fastForward(31_000);
  await expect(panel).toContainText("minst 40 minuter gammal");
  await expect(panel.getByRole("table")).toHaveCount(0);
  await expect(panel).not.toContainText("%");
});

test("Usage opens from the admin menu and deep link, ranks bots and switches periods without implying spend", async ({ page }) => {
  await signIn(page, "Martin");
  const quotas = { measuredAt: new Date().toISOString(), accounts: [
    { provider: "codex", slot: 1, fiveHour: { remaining: 87, resetAt: null }, week: null },
    { provider: "codex", slot: 2, fiveHour: { remaining: 91, resetAt: null }, week: null },
  ] };
  await page.route("**/api/admin/model-cooldowns", route => route.fulfill({ json: { cooldowns: [], quota: quotas } }));
  const calls: number[] = [];
  await page.route(/\/api\/admin\/usage\?/, route => {
    const days = Number(new URL(route.request().url()).searchParams.get("days"));
    calls.push(days);
    const bots = [
      { botId: "a", name: "Korrektur", runs: 9, tokensIn: 21, tokensOut: 8, costUsd: 99.95, fallbacks: 1 },
      { botId: "b", name: "Nyhetsbevakaren", runs: 3, tokensIn: 700, tokensOut: 200, costUsd: 0, fallbacks: 2 },
    ];
    return route.fulfill({ json: { days, since: new Date().toISOString(), bots: days === 1 ? bots : days === 7 ? [bots[0]] : [] } });
  });
  await page.getByTestId("account-menu").click();
  await page.getByRole("menuitem", { name: "Usage", exact: true }).click();
  const dialog = page.getByTestId("settings-dialog");
  const usage = dialog.getByTestId("usage-section");
  await expect(dialog.getByTestId("settings-nav-usage")).toHaveAttribute("aria-current", "page");
  await expect(usage.getByRole("row", { name: /Codex 2/ })).toBeVisible();
  const totals = usage.getByTestId("usage-totals");
  await expect(totals.locator("dd")).toHaveText(["929", /721 in\s*208 ut/, "12", "3"]);
  const bots = usage.getByTestId("usage-bot");
  await expect(bots.first()).toContainText("Nyhetsbevakaren");
  await expect(bots.first()).toContainText("900 tokens");
  await expect(bots.first()).toContainText("3 körningar · 2 reservbyten");
  await expect(usage).not.toContainText(/USD|\$|99[.,]95/);
  for (const width of [1440, 640, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await usage.evaluate(n => n.scrollWidth <= n.clientWidth)).toBe(true);
  }
  await usage.getByRole("radio", { name: "7 dagar" }).click();
  await expect(bots).toHaveCount(1);
  await expect(bots.first()).toContainText("Korrektur");
  await page.keyboard.press("ArrowRight");
  await expect(usage.getByText(/Inga körningar/)).toBeVisible();
  expect(calls).toEqual([1, 7, 30]);
  await usage.getByRole("button", { name: /Gemensam reserv för GPT/ }).click();
  await expect(dialog.getByTestId("default-fallback-model")).toBeVisible();
  await expect(dialog.getByRole("region", { name: "Delad kvot hos CLIProxy" })).toHaveCount(0);
  await page.goto("/?installningar=usage");
  await expect(usage).toBeVisible();
  await expect(dialog.getByTestId("settings-nav-usage")).toBeInViewport({ ratio: 1 });
});

test("members cannot open Usage through the account menu, settings or a deep link", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", req => {
    if (/\/api\/admin\/(usage|model-cooldowns)\b/.test(req.url())) requests.push(req.url());
  });
  await signIn(page, "Fredrik");
  await page.getByTestId("account-menu").click();
  await expect(page.getByRole("menuitem", { name: "Usage", exact: true })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Inställningar" }).click();
  const dialog = page.getByTestId("settings-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("settings-nav-usage")).toHaveCount(0);
  await page.goto("/?installningar=usage");
  await expect(dialog.getByTestId("settings-nav-general")).toHaveAttribute("aria-current", "page");
  await expect(dialog.getByTestId("usage-section")).toHaveCount(0);
  expect(requests).toEqual([]);
});
