import http from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { createBot, signIn, unique } from "./helpers";

test("an image in bot text is shown as a link, and nothing is fetched from its address", async ({ page }) => {
  // A local server standing in for a remote image host: it counts every request it gets.
  let hits = 0;
  const server = http.createServer((_req, res) => {
    hits += 1;
    res.writeHead(200, { "content-type": "image/png" }).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const imageUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/spårning.png`;

  const browserRequests: string[] = [];
  page.on("request", (r) => {
    if (r.url().startsWith(imageUrl.slice(0, imageUrl.lastIndexOf("/")))) browserRequests.push(r.url());
  });

  try {
    await signIn(page, "Martin");
    await createBot(page, unique("Bildboten"));
    const botId = page.url().split("/").pop()!;
    // The demo model repeats what it was sent, so the image ends up in the bot's markdown.
    const res = await page.request.post(`/api/bots/${botId}/messages`, {
      data: { text: `Titta här ![Redaktionens logga](${imageUrl}) och säg vad du ser` },
    });
    expect(res.status()).toBe(201);

    const reply = page.getByTestId("bot-message").last();
    const link = reply.getByTestId("md-image");
    await expect(link).toHaveText("Bild: Redaktionens logga", { timeout: 20_000 });
    await expect(link).toHaveAttribute("href", encodeURI(imageUrl));
    await expect(link).toHaveAttribute("rel", /noreferrer/);
    await expect(page.locator("main img, [data-testid=transcript] img")).toHaveCount(0);

    await page.reload();
    await expect(page.getByTestId("bot-message").last().getByTestId("md-image")).toBeVisible();
    await page.waitForTimeout(500);
    expect(browserRequests).toEqual([]);
    expect(hits).toBe(0);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
