import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { apiBot } from "./collab-helpers";
import { PHONE, send, signIn } from "./helpers";
import { sendAndWait } from "./proactive-helpers";

/**
 * Files (V-07) and code runs (V-06): the paperclip and drag and drop upload to the workspace and
 * attach; files on messages as chips that open inline (images, text) or download; the workspace
 * view; the size errors in words; a run_code call with its code, outcome and errors.
 */

// A 1×1 PNG.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const TEXT = "Rad ett\n<b>inte fet</b> & <script>inte kod</script>\n";

async function putFile(request: APIRequestContext, path: string, body: Buffer): Promise<void> {
  const res = await request.put(`/api/workspace/file?path=${encodeURIComponent(path)}`, { data: body, headers: { "content-type": "application/octet-stream" } });
  expect(res.status(), await res.text()).toBe(201);
}

const composerFiles = (page: Page) => page.getByTestId("composer-file");

test("attach with the paperclip: progress, chips with name and size, text and images inline, never as HTML", async ({ page }) => {
  await signIn(page, "Fredrik");
  const bot = await apiBot(page.request, "Filmottagare");
  await page.goto(`/bot/${bot.id}`);
  await expect(page.getByTestId("composer-attach")).toHaveAttribute("aria-label", /högst 10 MB per fil/);

  await page.getByTestId("composer-file-input").setInputFiles([
    { name: "anteckning.txt", mimeType: "text/plain", buffer: Buffer.from(TEXT) },
    { name: "bild.png", mimeType: "image/png", buffer: PNG },
  ]);
  await expect(composerFiles(page)).toHaveCount(2);
  await expect(page.locator('[data-testid="composer-file"][data-state="done"]')).toHaveCount(2);
  await send(page, "Läs filerna");
  const mine = page.getByTestId("user-message").filter({ hasText: "Läs filerna" }).last();
  const chips = mine.getByTestId("file-chip");
  await expect(chips).toHaveCount(2);
  await expect(chips.nth(0).getByTestId("file-chip-name")).toHaveText("anteckning.txt");
  await expect(chips.nth(0).getByTestId("file-chip-size")).toHaveText(`${Buffer.byteLength(TEXT)} B`);
  await expect(composerFiles(page)).toHaveCount(0);

  // Text: plain text in the viewer, the markup shown as characters.
  await chips.nth(0).click();
  const viewer = page.getByTestId("file-viewer");
  await expect(viewer).toHaveAttribute("data-kind", "text");
  await expect(viewer.getByTestId("file-viewer-text")).toContainText("<b>inte fet</b> & <script>inte kod</script>");
  await expect(viewer.locator("b, script")).toHaveCount(0);
  await viewer.getByTestId("file-viewer-close").click();

  // Image: inline.
  await chips.nth(1).click();
  await expect(viewer).toHaveAttribute("data-kind", "image");
  const img = viewer.getByTestId("file-viewer-image");
  await expect(img).toHaveAttribute("src", /inline=1/);
  await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(1);
  // Download from the viewer: the file itself.
  const download = page.waitForEvent("download");
  await viewer.getByTestId("file-viewer-download").click();
  expect((await download).suggestedFilename()).toBe("bild.png");
  await viewer.getByTestId("file-viewer-close").click();
});

test("drag and drop onto the thread attaches; a file the bot shares downloads; groups have no paperclip", async ({ page }) => {
  await signIn(page, "Fredrik");
  const bot = await apiBot(page.request, "Delare");
  await page.goto(`/bot/${bot.id}`);

  // Drop a file on the thread.
  const zone = page.getByTestId("chat-drop-zone");
  const dt = await page.evaluateHandle(() => {
    const d = new DataTransfer();
    d.items.add(new File(["Släppt på tråden"], "slappt.txt", { type: "text/plain" }));
    return d;
  });
  await zone.dispatchEvent("dragenter", { dataTransfer: dt });
  await expect(page.getByTestId("drop-overlay")).toBeVisible();
  await zone.dispatchEvent("drop", { dataTransfer: dt });
  await expect(page.getByTestId("drop-overlay")).toBeHidden();
  await expect(page.locator('[data-testid="composer-file"][data-state="done"]')).toHaveCount(1);
  const runs = await page.getByTestId("run-info").count();
  await page.getByTestId("send-button").click();
  const sent = page.getByTestId("user-message").filter({ hasText: "Här är en fil." }).last();
  await expect(sent.getByTestId("file-chip-name")).toHaveText("slappt.txt");
  // Let that answer finish, so the next message starts its own run instead of steering this one.
  await expect(page.getByTestId("run-info")).toHaveCount(runs + 1, { timeout: 20_000 });

  // The bot shares a file that cannot be shown: its chip downloads.
  await putFile(page.request, "rapport.bin", Buffer.from([0, 1, 2, 3, 4]));
  await sendAndWait(page, "dela fil rapport.bin");
  const chip = page.getByTestId("bot-message").getByTestId("file-chip").filter({ hasText: "rapport.bin" }).last();
  await expect(chip).toHaveAttribute("data-download", "true");
  const download = page.waitForEvent("download");
  await chip.click();
  expect((await download).suggestedFilename()).toBe("rapport.bin");

  // Groups: the others cannot open my workspace, so no paperclip.
  const other = await apiBot(page.request, "Gruppkollega");
  const res = await page.request.post("/api/groups", { data: { name: `Filgrupp ${bot.name}`, botIds: [bot.id, other.id] } });
  expect(res.status(), await res.text()).toBe(201);
  const groupId = ((await res.json()) as { group: { id: string } }).group.id;
  await page.goto(`/grupp/${groupId}`);
  await expect(page.getByTestId("composer-input")).toBeVisible();
  await expect(page.getByTestId("composer-attach")).toHaveCount(0);
});

test("Ctrl+V with a screenshot attaches it with a readable name and a preview; text pastes as text", async ({ page }) => {
  await signIn(page, "Fredrik");
  const bot = await apiBot(page.request, "Klistrare");
  await page.goto(`/bot/${bot.id}`);
  const input = page.getByTestId("composer-input");
  const paste = (withText: boolean) =>
    input.evaluate(
      (el, { png, withText }) => {
        const d = new DataTransfer();
        const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
        d.items.add(new File([bytes], "image.png", { type: "image/png" }));
        if (withText) d.setData("text/plain", "Text från Excel");
        el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true }));
      },
      { png: PNG.toString("base64"), withText },
    );

  // Text on the clipboard (Word and Excel add a picture of it): no file is attached.
  await input.focus();
  await paste(true);
  await expect(composerFiles(page)).toHaveCount(0);

  await paste(false);
  await expect(page.locator('[data-testid="composer-file"][data-state="done"]')).toHaveCount(1);
  await expect(composerFiles(page).first()).toContainText(/skarmklipp-\d{8}-\d{6}\.png/);
  await expect(page.getByTestId("composer-file-preview")).toHaveCount(1);
  await send(page, "Vad ser du på bilden?");
  const mine = page.getByTestId("user-message").filter({ hasText: "Vad ser du på bilden?" }).last();
  await expect(mine.getByTestId("file-chip-name")).toHaveText(/skarmklipp-\d{8}-\d{6}\.png/);
});

test("too large and a full workspace are said in words; the workspace view lists, opens, downloads and uploads", async ({ page }) => {
  await signIn(page, "Kristoffer");
  const bot = await apiBot(page.request, "Arkivarie");
  await page.goto(`/bot/${bot.id}`);

  // Over 10 MB: refused with the hub's words.
  await page.getByTestId("composer-file-input").setInputFiles({ name: "stor.bin", mimeType: "application/octet-stream", buffer: Buffer.alloc(11 * 1024 * 1024, 1) });
  await expect(page.locator('[data-testid="composer-file"][data-state="error"]')).toHaveCount(1);
  await expect(page.getByTestId("composer-file-error")).toContainText("stor.bin: Filen är för stor. Största tillåtna storlek är 10 MB.");
  await composerFiles(page).getByRole("button", { name: "Ta bort stor.bin" }).click();
  await expect(composerFiles(page)).toHaveCount(0);

  // The workspace view (account menu → Arbetsyta): upload with the button, into a folder.
  await putFile(page.request, "arkiv/forsta.txt", Buffer.from("Första filen"));
  await page.getByTestId("account-menu").click();
  await page.getByTestId("menu-workspace").click();
  const ws = page.getByTestId("workspace-page");
  await expect(ws).toBeVisible();
  const entry = (name: string) => ws.locator(`[data-testid="workspace-entry"][data-name="${name}"]`);
  await expect(entry("arkiv")).toHaveAttribute("data-dir", "true");
  await entry("arkiv").getByTestId("workspace-open").click();
  await expect(ws.getByTestId("workspace-breadcrumbs")).toContainText("arkiv");
  await expect(entry("forsta.txt").getByTestId("workspace-size")).toHaveText("13 B");
  await entry("forsta.txt").getByTestId("workspace-open").click();
  await expect(page.getByTestId("file-viewer-text")).toHaveText("Första filen");
  await page.getByTestId("file-viewer-close").click();
  const download = page.waitForEvent("download");
  await entry("forsta.txt").getByTestId("workspace-download").click();
  expect((await download).suggestedFilename()).toBe("forsta.txt");
  await ws.getByTestId("workspace-file-input").setInputFiles({ name: "andra.txt", mimeType: "text/plain", buffer: Buffer.from("Andra") });
  await expect(entry("andra.txt")).toBeVisible();
  // The same name again asks before replacing.
  await ws.getByTestId("workspace-file-input").setInputFiles({ name: "andra.txt", mimeType: "text/plain", buffer: Buffer.from("Andra igen") });
  await page.getByTestId("workspace-replace").click();
  await expect(entry("andra.txt").getByTestId("workspace-size")).toHaveText("10 B");

  // Full (the e2e hub allows 25 MB per person): the third large file does not fit.
  const big = (n: number) => ({ name: `stor${n}.bin`, mimeType: "application/octet-stream", buffer: Buffer.alloc(9_500_000, n) });
  for (const n of [1, 2]) {
    await ws.getByTestId("workspace-file-input").setInputFiles(big(n));
    await expect(entry(`stor${n}.bin`)).toBeVisible();
  }
  await ws.getByTestId("workspace-file-input").setInputFiles(big(3));
  await expect(ws.getByTestId("workspace-upload-error")).toContainText("Arbetsytan är full");
  await expect(entry("stor3.bin")).toHaveCount(0);
});

test("a code run: the code collapsed, the outcome, an error with its line, the time-out and the memory limit in words", async ({ page }) => {
  await signIn(page, "Fredrik");
  const bot = await apiBot(page.request, "Räknare");
  await page.goto(`/bot/${bot.id}`);

  await sendAndWait(page, 'kör kod: const svar = 6 * 7; console.log("klart"); svar');
  const ok = page.getByTestId("tool-row").filter({ has: page.getByTestId("code-run") }).last();
  await expect(ok).toHaveAttribute("data-tool", "run_code");
  await expect(ok.getByTestId("code-run-code")).toHaveCount(0);
  await expect(ok.getByTestId("code-run-outcome")).toHaveText(/^Koden kördes\./);
  await ok.getByTestId("code-run-toggle").click();
  await expect(ok.getByTestId("code-run-code")).toContainText("const svar = 6 * 7;");

  await sendAndWait(page, "kör kod: const a = 1; a.b.c");
  const failed = page.getByTestId("tool-row").filter({ has: page.getByTestId("code-run") }).last();
  await expect(failed).toHaveAttribute("data-error-code", "code_failed");
  await expect(failed.getByTestId("code-run-outcome")).toContainText("på rad 1");

  await sendAndWait(page, "kör kod: while (true) {}");
  const slow = page.getByTestId("tool-row").filter({ has: page.getByTestId("code-run") }).last();
  await expect(slow).toHaveAttribute("data-error-code", "code_timeout");
  await expect(slow.getByTestId("code-run-outcome")).toHaveText("Koden stoppades: den tog för lång tid.");

  await sendAndWait(page, 'kör kod: const xs = []; while (true) { xs.push("x".repeat(100000) + xs.length); }');
  const big = page.getByTestId("tool-row").filter({ has: page.getByTestId("code-run") }).last();
  await expect(big).toHaveAttribute("data-error-code", "code_memory_limit");
  await expect(big.getByTestId("code-run-outcome")).toHaveText("Koden stoppades: den använde för mycket minne.");

  // Aktivitet shows the same.
  await page.getByTestId("chat-bot-menu").click();
  await page.getByRole("menuitem", { name: "Aktivitet" }).click();
  const run = page.getByTestId("run-row").nth(1);
  await run.getByRole("button").first().click();
  await expect(run.getByTestId("code-run-outcome")).toContainText("Koden stoppades");
});

test("a code run's output, value and written files; an error opens the code at its line", async ({ page }) => {
  await signIn(page, "Fredrik");
  const bot = await apiBot(page.request, "Kodresultat");
  await page.goto(`/bot/${bot.id}`);
  await sendAndWait(page, 'kör kod: console.log("hej"); files.write("ut.txt", "data"); 6 * 7');
  const row = page.getByTestId("code-run").last();
  await expect(row.getByTestId("code-run-output")).toHaveText("hej");
  await expect(row.getByTestId("code-run-value")).toHaveText("42");
  await expect(row.getByTestId("file-chip-name")).toHaveText("ut.txt");
  await row.getByTestId("file-chip").click();
  await expect(page.getByTestId("file-viewer-text")).toHaveText("data");
  await page.keyboard.press("Escape");

  await sendAndWait(page, "kör kod: const a = 1;\nconst b = 2;\na.b.c.d");
  const failed = page.getByTestId("code-run").last();
  await expect(failed.getByTestId("code-run-code")).toBeVisible();
  await expect(failed.getByTestId("code-run-error-line")).toHaveAttribute("data-line", "3");
  await expect(failed.getByTestId("code-run-error-line")).toContainText("a.b.c.d");
  await expect(failed.getByTestId("code-run-outcome")).toContainText("rad 3");
});

test.describe("phone", () => {
  test.use(PHONE);
  test("phone: attach a file and open it full screen", async ({ page }) => {
    await signIn(page, "Fredrik");
    const bot = await apiBot(page.request, "Mobilfiler");
    await page.goto(`/bot/${bot.id}`);
    await expect(page.getByTestId("composer-attach")).toBeVisible();
    await page.getByTestId("composer-file-input").setInputFiles({ name: "mobil.txt", mimeType: "text/plain", buffer: Buffer.from("Från telefonen") });
    await expect(page.locator('[data-testid="composer-file"][data-state="done"]')).toHaveCount(1);
    await send(page, "Här från mobilen");
    const chip = page.getByTestId("user-message").filter({ hasText: "Här från mobilen" }).getByTestId("file-chip");
    await chip.click();
    const viewer = page.getByTestId("file-viewer");
    const box = await viewer.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(388);
    await expect(viewer.getByTestId("file-viewer-text")).toHaveText("Från telefonen");
  });
});
