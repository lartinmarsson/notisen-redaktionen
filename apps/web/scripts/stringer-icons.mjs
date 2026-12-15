// Run with node scripts/stringer-icons.mjs from apps/web. Uses the bundled Inter and local
// Chromium only. Generated icons are checked in, so neither is needed during deployment.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const font = await readFile(new URL("../node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2", import.meta.url), "base64");
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
try {
  const page = await browser.newPage();
  await page.setContent(`<!doctype html>
    <style>
      @font-face { font-family: Inter; font-weight: 100 900; src: url(data:font/woff2;base64,${font}) format("woff2"); }
      body { margin: 0; display: grid; grid-template: 100vh / 100vw; place-items: center; overflow: hidden; }
      div {
        display: grid; place-items: center; width: var(--tile); height: var(--tile);
        border-radius: 35.714286%; transform: rotate(-7deg); background: #ed645a; color: #261a19;
        font: 880 calc(var(--tile) * 19 / 28)/1 Inter; letter-spacing: calc(var(--tile) * -0.7 / 28);
      }
      .opaque { background: #1d1c1a; }
      .badge div { background: none; color: white; }
    </style>
    <div>S</div>`);
  // The unmasked icons leave just enough air around the tilted corners. iOS and Android
  // apply their own masks to a solid surface. Keep the Android tile in the 80% safe circle.
  const iphone = process.argv.includes("--iphone");
  for (const [file, size, width, surface] of iphone ? [["icon", 1024, 0.82, "opaque"]] : [
    ["favicon-32", 32, 0.96, ""],
    ["icon-192", 192, 0.96, ""],
    ["icon-512", 512, 0.96, ""],
    ["apple-touch-icon", 180, 0.82, "opaque"],
    ["maskable-512", 512, 0.70, "opaque"],
    ["badge-96", 96, 1.65, "badge"],
  ]) {
    await page.setViewportSize({ width: size, height: size });
    await page.evaluate(async ({ width, surface }) => {
      document.body.className = surface;
      document.body.style.setProperty("--tile", width + "px");
      await document.fonts.ready;
      if (!document.fonts.check("880 19px Inter")) throw new Error("Missing Inter variable font");
    }, { width: size * width, surface });
    const path = fileURLToPath(new URL(iphone ? "../../clients/iphone/assets/icon.png" : `../public/icons/${file}.png`, import.meta.url));
    await page.screenshot({ path, omitBackground: surface !== "opaque" });
  }
} finally {
  await browser.close();
}
