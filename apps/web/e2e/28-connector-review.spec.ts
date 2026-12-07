import { expect, type Page, test } from "@playwright/test";
import { addConnector, adminConnector, connectorName, openConnectorsAdmin } from "./connector-helpers";
import { startFakeMcp } from "./fake-mcp";
import { signIn } from "./helpers";

const row = (page: Page, tool: string) => page.locator(`[data-testid="review-row"][data-tool="${tool}"]`);

/** Bulk: several selected tools of the same class are marked reviewed at once. */
test("bulk review: mark several selected tools reviewed; mixed classes are approved as each row stands", async ({ page }) => {
  // verktyg_01…06: read-only except 03 and 06.
  const mcp = await startFakeMcp({ extraTools: 6 });
  try {
    await signIn(page, "Martin");
    const name = connectorName("Massgranskad");
    await addConnector(page.request, { name, url: mcp.mcpUrl });
    const settings = await openConnectorsAdmin(page);
    const card = adminConnector(page, name);
    await expect(card.getByTestId("unreviewed-count")).toHaveText("9");
    await card.getByTestId("review-tools").click();
    const review = settings.getByTestId("tool-review");

    // A read and a write tool: the button says how many of each, and each keeps the class its row shows.
    await row(page, "verktyg_05").getByRole("checkbox").check();
    await row(page, "verktyg_06").getByRole("checkbox").check();
    await expect(review.getByTestId("bulk-review")).toBeEnabled();
    await expect(review.getByTestId("bulk-review")).toHaveText("Godkänn 2 som de står (1 Läs, 1 Skriv)");
    await row(page, "verktyg_06").getByRole("checkbox").uncheck();

    for (const t of ["verktyg_01", "verktyg_02", "verktyg_04"]) await row(page, t).getByRole("checkbox").check();
    await expect(review.getByTestId("bulk-review")).toHaveText("Markera 4 som godkända (Läs)");
    await review.getByTestId("bulk-review").click();
    for (const t of ["verktyg_01", "verktyg_02", "verktyg_04", "verktyg_05"]) await expect(row(page, t)).toHaveCount(0);
    await expect(card.getByTestId("unreviewed-count")).toHaveText("5");
    await review.getByRole("radio", { name: /^Alla/ }).click();
    for (const t of ["verktyg_01", "verktyg_02", "verktyg_04", "verktyg_05"]) {
      await expect(row(page, t)).toHaveAttribute("data-reviewed", "true");
    }
  } finally {
    await mcp.stop();
  }
});

/** Keyboard only: choose a class, toggle a category and save, and focus moves on to the next tool. */
test("keyboard-only review: class with arrow keys, category with Space, save with Enter, focus moves on", async ({ page }) => {
  const mcp = await startFakeMcp();
  try {
    await signIn(page, "Martin");
    const name = connectorName("Tangentgranskad");
    const { id } = await addConnector(page.request, { name, url: mcp.mcpUrl });
    await openConnectorsAdmin(page);
    await adminConnector(page, name).getByTestId("review-tools").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("tool-review")).toBeVisible();

    /** Presses Tab until the focused element matches `selector` inside the row for `tool`. */
    const tabTo = async (selector: string, tool: string) => {
      for (let i = 0; i < 40; i++) {
        const here = await page.evaluate(
          ({ selector, tool }) => {
            const el = document.activeElement;
            return !!el && el.matches(selector) && !!el.closest(`[data-tool="${tool}"]`);
          },
          { selector, tool },
        );
        if (here) return;
        await page.keyboard.press("Tab");
      }
      throw new Error(`Could not reach ${selector} in ${tool} with Tab`);
    };
    const focusedRow = () => page.evaluate(() => document.activeElement?.closest("[data-tool]")?.getAttribute("data-tool") ?? null);
    const CLASS = '[role="radio"][aria-checked="true"]';
    const SAVE = '[data-testid="save-review"]';

    // Rows are sorted by name: delete_note, list_notes, send_message.
    // list_notes: the server says Läs; keep it and save with Enter.
    await tabTo(CLASS, "list_notes");
    await expect(page.locator(`[data-tool="list_notes"] ${CLASS}`)).toHaveText("Läs");
    await tabTo(SAVE, "list_notes");
    await page.keyboard.press("Enter");
    await expect(row(page, "list_notes")).toHaveCount(0);
    // Focus moved on to the next tool's class control, so the review goes on from the keyboard.
    await expect.poll(focusedRow).toBe("send_message");

    // send_message: the server suggests Skriv with "sends outside". Läs, then Skriv again with the
    // arrow keys: Skriv preselects "sends outside".
    const sendRow = row(page, "send_message");
    const external = sendRow.locator('[data-chip="send_external"]');
    await expect(sendRow.locator(CLASS)).toHaveText("Skriv");
    await tabTo(CLASS, "send_message");
    await page.keyboard.press("ArrowLeft");
    await expect(sendRow.locator(CLASS)).toHaveText("Läs");
    await page.keyboard.press("ArrowRight");
    await expect(sendRow.locator(CLASS)).toHaveText("Skriv");
    await expect(external).toHaveAttribute("aria-pressed", "true");
    // Untick it with Space: without a category the tool runs without asking, and the form says so.
    await tabTo('[data-chip="send_external"]', "send_message");
    await page.keyboard.press("Space");
    await expect(external).toHaveAttribute("aria-pressed", "false");
    await expect(sendRow.getByTestId("no-category-note")).toHaveText("Utan kategori körs verktyget utan att fråga.");
    await page.keyboard.press("Space");
    await expect(external).toHaveAttribute("aria-pressed", "true");
    await expect(sendRow.getByTestId("no-category-note")).toHaveCount(0);
    await tabTo(SAVE, "send_message");
    await page.keyboard.press("Enter");
    await expect(sendRow).toHaveCount(0);

    const { tools } = (await (await page.request.get(`/api/admin/connectors/${id}/tools`)).json()) as {
      tools: { name: string; reviewed: boolean; toolClass: string; categories: string[] }[];
    };
    expect(tools.find((t) => t.name === "list_notes")).toMatchObject({ reviewed: true, toolClass: "read" });
    expect(tools.find((t) => t.name === "send_message")).toMatchObject({ reviewed: true, toolClass: "write", categories: ["send_external"] });
  } finally {
    await mcp.stop();
  }
});
