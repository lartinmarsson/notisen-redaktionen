import { afterEach, expect, it, vi } from "vitest";
import { ConnectorService } from "../src/connectors/service.js";
import type { ConnectorRow, ConnectorToolRow } from "../src/connectors/types.js";
import type { AppContext } from "../src/context.js";
import type { ToolContext } from "../src/gateway/types.js";

const endpoint = "https://leif.srv1589190.hstgr.cloud/mcp";
let service: ConnectorService;
afterEach(async () => {
  await service.pool.shutdown();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// Exercise service eligibility, the real SDK and its HTTP transport in memory.
function setup(options: { name?: string; url?: string; changed?: boolean; read?: boolean; unsafe?: boolean;
  unreviewed?: boolean; idempotent?: boolean; noHint?: boolean } = {}) {
  const name = options.name ?? "search";
  const connector = { id: "connector", kind: "remote", name: "Leif", slug: "leif", url: options.url ?? endpoint,
    authMode: "user_secret", enabled: true, transport: "auto", detectedTransport: "streamable_http", configVersion: 1 } as ConnectorRow;
  const row = { name, modelName: "leif__" + name, description: "Test", inputSchema: { type: "object" },
    annotations: { readOnlyHint: options.noHint ? undefined : options.read, destructiveHint: options.unsafe, idempotentHint: options.idempotent },
    toolClass: options.read ? "read" : "write", categories: options.read ? [] : ["send_external"], reviewed: !options.unreviewed, contentHash: "v1",
    reviewedHash: options.changed ? "v0" : "v1" } as unknown as ConnectorToolRow;
  const rule = vi.fn(async () => ({ enabled: true, rule: "allow" }));
  service = new ConnectorService({ config: { connectors: { connectTimeoutMs: 2000, sessionIdleMs: 60_000,
    toolTimeoutMs: 2000, resultMaxChars: 2000 } }, gateway: { effectiveRule: rule } } as unknown as AppContext);
  vi.spyOn(service, "load").mockResolvedValue(connector);
  vi.spyOn(service, "credentials").mockResolvedValue({ headers: {}, env: {} });
  vi.spyOn(service, "connection").mockResolvedValue(undefined);
  const tool = service.toolFromRow(row, connector);
  const resolve = vi.spyOn(service, "resolveForBot").mockResolvedValue({
    tool, connector, refusal: null, refusalCode: "connector_needs_auth", needsAuth: false,
  });
  const control = new AbortController();
  const ctx = { ownerId: "owner", botId: "bot", signal: control.signal } as ToolContext;
  const call = () => tool.execute({ q: "test" }, ctx);
  const opening = vi.fn<() => Response | undefined>();
  const send = vi.fn<(id: number) => Response | undefined>();
  vi.stubGlobal("fetch", async (_input: unknown, init?: RequestInit) => {
    if (init?.method !== "POST") return new Response(null, { status: 404 });
    const { method, params, id } = JSON.parse(String(init.body));
    // Aborting a request sends a separate JSON-RPC notification. Count only
    // actual tools/call requests when checking whether a search was retried.
    if (method === "notifications/initialized" || method === "notifications/cancelled")
      return new Response(null, { status: 202 });
    if (method === "initialize") return opening() ?? Response.json({ jsonrpc: "2.0", id, result: {
      protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" },
    } });
    if (method !== "tools/call") throw new Error("Unexpected MCP method: " + method);
    return send(id) ?? Response.json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "OK" }] } });
  });
  return { call, send, opening, resolve, rule, control };
}

it.each([502, 503, 504])("retries a reviewed Leif search once after HTTP %i", async status => {
  const { call, send, resolve } = setup();
  send.mockReturnValueOnce(new Response("Bad Gateway", { status }));
  expect(await call()).toBe("OK");
  expect(send).toHaveBeenCalledTimes(2);
  expect(resolve).toHaveBeenCalledWith("bot", "owner", "leif__search");
});

it("recovers a failed connection even when the fallback SSE endpoint responds 404", async () => {
  const { call, send, opening } = setup();
  opening.mockImplementationOnce(() => { throw new TypeError("fetch failed"); });
  expect(await call()).toBe("OK");
  expect(opening).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledTimes(1);
});

it.each([{ name: "update_source" }, { url: "https://example.test/mcp" }, { changed: true }])(
  "does not retry a write, different endpoint or changed definition (%o)", async options => {
    const { call, send, resolve } = setup(options);
    send.mockReturnValueOnce(new Response("Bad Gateway", { status: 502 }));
    await expect(call()).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
    expect(resolve).not.toHaveBeenCalled();
  },
);

it("does not mistake a 4xx for a gateway failure", async () => {
  const { call, send, resolve } = setup();
  send.mockReturnValueOnce(new Response("Bad Gateway", { status: 400 }));
  await expect(call()).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
  expect(resolve).not.toHaveBeenCalled();
});

it("does not mistake an application error with a reserved code for a real disconnect", async () => {
  const { call, send, resolve } = setup();
  send.mockImplementationOnce(id => Response.json({
    jsonrpc: "2.0", id, error: { code: -32000, message: "Bad Gateway" },
  }));
  await expect(call()).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
  expect(resolve).not.toHaveBeenCalled();
});

it("shares the retry limit with stale-session recovery", async () => {
  const { call, send } = setup();
  send.mockReturnValueOnce(new Response(null, { status: 404 })).mockReturnValueOnce(new Response(null, { status: 502 }));
  await expect(call()).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(2);
});

it("drops a stale session without replaying a write that may already have reached the server", async () => {
  const { call, send, opening } = setup({ name: "upload_image", url: "https://yrzhxuzgfucoyarmxcee.supabase.co/functions/v1/mcp" });
  send.mockReturnValueOnce(new Response(null, { status: 404 }));
  await expect(call()).rejects.toThrow("Kontrollera om åtgärden utfördes");
  expect(send).toHaveBeenCalledTimes(1);
  expect(opening).toHaveBeenCalledTimes(1);
  expect(service.pool.size).toBe(0);
});

it("does not repeat a search after a permission change", async () => {
  const { call, send, rule } = setup();
  send.mockReturnValueOnce(new Response(null, { status: 502 }));
  rule.mockResolvedValue({ enabled: false, rule: "block" });
  await expect(call()).rejects.toThrow("läsbehörighet");
  expect(send).toHaveBeenCalledTimes(1);
});

it("honors a stop before a second attempt", async () => {
  const { call, send, control, resolve } = setup();
  send.mockImplementationOnce(() => {
    control.abort();
    return new Response(null, { status: 502 });
  });
  await expect(call()).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
  expect(resolve).not.toHaveBeenCalled();
});

const generic = { name: "lookup", url: "https://example.test/mcp", read: true };

it("checks access again after reconnecting if permissions changed during initialization", async () => {
  const { call, send, opening, rule } = setup(generic);
  send.mockReturnValueOnce(new Response(null, { status: 404 }));
  opening.mockReturnValueOnce(undefined).mockImplementationOnce(() => {
    rule.mockResolvedValue({ enabled: false, rule: "block" });
    return undefined;
  });
  await expect(call()).rejects.toThrow("läsbehörighet");
  expect(opening).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledTimes(1);
});

it("does not reconnect if access was withdrawn before the retry", async () => {
  const { call, send, opening, rule } = setup(generic);
  send.mockReturnValueOnce(new Response(null, { status: 404 }));
  rule.mockResolvedValue({ enabled: false, rule: "block" });
  await expect(call()).rejects.toThrow("läsbehörighet");
  expect(opening).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledTimes(1);
});

it("recovers a verified read on an unrelated MCP server without a second model turn", async () => {
  const { call, send, resolve, rule } = setup(generic);
  send.mockReturnValueOnce(new Response(null, { status: 503 }));
  expect(await call()).toBe("OK");
  expect(send).toHaveBeenCalledTimes(2);
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(rule).toHaveBeenCalledTimes(1);
});

it.each([{ changed: true }, { unsafe: true }, { read: false }, { idempotent: false }, { unreviewed: true }, { noHint: true },
  { name: "slack_read_thread", noHint: true }, { name: "slack_send_message" },
  { name: "unpublish_post", url: "https://relay.notisen.se/mcp" },
  { name: "replace_post_image", url: "https://relay.notisen.se/mcp" },
  { name: "edit_published_post", url: "https://relay.notisen.se/mcp" },
  { name: "search", url: endpoint, idempotent: false }, { name: "search", url: endpoint, read: false },
  { name: "add_source", url: endpoint }, { name: "update_article", url: "https://notisen.se/api/mcp" }])(
  "never repeats a tool without a matching, safe read contract (%o)", async change => {
    const { call, send } = setup({ ...generic, ...change });
    send.mockReturnValueOnce(new Response(null, { status: 503 }));
    await expect(call()).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
  },
);

it("does not repeat a read when the reviewed classification changed during the delay", async () => {
  const { call, send, resolve } = setup(generic);
  send.mockReturnValueOnce(new Response(null, { status: 502 }));
  const previous = await resolve("bot", "owner", "leif__lookup");
  resolve.mockResolvedValueOnce({ ...previous!, tool: { ...previous!.tool, toolClass: "write" } });
  await expect(call()).rejects.toThrow("läsbehörighet");
  expect(send).toHaveBeenCalledTimes(1);
});
