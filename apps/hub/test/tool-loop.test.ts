import { afterEach, describe, expect, it, vi } from "vitest";
import { ToolLoop, type LoopFailure } from "../src/engine/tool-loop.js";
import { MissingPage, readSource } from "../src/gateway/tools/web-fetch.js";
import { WebReads } from "../src/gateway/web-reads.js";

let next = 0;
const call = (name = "web_fetch", args = "{}") => ({ name, arguments: args, id: String(++next) });
const missing = (status: 404 | 410) => ({ status, expires: Date.now() + 60_000 });

function run(loop: ToolLoop, name = "web_fetch", reason: LoopFailure = "invalid_arguments",
  detail = "Fel", args = "{}") {
  const request = call(name, args);
  expect(loop.skip([request])).toBe(false);
  loop.record(request, reason, detail);
}

afterEach(() => vi.restoreAllMocks());

describe("one active tool loop", () => {
  it.each(["invalid_json", "invalid_arguments", "unknown_tool", missing(404), missing(410)] as const)(
    "offers a different route before asking for a summary (%s)", (reason) => {
      const loop = new ToolLoop();
      loop.beginTurn("m1");
      run(loop, "web_fetch", reason);
      run(loop, "web_fetch", reason);
      expect(loop.skip([call()])).toBe(true);
      expect(loop.beginTurn("m1")).toBe(false);
      expect(loop.skip([call()])).toBe(true);
      expect(loop.beginTurn("m1")).toBe(true);
      expect(loop.beginTurn("m2")).toBe(false);
      run(loop, "web_fetch", reason);
    },
  );

  it.each(["AB", "ABC"])("breaks repeated %s cycles but allows two complete attempts", (cycle) => {
    const loop = new ToolLoop();
    for (const name of cycle.repeat(2)) run(loop, name, "invalid_arguments", "Fel i " + name);
    expect(loop.skip([call("A")])).toBe(true);
    expect(loop.beginTurn(null)).toBe(false);
    expect(loop.skip([call("B")])).toBe(true);
    expect(loop.beginTurn(null)).toBe(true);
  });

  it("allows a changed request immediately, including explicit refresh", () => {
    const loop = new ToolLoop();
    run(loop, "web_fetch", missing(404));
    run(loop, "web_fetch", missing(404));
    expect(loop.skip([call()])).toBe(true);
    expect(loop.skip([call("web_fetch", '{"uppdatera":true}')])).toBe(false);
    loop.record(call(), undefined, "OK");
    run(loop, "web_fetch", missing(404));
    expect(loop.beginTurn(null)).toBe(false);
  });

  it("does not suppress polling, approvals, or transient errors based on their visible text", () => {
    const loop = new ToolLoop();
    for (const message of ["Sidan svarade med HTTP 404.", "Fel: Ogiltiga argument", "Timeout", "Väntar", "Spärrad"]) {
      for (let i = 0; i < 10; i++) {
        const poll = call("get_status");
        expect(loop.skip([poll])).toBe(false);
        loop.record(poll, undefined, message);
      }
    }
  });

  it("resets on successful work, new owner messages, batches and plain answers", () => {
    const loop = new ToolLoop();
    run(loop);
    loop.record(call("get_status"), undefined, "OK");
    run(loop);
    loop.beginTurn("owner");
    run(loop);
    run(loop);
    expect(loop.skip([call(), call()])).toBe(false);
    run(loop);
    run(loop);
    expect(loop.skip([])).toBe(false);
    run(loop);
    expect(new ToolLoop().skip([call()])).toBe(false);
  });

  it("distinguishes changing errors and arguments", () => {
    const loop = new ToolLoop();
    run(loop, "web_fetch", missing(404));
    run(loop, "web_fetch", missing(410));
    run(loop, "web_fetch", missing(410), "Annat fel");
    for (let i = 0; i < 10; i++) run(loop, "web_fetch", missing(410), "Annat fel", JSON.stringify({ sida: i }));
  });

  it.each([404, 410] as const)("releases %i at the original cache deadline, even after later hits", async status => {
    const now = vi.spyOn(Date, "now").mockReturnValue(0);
    const loop = new ToolLoop();
    const ctx = { newsDiscovery: true, webReads: new WebReads() };
    const fetch = vi.fn(async () => { throw new MissingPage(status, true); });
    const request = () => readSource(ctx, "https://example.test/a", false, fetch);
    await expect(request()).rejects.toMatchObject({ expires: 60_000 });
    for (const at of [55_000, 58_000]) {
      now.mockReturnValue(at);
      const error = await request().catch((e: unknown) => e);
      if (!(error instanceof MissingPage) || !error.expires) throw new Error("Missing cached failure");
      run(loop, "web_fetch", { status: error.status, expires: error.expires });
    }
    expect(loop.skip([call()])).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    now.mockReturnValue(60_000);
    expect(loop.skip([call()])).toBe(false);
    await expect(request()).rejects.toMatchObject({ expires: 120_000 });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
