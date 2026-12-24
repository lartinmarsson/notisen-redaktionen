import { expect, it, vi } from "vitest";
import { type ToolContext, ToolError } from "../src/gateway/types.js";
import { WebReads } from "../src/gateway/web-reads.js";
import { MissingPage, readSource } from "../src/gateway/tools/web-fetch.js";
import { formatNews, formatWebHits, searchPause, webSearchTool } from "../src/gateway/tools/web-search.js";
import { estimateTokens } from "../src/providers/types.js";

const source = "https://news.example.test/releases/one";
const news = () => ({ newsDiscovery: true, webReads: new WebReads() });

it("reuses only public 404/410 misses inside one scheduled check, never as positive evidence", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
  try {
    for (const status of [404, 410] as const) {
      const ctx = news();
      const miss = vi.fn(async () => { throw new MissingPage(status, true); });
      const request = (refresh = false) => readSource(ctx, source, refresh, miss);
      for (let i = 0; i < 10; i++) await expect(request()).rejects.toThrow("HTTP " + status + ". Sök en gång");
      expect(miss).toHaveBeenCalledTimes(1);
      expect(ctx.webReads.hasReadSource(source)).toBe(false);
      await expect(request(true)).rejects.toThrow("gissa inga adresser");
      expect(miss).toHaveBeenCalledTimes(2);
      clock.mockReturnValue(Date.now() + 60_001);
      await expect(request()).rejects.toThrow("HTTP " + status);
      await expect(readSource(news(), source, false, miss)).rejects.toThrow("HTTP " + status);
      await expect(readSource(ctx, source + "2", false, miss)).rejects.toThrow("HTTP " + status);
      expect(miss).toHaveBeenCalledTimes(5);
      const page = { url: source, title: null, text: "Publicerat", description: null, truncated: false, contact: null, menuLinks: null };
      expect(await readSource(ctx, source, true, async () => page)).toBe(page);
      expect(await request()).toBe(page);
    }
  } finally { clock.mockRestore(); }
});

it("keeps private, transient, forged and user-requested misses retryable", async () => {
  const ctx = news();
  for (const error of [new MissingPage(404, false), new ToolError("HTTP 500"), new ToolError("Sidan svarade med HTTP 404.")]) {
    const fail = vi.fn(async () => { throw error; });
    for (let i = 0; i < 2; i++) await expect(readSource(ctx, source, false, fail)).rejects.toThrow(error.message);
    expect(fail).toHaveBeenCalledTimes(2);
  }
  const miss = vi.fn(async () => { throw new MissingPage(410, true); });
  await expect(readSource(ctx, source, false, miss)).rejects.toThrow("410");
  for (let i = 0; i < 2; i++)
    await expect(readSource({ ...ctx, newsDiscovery: false }, source, false, miss)).rejects.toThrow("410");
  expect(miss).toHaveBeenCalledTimes(3);
});

it("never substitutes a 300-character path for a longer source URL", () => {
  const long = source + "a".repeat(520) + "?article=1234";
  const rows = [{ link: long, title: "Lång sökväg" }, { link: source + "a".repeat(2001) }, { link: "invalid" }];
  for (const hits of [formatNews({ news: rows }), formatWebHits({ organic: rows })]) {
    expect(hits).toHaveLength(1);
    expect(hits[0]).toContain(long);
  }
});

it("backs off for the shared search balance, checks recovery with one real request, and keeps other Hubs independent", async () => {
  const config = { searchApiUrl: "https://search.example.test", searchApiKey: "test" };
  const ctx = { signal: new AbortController().signal, app: { config } } as ToolContext;
  const run = (context = ctx, typ = "webb") => webSearchTool.execute({ query: "Test", sida: 1, typ, uppdatera: true }, context);
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ organic: [] }));
  const clock = vi.spyOn(Date, "now");
  let now = Date.now();
  clock.mockImplementation(() => now);
  try {
    const exhausted = () => Response.json({ message: "Not enough credits" }, { status: 400 });
    request.mockResolvedValueOnce(exhausted());
    await expect(run()).rejects.toThrow("krediter är slut");
    expect(searchPause(ctx.app.config)).toEqual({ until: new Date(now + 1_800_000).toISOString(), checking: false });
    now += 1_799_999;
    for (const typ of ["webb", "nyheter", "företag"]) await expect(run(ctx, typ)).rejects.toThrow("krediter är slut");
    expect(request).toHaveBeenCalledTimes(1);
    const other = { ...ctx, app: { config: { ...config } } } as ToolContext;
    expect(await run(other)).toContain("Inga träffar");
    now++;
    request.mockResolvedValueOnce(exhausted());
    await expect(run()).rejects.toThrow("krediter är slut");
    await expect(run()).rejects.toThrow("krediter är slut");
    now += 1_800_000;
    request.mockRejectedValueOnce(new Error("offline"));
    await expect(run()).rejects.toThrow("inte att nå");
    expect(searchPause(ctx.app.config)?.checking).toBe(false);
    const recovery = run();
    expect(searchPause(ctx.app.config)?.checking).toBe(true);
    await expect(run(ctx, "nyheter")).rejects.toThrow("saldo kontrolleras");
    expect(await recovery).toContain("Inga träffar");
    expect(await run()).toContain("Inga träffar");
    expect(searchPause(ctx.app.config)).toBeUndefined();
    expect(request).toHaveBeenCalledTimes(6);
  } finally { clock.mockRestore(); request.mockRestore(); }
});

it("sends three results initially, keeps the full local list for a wider read and preserves normal chat", async () => {
  const hits = Array.from({ length: 10 }, (_, n) => ({ title: "Original " + n, link: source + n, snippet: "a".repeat(300) }));
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    new Response(JSON.stringify({ news: hits, organic: hits }), { status: 200 }));
  try {
    const ctx = { ...news(), signal: new AbortController().signal,
      app: { config: { searchApiUrl: "https://search.example.test", searchApiKey: "test" } } } as ToolContext;
    for (const typ of ["nyheter", "webb"]) {
      const search = async (newsDiscovery: boolean, antal?: number) => String(await webSearchTool.execute(
        { query: "Test", sida: 1, typ, antal }, { ...ctx, newsDiscovery }));
      const compact = await search(true);
      expect(compact).toContain("Visar 3 av 10");
      expect(compact).not.toContain("Original 3");
      expect(await search(true, 6)).toContain("Visar 6 av 10");
      const full = await search(false);
      expect(full).toContain("Original 9");
      expect(await search(true, 10)).toEqual(full);
      expect(estimateTokens(compact)).toBeLessThan(estimateTokens(full) * 0.4);
    }
    expect(request).toHaveBeenCalledTimes(2);
  } finally { request.mockRestore(); }
});
