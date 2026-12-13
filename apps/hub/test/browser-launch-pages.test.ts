import { randomUUID } from "node:crypto";
import { type BrowserContext, chromium, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MAX_READ_CHARS, readParts } from "../src/browser/page.js";
import type { PlaywrightBrowserService } from "../src/browser/service.js";
import { startBrowserHub, waitUntil } from "./support/browser.js";
import { type FakeSite, startFakeSite } from "./support/fake-site.js";
import type { Client, TestHub } from "./support/harness.js";

/** A failed launch is per profile and retried after a cooldown; popups and new tabs are kept in check. */
describe("browser: failed launches and popups", () => {
  let site: FakeSite;
  let t: TestHub;
  let martin: Client;
  let fredrik: Client;
  let svc: PlaywrightBrowserService;
  const signal = new AbortController().signal;
  const holder = () => ({ runId: randomUUID(), botId: randomUUID(), botName: "Testbot" });
  const profileOf = (ownerId: string) =>
    (svc as unknown as { profiles: Map<string, { page: Page | null; context: BrowserContext | null }> }).profiles.get(ownerId)!;

  beforeAll(async () => {
    site = await startFakeSite();
    t = await startBrowserHub(site);
    martin = await t.login("Martin");
    fredrik = await t.login("Fredrik");
    svc = t.hub.ctx.browser as PlaywrightBrowserService;
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await t.close();
    await site.close();
  });

  it("a failed launch closes only that profile, for a while; another person's starts; then it tries again", async () => {
    const launch = vi.spyOn(chromium, "launchPersistentContext");
    launch.mockRejectedValueOnce(new Error("Chromium kraschade\nmed detaljer"));
    const m = holder();
    await expect(svc.acquire(martin.user.id, m, signal)).rejects.toThrow("Webbläsaren kunde inte starta: Chromium kraschade");
    expect(svc.status(martin.user.id)).toMatchObject({ available: false });
    expect(svc.status(martin.user.id).unavailableReason).toMatch(/Nytt försök om \d+ sekunder/);
    // Within the cooldown: refused at once, no new launch.
    await expect(svc.acquire(martin.user.id, m, signal)).rejects.toThrow("Nytt försök");
    expect(launch).toHaveBeenCalledTimes(1);
    // Fredrik's profile is not affected.
    const f = holder();
    expect(svc.status(fredrik.user.id).available).toBe(true);
    await svc.acquire(fredrik.user.id, f, signal);
    expect(svc.status(fredrik.user.id).state).not.toBe("closed");
    svc.runEnded(f.runId);
    // After the cooldown Martin's profile launches again.
    svc.launchRetryMs = 0;
    await svc.acquire(martin.user.id, m, signal);
    expect(svc.status(martin.user.id)).toMatchObject({ available: true, unavailableReason: null });
    expect(launch).toHaveBeenCalledTimes(3);
    svc.runEnded(m.runId);
    launch.mockRestore();
  });

  it("follows popups of the current page only, and keeps at most two pages open", async () => {
    const h = holder();
    const session = await svc.acquire(martin.user.id, h, signal);
    await session.open(`${site.origin}/`, signal);
    const p = profileOf(martin.user.id);
    const context = p.context!;
    const first = p.page!;

    // A popup from the current page becomes the current page.
    await first.evaluate("void window.open('/cookie')");
    const popup = await waitUntil(async () => (p.page !== first && p.page?.url().endsWith("/cookie") ? p.page : null), 8000, "popup");
    expect(context.pages()).toHaveLength(2);

    // Its own popup is followed too; the oldest page is closed.
    await popup.evaluate("void window.open('/set-cookie')");
    await waitUntil(async () => p.page?.url().endsWith("/set-cookie"), 8000, "second popup");
    await waitUntil(async () => first.isClosed(), 8000, "first page closed");
    expect(context.pages()).toHaveLength(2);
    const current = p.page!;

    // A popup from the page behind (not the current one) is closed at once.
    const opened = context.waitForEvent("page");
    await popup.evaluate("void window.open('/login')");
    const stray = await opened;
    await waitUntil(async () => stray.isClosed(), 8000, "stray popup closed");
    expect(p.page).toBe(current);
    expect(context.pages()).toHaveLength(2);
    expect(session.url()).toContain("/set-cookie");
    svc.runEnded(h.runId);
  });

  it("browser_read gives a long page in parts; refs from a later part work", async () => {
    const h = holder();
    const session = await svc.acquire(martin.user.id, h, signal);
    await session.open(`${site.origin}/lang`, signal);
    const first = await session.read(signal);
    expect(first.parts).toBeGreaterThan(1);
    expect(first.part).toBe(1);
    expect(first.text.length).toBeLessThanOrEqual(MAX_READ_CHARS);
    expect(first.text).toContain("Stycke 1:");
    const last = await session.read(signal, first.parts);
    expect(last.text).toContain("Stycke 300:");
    expect(last.text).not.toContain("Stycke 1:");
    const ref = /link "Sista länken" \[ref=([a-z0-9]+)\]/.exec(last.text)![1]!;
    await session.click(ref, signal);
    await waitUntil(async () => session.url().endsWith("/cookie"), 8000, "the link was followed");
    await expect(session.read(signal, 999)).rejects.toThrow(/Sidan har bara 1 del/);
    svc.runEnded(h.runId);
  });

  it("readParts cuts at line breaks and keeps the indentation", () => {
    const text = Array.from({ length: 50 }, (_, i) => `  - paragraph "Rad ${i}"`).join("\n");
    const parts = readParts(text, 200);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(200);
      expect(part.startsWith("  - paragraph")).toBe(true);
    }
    expect(parts.join("\n")).toBe(text);
    expect(readParts("kort")).toEqual(["kort"]);
  });
});
