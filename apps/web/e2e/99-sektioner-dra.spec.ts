import { expect, test, type Locator, type Page } from "@playwright/test";
import { apiBot } from "./collab-helpers";
import { PHONE, signIn, unique } from "./helpers";

const shots = process.env.SHOTS_DIR;
const row = (area: Locator, name: string) => area.locator(`[data-testid="bot-row"][data-bot-name="${name}"]`);
const link = (area: Locator, name: string) => row(area, name).locator("a[data-bot-link]");
const heading = (area: Locator) => area.getByTestId("bot-section-toggle");
const active = (page: Page) => page.locator('[data-drop-active="true"]');
const sections = new WeakMap<Page, string[]>();

test.afterEach(async ({ page }) => {
  for (const id of sections.get(page) ?? []) await page.request.delete(`/api/bot-sections/${id}`);
});

async function setup(page: Page) {
  await signIn(page, "Martin");
  const reporter = await apiBot(page.request, "Reportern");
  const editor = await apiBot(page.request, "Redaktören");
  const ids: string[] = [];
  sections.set(page, ids);
  // The phone layout mounts a drawer alongside a hidden desktop sidebar.
  const nav = page.getByRole("navigation", { name: "Bots", exact: true });
  async function createSection(title: string) {
    const name = unique(title);
    const res = await page.request.post("/api/bot-sections", { data: { name } });
    expect(res.status()).toBe(201);
    const { section } = await res.json();
    ids.push(section.id);
    return { id: section.id as string, area: nav.locator(`[data-testid="bot-section"][data-section-name="${name}"]`) };
  }
  const first = await createSection("Redaktionen");
  const second = await createSection("Lokalt");

  // Keep the entire gesture in view even after a suite that left dozens of bots in this account.
  // Read actual hub state on every reload and let the normal PATCH and live events do the moving.
  await page.route("**/api/bots", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const res = await route.fetch();
    const { bots } = await res.json();
    return route.fulfill({ json: { bots: bots.filter((b: { id: string }) => b.id === editor.id || b.id === reporter.id) } });
  });
  await page.route("**/api/bot-sections", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const res = await route.fetch();
    const { sections } = await res.json();
    return route.fulfill({ json: { sections: sections.filter((s: { id: string }) => ids.includes(s.id)) } });
  });
  await page.goto(`/bot/${editor.id}`);
  await expect(page.getByTestId("chat-title")).toHaveText(editor.name);
  return { reporter, editor, first, second, mine: nav.getByTestId("unsectioned-bots") };
}

// A row moves optimistically. Wait for the round-trip before reloading or dragging that bot again.
async function saved(page: Page, id: string, action: () => Promise<void>) {
  const [res] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/api/bots/" + id) && r.request().method() === "PATCH", { timeout: 8000 }),
    action(),
  ]);
  expect(res.ok()).toBe(true);
  await res.finished();
}

async function center(locator: Locator) {
  await expect(locator).toBeInViewport({ ratio: 1 });
  const box = (await locator.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test("drag into empty and collapsed sections, across rows, and back without navigating", async ({ page }) => {
  const { reporter, editor, first, second, mine } = await setup(page);
  const title = page.getByTestId("chat-title");
  const draft = page.getByTestId("composer-input");
  await draft.fill("Mitt utkast");
  const writes: unknown[] = [];
  page.on("request", (req) => {
    if (req.method() === "PATCH" && /\/api\/bots\/[^/]+$/.test(req.url())) writes.push(req.postDataJSON());
  });

  await saved(page, reporter.id, () => link(mine, reporter.name).dragTo(first.area.getByTestId("bot-section-empty")));
  await expect(link(first.area, reporter.name)).toBeVisible();
  await expect(row(mine, reporter.name)).toHaveCount(0);
  await expect(active(page)).toHaveCount(0);

  await heading(second.area).click();
  await expect(heading(second.area)).toHaveAttribute("aria-expanded", "false");
  await saved(page, reporter.id, () => link(first.area, reporter.name).dragTo(heading(second.area)));
  await expect(heading(second.area)).toHaveAttribute("aria-expanded", "true");
  await expect(row(second.area, reporter.name)).toBeVisible();

  // Pause one native gesture over the heading to verify highlighting, before releasing the active bot.
  const source = link(mine, editor.name);
  const target = await center(heading(first.area));
  await source.hover();
  await page.mouse.down();
  try {
    await page.mouse.move(target.x, target.y, { steps: 12 });
    await page.mouse.move(target.x + 1, target.y);
    await expect(first.area).toHaveAttribute("data-drop-active", "true");
    await expect(active(page)).toHaveCount(1);
    if (shots) await page.screenshot({ path: `${shots}/sektioner-dra.png`, animations: "disabled" });
  } finally {
    await saved(page, editor.id, () => page.mouse.up());
  }
  await expect(link(first.area, editor.name)).toHaveAttribute("aria-current", "page");
  await expect(active(page)).toHaveCount(0);

  // The target bot is a link of its own. Dropping there must move into its section, not navigate.
  await saved(page, editor.id, () => link(first.area, editor.name).dragTo(link(second.area, reporter.name)));
  await expect(link(second.area, editor.name)).toHaveAttribute("aria-current", "page");
  await expect(first.area.getByTestId("bot-section-empty")).toBeVisible();
  await expect(title).toHaveText(editor.name);
  await expect(draft).toHaveValue("Mitt utkast");
  await expect.poll(() => writes).toEqual([
    { sectionId: first.id }, { sectionId: second.id }, { sectionId: first.id }, { sectionId: second.id },
  ]);

  await page.reload();
  await expect(row(second.area, reporter.name)).toBeVisible();
  await expect(link(second.area, editor.name)).toHaveAttribute("aria-current", "page");
  // The empty drop target is only shown while dragging a bot out of a section.
  await expect(mine).toBeHidden();
  const start = await center(link(second.area, editor.name));
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x, start.y - 16, { steps: 3 });
  await expect(mine).toBeVisible();
  const top = await center(mine);
  await page.mouse.move(top.x, top.y, { steps: 8 });
  await saved(page, editor.id, () => page.mouse.up());
  await expect(link(mine, editor.name)).toHaveAttribute("aria-current", "page");
  await expect.poll(() => writes.at(-1)).toEqual({ sectionId: null });
  await page.reload();
  await expect(title).toHaveText(editor.name);
  await expect(link(mine, editor.name)).toHaveAttribute("aria-current", "page");
  await expect(row(second.area, reporter.name)).toBeVisible();
});

test("same-section and foreign drops do nothing, a rejected move leaves the bot in place", async ({ page }) => {
  const { reporter, first, second, mine } = await setup(page);
  await saved(page, reporter.id, () => link(mine, reporter.name).dragTo(heading(first.area)));
  const source = link(first.area, reporter.name);
  await expect(source).toBeVisible();
  const attempts: unknown[] = [];
  const error = "Sektionen går inte att använda just nu.";
  await page.route(`**/api/bots/${reporter.id}`, (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
    attempts.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: { error: { code: "conflict", message: error } } });
  });
  await source.dragTo(heading(first.area));
  const dataTransfer = await page.evaluateHandle((id) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", id);
    return dt;
  }, reporter.id);
  for (const event of ["dragenter", "dragover", "drop"]) {
    await heading(second.area).dispatchEvent(event, { dataTransfer });
    await expect(active(page)).toHaveCount(0);
  }
  await dataTransfer.dispose();
  expect(attempts).toEqual([]);
  await source.dragTo(heading(second.area));
  await expect(page.getByRole("alert").filter({ hasText: error })).toBeVisible();
  expect(attempts).toEqual([{ sectionId: second.id }]);
  await expect(source).toBeVisible();
  await expect(second.area.getByTestId("bot-section-empty")).toBeVisible();
  await expect(active(page)).toHaveCount(0);
});

test.describe("phone", () => {
  test.use(PHONE);
  test("drag the avatar by touch, then tap the name to open the chat", async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "CDP touch events require Chromium");
    const { editor, reporter, first, mine } = await setup(page);
    await page.getByTestId("open-sidebar").tap();
    const handle = row(mine, reporter.name).getByTestId("bot-drag-handle");
    await handle.tap({ trial: true }); // wait for the drawer animation before reading touch coordinates
    const from = await center(handle);
    const to = await center(first.area.getByTestId("bot-section-empty"));
    const session = await page.context().newCDPSession(page);
    try {
      await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
      for (let i = 1; i <= 10; i++) {
        const x = from.x + (to.x - from.x) * i / 10;
        const y = from.y + (to.y - from.y) * i / 10;
        await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y }] });
      }
      await expect(first.area).toHaveAttribute("data-drop-active", "true");
      if (shots) await page.screenshot({ path: `${shots}/sektioner-dra-mobil.png`, animations: "disabled" });
      await saved(page, reporter.id, async () => {
        await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      });
    } finally {
      await session.detach();
    }
    await expect(active(page)).toHaveCount(0);
    await expect(row(first.area, reporter.name)).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/bot/${editor.id}$`));
    await row(first.area, reporter.name).getByText(reporter.name, { exact: true }).tap();
    await expect(page.getByTestId("chat-title")).toHaveText(reporter.name);
  });
});
