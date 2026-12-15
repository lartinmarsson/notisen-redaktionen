import { expect, test } from "@playwright/test";
import { apiBot } from "./collab-helpers";
import { openBot, sidebarBot, signIn } from "./helpers";

test("quick switches reuse a prefetched thread, idle history expires and drafts stay", async ({ page }) => {
  await page.clock.install();
  await signIn(page, "Fredrik");
  const first = await apiBot(page.request, "Forskare");
  const second = await apiBot(page.request, "Redaktör");
  await page.goto(`/bot/${second.id}`);
  await expect(page.getByTestId("chat-title")).toHaveText(second.name);
  const edit = page.getByTestId("composer-input");
  await edit.fill("Aktivt utkast");
  const requests: string[] = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (req.method() === "GET" && url.pathname.startsWith(`/api/bots/${first.id}/`)) {
      requests.push(url.pathname.split("/").pop()!);
    }
  });
  const firstLink = sidebarBot(page, first.name).getByRole("link");
  const both = expect.arrayContaining(["messages", "runs"]);
  await firstLink.hover();
  await expect.poll(() => requests).toEqual(both);
  await openBot(page, first.name);
  await edit.fill("Pausat utkast");
  await openBot(page, second.name);
  await expect(edit).toHaveValue("Aktivt utkast");
  requests.length = 0;
  await openBot(page, first.name);
  await expect(edit).toHaveValue("Pausat utkast");
  await openBot(page, second.name);
  expect(requests.filter((name) => name === "messages" || name === "runs")).toEqual([]);
  await page.clock.fastForward(91_000);
  await expect(edit).toHaveValue("Aktivt utkast");
  // Hover only fetches missing data. Being stale alone cannot trigger this.
  requests.length = 0;
  await firstLink.hover();
  await expect.poll(() => requests).toEqual(both);
  await openBot(page, first.name);
  await expect(edit).toHaveValue("Pausat utkast");
});

test("text previews stop a large UTF-8 stream and abort a pending read on close", async ({ page }) => {
  await signIn(page, "Fredrik");
  const name = "provfil.txt";
  await page.route(/\/api\/workspace(\?.*)?$/, route => route.fulfill({
    json: { path: "", entries: [{ path: name, name, size: 2_000_000, isDir: false, updatedAt: new Date().toISOString() }] },
  }));
  await page.getByTestId("account-menu").click();
  await page.getByTestId("menu-workspace").click();
  const open = page.getByTestId("workspace-entry").filter({ hasText: name }).getByTestId("workspace-open");
  await expect(open).toBeVisible();
  await page.evaluate(() => {
    const original = window.fetch;
    let reads = 0;
    const marker = document.documentElement.dataset;
    window.fetch = async (input, init) => {
      if (!String(input).includes("/workspace/file?")) return original(input, init);
      reads++;
      if (reads === 2) {
        marker.read = "waiting";
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () => {
            marker.read = "aborted";
            reject(new DOMException("Aborted", "AbortError"));
          });
        });
      }
      // Neither stream nor UTF-8 boundaries match the 512 Ki preview boundary.
      const body = new TextEncoder().encode("å" + "x".repeat(512 * 1024 - 2) + "🍏");
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(body.slice(0, 1));
          controller.enqueue(body.slice(1, -2));
          controller.enqueue(body.slice(-2));
        },
        cancel() { marker.read = "cancelled"; },
      }));
    };
  });
  await open.click();
  const text = page.getByTestId("file-viewer-text");
  await expect(text).toBeVisible();
  expect(await text.evaluate(el => el.textContent?.startsWith("å") &&
    el.textContent.slice(512 * 1024 - 1).startsWith("\n\n… (filen är längre"))).toBe(true);
  const doc = page.locator("html");
  await expect(doc).toHaveAttribute("data-read", "cancelled");
  await page.getByTestId("file-viewer-close").click();
  await open.click();
  await expect(doc).toHaveAttribute("data-read", "waiting");
  await page.getByTestId("file-viewer-close").click();
  await expect(doc).toHaveAttribute("data-read", "aborted");
});
