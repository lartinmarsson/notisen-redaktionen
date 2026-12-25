import { afterEach, expect, it, vi } from "vitest";
import { DeniedPage, MissingPage, formatPart, readSource, webFetchTool } from "../src/gateway/tools/web-fetch.js";
import { searchPause, searchUnavailable, webSearchTool } from "../src/gateway/tools/web-search.js";
import { ToolError, type ToolContext } from "../src/gateway/types.js";
import { WebReads } from "../src/gateway/web-reads.js";

const source = "https://example.test/press";
const page = { url: source, title: null, text: "Kort text", description: null, truncated: false, contact: null, menuLinks: null };
function context() {
  return { signal: new AbortController().signal, newsDiscovery: true, webReads: new WebReads(),
    app: { config: { searchApiUrl: "https://search.example.test", searchApiKey: "test" } } } as ToolContext;
}
const run = (ctx: ToolContext, query: string) => webSearchTool.execute({ query, sida: 1, typ: "webb" }, ctx);
const noCredit = () => Response.json({ message: "Not enough credits" }, { status: 400 });
const success = () => Response.json({ organic: [] });
afterEach(() => { vi.restoreAllMocks(); });

async function afterPause() {
  const ctx = context();
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async () => success()).mockResolvedValueOnce(noCredit());
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  await expect(run(ctx, "Ursprunglig fråga")).rejects.toThrow("krediter är slut");
  clock.mockReturnValue(now + 1_799_999);
  await expect(run(ctx, "Ny fråga under pausen")).rejects.toThrow("krediter är slut");
  expect(request).toHaveBeenCalledTimes(1);
  clock.mockReturnValue(now + 1_800_000);
  expect(searchUnavailable(ctx.app.config)).toBeUndefined();
  return { ctx, request };
}

it("waits for one real probe and only sends the remaining searches once credit is confirmed", async () => {
  const { ctx, request } = await afterPause();
  const batch = [run(ctx, "Källa A"), run(ctx, "Källa B"), run(ctx, "Källa C"), run(ctx, "Källa B")];
  expect(request).toHaveBeenCalledTimes(2);
  expect(searchPause(ctx.app.config)?.checking).toBe(true);
  expect(await Promise.all(batch)).toHaveLength(4);
  expect(searchPause(ctx.app.config)).toBeUndefined();
  expect(request.mock.calls.map(([, opts]) => JSON.parse(String(opts!.body)).q)).toEqual([
    "Ursprunglig fråga", "Källa A", "Källa B", "Källa C",
  ]);
});

it("sends no siblings when credit is still exhausted and gives a usable alternative for missing pages", async () => {
  const { ctx, request } = await afterPause();
  request.mockResolvedValueOnce(noCredit());
  const batch = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => run(ctx, "Källa " + i)));
  expect(batch.every(r => r.status === "rejected" && /krediter är slut/.test(r.reason.message))).toBe(true);
  expect(request).toHaveBeenCalledTimes(2);
  await expect(readSource(ctx, source, false, async () => { throw new MissingPage(404, true); }))
    .rejects.toThrow(/Webbsökning saknas.*annan känd länk/);
});

it("isolates runs and honours a cancelled sibling during the probe", async () => {
  const { ctx, request } = await afterPause();
  let release!: () => void;
  request.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(success()); }));
  const probe = run(ctx, "Källa A");
  const cancel = new AbortController();
  try {
    const waiting = run({ ...ctx, signal: cancel.signal }, "Källa B");
    cancel.abort();
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
    await expect(run({ ...ctx, webReads: new WebReads() }, "Annat uppdrag")).rejects.toThrow("saldo kontrolleras");
    expect(request).toHaveBeenCalledTimes(2);
  } finally { release(); await probe; }
  expect(searchPause(ctx.app.config)).toBeUndefined();
});

it("abandons a sibling after one second and never runs it later when a slow probe recovers", async () => {
  const { ctx, request } = await afterPause();
  let release!: () => void;
  request.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(success()); }));
  const probe = run(ctx, "Källa A");
  try {
    await expect(run(ctx, "Källa B")).rejects.toThrow("saldo kontrolleras");
    expect(searchPause(ctx.app.config)?.checking).toBe(true);
  } finally { release(); await probe; }
  expect(request).toHaveBeenCalledTimes(2);
  expect(searchPause(ctx.app.config)).toBeUndefined();
}, 5000);

it("reuses only a public, exact 403 in one news run, with no evidence or site-wide exclusion", async () => {
  const ctx = context();
  const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
  const denied = vi.fn(async () => { throw new DeniedPage(true); });
  for (let i = 0; i < 8; i++) await expect(readSource(ctx, source, false, denied)).rejects.toThrow(/HTTP 403\. .*annan tillgänglig originalkälla/);
  expect(denied).toHaveBeenCalledTimes(1);
  expect(ctx.webReads!.hasReadSource(source)).toBe(false);
  await expect(readSource(ctx, source + "?extra", false, denied)).rejects.toThrow("403");
  await expect(readSource(context(), source, false, denied)).rejects.toThrow("403");
  await expect(readSource(ctx, source, true, denied)).rejects.toThrow("403");
  clock.mockReturnValue(61_001);
  await expect(readSource(ctx, source, false, denied)).rejects.toThrow("403");
  expect(denied).toHaveBeenCalledTimes(5);
  expect(await readSource(ctx, source, true, async () => page)).toBe(page);
  expect(await readSource(ctx, source, false, denied)).toBe(page);
});

it("does not remember an uncacheable denial, an ordinary DM failure or a text-only 403", async () => {
  for (const [newsDiscovery, error] of [[true, new DeniedPage(false)], [false, new DeniedPage(true)],
    [true, new ToolError("Sidan svarade med HTTP 403.")]] as const) {
    const ctx = { ...context(), newsDiscovery };
    const denied = vi.fn(async () => { throw error; });
    for (let i = 0; i < 2; i++) await expect(readSource(ctx, source, false, denied)).rejects.toThrow("403");
    expect(denied).toHaveBeenCalledTimes(2);
  }
});

it("marks the end of one-part pages and never treats another requested part as evidence", async () => {
  const ctx = context();
  const read = vi.spyOn(ctx.webReads!, "fetch").mockResolvedValue(page);
  expect(formatPart(page, 1)).toContain("Ingen fortsättning");
  await expect(webFetchTool.execute({ url: source, del: 2 }, ctx)).rejects.toThrow("Begärd del 2 finns inte");
  expect(ctx.webReads!.hasReadSource(source)).toBe(false);
  expect(await webFetchTool.execute({ url: source, del: 1 }, ctx)).toMatchObject({
    text: expect.stringContaining(page.text), articleReceipt: { action: "inspect", site: "web" },
  });
  expect(read).toHaveBeenCalledTimes(1);
});
