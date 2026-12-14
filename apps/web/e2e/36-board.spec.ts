import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { apiBot, idle } from "./collab-helpers";
import { addToolModel, createBotOnModel } from "./connector-helpers";
import { startFakeOpenAI } from "./fake-openai";
import { closeRunInfo, lastBotMessage, newSignedInPage, openBotSettings, openSteps, openToolSection, send, signIn, unique } from "./helpers";

test.setTimeout(120_000);

type PostInput = { title: string; body?: string; area?: string; kind?: "finding" | "question" };

async function apiPost(request: APIRequestContext, input: PostInput): Promise<string> {
  const res = await request.post("/api/board", { data: input });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { post: { id: string } }).post.id;
}

function boardRow(page: Page, title: string) {
  return page.getByTestId("board-list").getByTestId("board-post").filter({ hasText: title });
}

/** S-10: a bot puts up a post; it appears for another person without a reload. */
test("a bot posts on the board and it appears live for a colleague", async ({ browser }) => {
  const martin = await newSignedInPage(browser, "Martin");
  const fredrik = await newSignedInPage(browser, "Fredrik");
  try {
    const bot = await apiBot(martin.page.request, "Bevakaren");
    await fredrik.page.getByTestId("board-link").click();
    await expect(fredrik.page).toHaveURL(/\/anslagstavla$/);
    await expect(fredrik.page.getByTestId("board-page")).toBeVisible();

    const title = unique("Kaffemaskinen är trasig");
    await martin.page.goto(`/bot/${bot.id}`);
    await send(martin.page, `anslå ${title}: Någon behöver ringa servicefirman.`);
    await idle(martin.page);
    const steps = await openSteps(martin.page);
    const tool = steps.locator('[data-testid="tool-row"][data-tool="board_post"]');
    await expect(tool.getByTestId("tool-row-name")).toHaveText("Sätt upp på anslagstavlan");
    await closeRunInfo(martin.page);

    const row = boardRow(fredrik.page, title);
    await expect(row).toBeVisible({ timeout: 15_000 });
    await expect(row.getByTestId("board-author")).toHaveText(`${bot.name} (Martins bot)`);
    await expect(row.getByTestId("board-author")).toHaveAttribute("data-actor-type", "bot");
    await expect(row.getByTestId("board-status")).toHaveText("Öppen");
    await expect(row.getByTestId("board-kind")).toHaveText("Fynd");

    // The board tools have Swedish names in the tools tab.
    const panel = await openBotSettings(martin.page, "Verktyg och appar");
    await openToolSection(panel.getByTestId("builtin-tools"));
    await expect(panel.locator('[data-testid="tool-item"][data-tool="board_read"]')).toContainText("Läs anslagstavlan");
    await expect(panel.locator('[data-testid="tool-item"][data-tool="board_done"]')).toContainText("Markera ett inlägg som klart");
  } finally {
    await martin.context.close();
    await fredrik.context.close();
  }
});

test("a person puts up a post, comments, gives it to their bot and lands in the bot's thread", async ({ page }) => {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Tavelboten");
  const title = unique("Ny prislista");
  await page.goto("/anslagstavla");
  await page.getByTestId("new-board-post").click();
  const form = page.getByTestId("new-post-form");
  await form.getByRole("radio", { name: "Fråga" }).click();
  await form.getByLabel("Rubrik").fill(title);
  await form.getByLabel("Text").fill("Vem har den senaste prislistan?");
  await form.getByLabel("Område").fill("Sälj");
  await form.getByRole("button", { name: "Sätt upp" }).click();

  await expect(page).toHaveURL(/\/anslagstavla\/[0-9a-f-]{36}$/);
  const view = page.getByTestId("board-post-view");
  await expect(view.getByTestId("board-post-heading")).toHaveText(title);
  await expect(view.getByTestId("board-kind")).toHaveText("Fråga");
  await expect(view.getByTestId("board-area")).toHaveText("Sälj");
  await expect(view.getByTestId("board-author")).toHaveText("du");

  // A comment.
  await page.getByLabel("Skriv en kommentar").fill("Jag tror att Fredrik har den.");
  await page.getByRole("button", { name: "Kommentera" }).click();
  await expect(page.getByTestId("board-comment")).toHaveCount(1);
  await expect(page.getByTestId("board-comment-text")).toHaveText("Jag tror att Fredrik har den.");

  // Give it to one of my bots: it becomes taken by the bot, and the link leads to its thread.
  await page.getByTestId("board-assign").click();
  await page.getByTestId("board-assign-form").getByRole("combobox").selectOption({ label: bot.name });
  await page.getByRole("button", { name: "Ge till boten" }).click();
  await expect(view.getByTestId("board-status")).toHaveText("Tagen");
  await expect(view.getByTestId("board-taken-by")).toContainText(`${bot.name} (din bot)`);
  await page.getByTestId("board-assigned-open").click();
  await expect(page).toHaveURL(new RegExp(`/bot/${bot.id}$`));
  const card = page.getByTestId("board-post-message");
  await expect(card.getByTestId("board-post-message-title")).toHaveText(title);
  await expect(lastBotMessage(page)).toContainText(`Jag har fått inlägget "${title}"`, { timeout: 20_000 });
  await card.getByTestId("board-post-message-open").click();
  await expect(page.getByTestId("board-post-heading")).toHaveText(title);
});

test("take a post and mark it done with a result; buttons follow what the hub allows", async ({ browser }) => {
  const fredrik = await newSignedInPage(browser, "Fredrik");
  const kristoffer = await newSignedInPage(browser, "Kristoffer");
  try {
    const title = unique("Fakturan till tryckeriet");
    const id = await apiPost(fredrik.page.request, { title, body: "Den har inte betalats.", kind: "question" });
    const page = kristoffer.page;
    await page.goto(`/anslagstavla/${id}`);
    const view = page.getByTestId("board-post-view");
    // Not the author, not an admin: only take (and give to a bot); no done, no delete.
    await expect(page.getByTestId("board-take")).toBeVisible();
    await expect(page.getByTestId("board-done")).toHaveCount(0);
    await expect(page.getByTestId("board-delete")).toHaveCount(0);

    await page.getByTestId("board-take").click();
    await expect(view.getByTestId("board-status")).toHaveText("Tagen");
    await expect(view.getByTestId("board-taken-by")).toContainText("du");
    await expect(page.getByTestId("board-take")).toHaveCount(0);
    // Whoever took it may mark it done (still not delete).
    await expect(page.getByTestId("board-delete")).toHaveCount(0);
    await page.getByTestId("board-done").click();
    await page.getByTestId("board-done-form").getByLabel("Resultat (valfritt)").fill("Betald i dag.");
    await page.getByTestId("board-done-form").getByRole("button", { name: "Markera som klart" }).click();
    await expect(view.getByTestId("board-status")).toHaveText("Klar");
    await expect(page.getByTestId("board-post-result")).toHaveText("Betald i dag.");

    // The author sees it live.
    await fredrik.page.goto("/anslagstavla");
    await expect(boardRow(fredrik.page, title).getByTestId("board-status")).toHaveText("Klar");
    await expect(boardRow(fredrik.page, title).getByTestId("board-taken-by")).toContainText("Klar av Kristoffer");
  } finally {
    await fredrik.context.close();
    await kristoffer.context.close();
  }
});

test("delete: only the author or an admin; others see it disappear", async ({ browser }) => {
  const fredrik = await newSignedInPage(browser, "Fredrik");
  const kristoffer = await newSignedInPage(browser, "Kristoffer");
  const martin = await newSignedInPage(browser, "Martin");
  try {
    const title = unique("Gammalt inlägg");
    const id = await apiPost(fredrik.page.request, { title });
    await kristoffer.page.goto(`/anslagstavla/${id}`);
    await expect(kristoffer.page.getByTestId("board-post-heading")).toHaveText(title);
    await expect(kristoffer.page.getByTestId("board-delete")).toHaveCount(0);
    expect((await kristoffer.page.request.delete(`/api/board/${id}`)).status()).toBe(403);
    // An admin may.
    await martin.page.goto(`/anslagstavla/${id}`);
    await expect(martin.page.getByTestId("board-delete")).toBeVisible();

    await fredrik.page.goto(`/anslagstavla/${id}`);
    await fredrik.page.getByTestId("board-delete").click();
    await fredrik.page.getByTestId("board-delete-confirm-button").click();
    await expect(fredrik.page).toHaveURL(/\/anslagstavla$/);
    await expect(boardRow(fredrik.page, title)).toHaveCount(0);
    // Kristoffer's open post says it is gone.
    await expect(kristoffer.page.getByTestId("board-post-gone")).toBeVisible({ timeout: 15_000 });
  } finally {
    await fredrik.context.close();
    await kristoffer.context.close();
    await martin.context.close();
  }
});

test("filters: status, type, area and text", async ({ page }) => {
  await signIn(page, "Martin");
  const tag = unique("Filtrera").replace(" ", "");
  const a = await apiPost(page.request, { title: `${tag} fynd ekonomi`, area: "Ekonomi", kind: "finding" });
  await apiPost(page.request, { title: `${tag} fråga sälj`, area: "Sälj", kind: "question" });
  await apiPost(page.request, { title: `${tag} fynd sälj`, area: "Sälj", kind: "finding" });
  expect((await page.request.patch(`/api/board/${a}`, { data: { status: "taken" } })).status()).toBe(200);

  await page.goto("/anslagstavla");
  await page.getByTestId("board-filter-q").fill(tag);
  const rows = page.getByTestId("board-list").getByTestId("board-post");
  await expect(rows).toHaveCount(3);
  await page.getByTestId("board-filter-kind").getByRole("radio", { name: "Frågor" }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(`${tag} fråga sälj`);
  await page.getByTestId("board-filter-kind").getByRole("radio", { name: "Alla typer" }).click();
  await page.getByTestId("board-filter-area").fill("sälj");
  await expect(rows).toHaveCount(2);
  await page.getByTestId("board-filter-area").fill("");
  await page.getByTestId("board-filter-status").getByRole("radio", { name: "Tagna" }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(`${tag} fynd ekonomi`);
  await page.getByTestId("board-filter-status").getByRole("radio", { name: "Klara" }).click();
  await expect(page.getByTestId("board-empty")).toHaveText("Inga inlägg matchar filtret.");
  await page.setViewportSize({ width: 360, height: 720 });
  const title = page.getByRole("heading", { name: "Anslagstavla" });
  expect(await title.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.getByRole("button", { name: "Rensa alla filter" }).click();
  await expect(page.getByTestId("board-filter-q")).toHaveValue("");
  await expect(page.getByTestId("board-filter-status").getByRole("radio", { name: "Alla" })).toHaveAttribute("aria-checked", "true");
  await expect(rows.first()).toBeVisible();
});

/** G-07 on the board: what a bot writes after reading the board (outside content) is marked. */
test("a post and a comment from a tainted task are marked Innehåll utifrån", async ({ page }) => {
  const openai = await startFakeOpenAI();
  try {
    await signIn(page, "Martin");
    const botId = await createBotOnModel(page.request, unique("Läsaren"), await addToolModel(page.request, openai.baseUrl));
    const clean = await apiPost(page.request, { title: unique("Rent inlägg") });
    const title = unique("Efter läsning");
    await page.goto(`/bot/${botId}`);
    await send(page, `anropa board_read {} sedan anropa board_post {"title":"${title}","body":"Skrivet efter att ha läst tavlan."}`);
    await expect(lastBotMessage(page)).toContainText("Verktyget svarade", { timeout: 20_000 });
    await idle(page);
    await send(page, `anropa board_read {} sedan anropa board_comment {"id":"${clean}","text":"En kommentar efter läsning."}`);
    await expect(lastBotMessage(page)).toContainText("Kommentaren är publicerad", { timeout: 20_000 });
    await idle(page);

    await page.goto("/anslagstavla");
    await expect(boardRow(page, title).getByTestId("tainted")).toHaveText("Innehåll utifrån");
    await page.getByTestId("board-filter-q").fill("Rent inlägg");
    await expect(page.getByTestId("board-list").getByTestId("board-post").first().getByTestId("tainted")).toHaveCount(0);

    // The post written by hand is clean; the bot's comment on it is marked.
    await page.goto(`/anslagstavla/${clean}`);
    await expect(page.getByTestId("board-post-view").getByTestId("board-post-heading")).toBeVisible();
    const comment = page.getByTestId("board-comment").filter({ hasText: "En kommentar efter läsning." });
    await expect(comment).toHaveAttribute("data-tainted", "true");
    await expect(comment.getByTestId("tainted")).toHaveText("Innehåll utifrån");
  } finally {
    await openai.close();
  }
});

test("Visa fler loads the next page of posts", async ({ page }) => {
  await signIn(page, "Martin");
  const tag = unique("Sida").replace(" ", "");
  for (let i = 1; i <= 33; i++) await apiPost(page.request, { title: `${tag} nummer ${i}` });
  await page.goto("/anslagstavla");
  // The text filter is debounced: wait for the filtered answer before paging.
  const filtered = page.waitForResponse((r) => r.url().includes("/api/board?") && r.url().includes(`q=${tag}`));
  await page.getByTestId("board-filter-q").fill(tag);
  await filtered;
  const rows = page.getByTestId("board-list").getByTestId("board-post");
  await expect(rows).toHaveCount(30);
  // Newest first: the oldest three are on the next page.
  await expect(rows.first()).toContainText(`${tag} nummer 33`);
  await expect(page.getByTestId("board-list").getByText(`${tag} nummer 1`, { exact: true })).toHaveCount(0);
  await page.getByTestId("board-more").click();
  await expect(rows).toHaveCount(33);
  await expect(rows.last()).toContainText(`${tag} nummer 1`);
  await expect(page.getByTestId("board-more")).toHaveCount(0);
});
