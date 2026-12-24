import { afterEach, expect, it, vi } from "vitest";
import type { ConnectorConfig } from "../src/config.js";
import { McpPool, type PoolDeps } from "../src/connectors/pool.js";
import { NeedsAuthError, type ConnectorRow } from "../src/connectors/types.js";

const row = { id: "leif", name: "Leif", kind: "remote", url: "https://example.test/mcp",
  enabled: true, transport: "streamable_http", configVersion: 1, authMode: "user_secret" } as ConnectorRow;
const config = { connectTimeoutMs: 2000, sessionIdleMs: 60_000, maxTools: 10 } as ConnectorConfig;
const tool = (name: string) => ({ name, inputSchema: { type: "object" } });
const passive = { passive: true };
let pool: McpPool;

// Use the real MCP client and transport. All protocol traffic stays in memory.
function server(list: (cursor?: string) => object, notify = false, overrides: Partial<PoolDeps> = {}) {
  const credentials = vi.fn<PoolDeps["credentials"]>(async () => ({ headers: {}, env: {} }));
  const onUnauthorized = vi.fn<PoolDeps["onUnauthorized"]>(async () => { throw new NeedsAuthError(row.id, "owner", "401"); });
  const onToolsChanged = vi.fn<PoolDeps["onToolsChanged"]>();
  const methods: string[] = [];
  vi.stubGlobal("fetch", async (_input: unknown, init?: RequestInit) => {
    if (init?.method === "DELETE") methods.push("DELETE");
    if (init?.method !== "POST") return new Response(null, { status: 405 });
    const { method, params, id } = JSON.parse(String(init.body));
    methods.push(method);
    if (method === "notifications/initialized") return new Response(null, { status: 202 });
    const result = method === "initialize" ? {
      protocolVersion: params.protocolVersion, capabilities: { tools: { listChanged: true } },
      serverInfo: { name: "fake", version: "1" },
    } : list(params?.cursor);
    if (result instanceof Response) return result;
    const reply = { jsonrpc: "2.0", id, result };
    if (notify && method === "tools/list") {
      notify = false;
      return Response.json([reply, { jsonrpc: "2.0", method: "notifications/tools/list_changed" }]);
    }
    return Response.json(reply, { headers: { "mcp-session-id": "possibly-shared" } });
  });
  pool = new McpPool(config, { loadConnector: async () => row, credentials, onUnauthorized, onToolsChanged,
    onTransportDetected: vi.fn(), ...overrides });
  return { credentials, onUnauthorized, onToolsChanged, methods };
}

afterEach(async () => {
  await pool.shutdown();
  vi.unstubAllGlobals();
});

it("still reconnects once to list tools when a session has expired", async () => {
  let expired = true;
  const fake = server(() => {
    if (!expired) return { tools: [tool("search")] };
    expired = false;
    return new Response(null, { status: 404 });
  });
  expect(await pool.listTools(row.id, "owner")).toEqual([tool("search")]);
  expect(fake.methods.filter(method => method === "initialize")).toHaveLength(2);
  expect(fake.methods.filter(method => method === "tools/list")).toHaveLength(2);
});

it("discovers all ten tools across pages without issuing an action or retaining a live session", async () => {
  const tools = Array.from({ length: 10 }, (_, i) => tool("item_" + i));
  const fake = server(cursor => cursor ? { tools: tools.slice(7) } : { tools: tools.slice(0, 7), nextCursor: "next" }, true);
  expect(await pool.listTools(row.id, "owner", passive)).toEqual(tools);
  expect(fake.methods).toEqual(["initialize", "notifications/initialized", "tools/list", "tools/list"]);
  expect(fake.credentials.mock.calls.every(([, user, mode]) => user === "owner" && mode?.passive)).toBe(true);
  expect(fake.onToolsChanged).not.toHaveBeenCalled();
  expect(pool.size).toBe(0);
});

it("keeps a second-page 401 passive, preserving the owner's existing session and its ordinary authentication handling", async () => {
  let deny = false;
  const fake = server(cursor => cursor ? new Response(null, { status: 401 }) :
    { tools: [tool("search")], nextCursor: deny ? "next" : undefined });
  await pool.listTools(row.id, "owner");
  deny = true;
  await expect(pool.listTools(row.id, "owner", passive)).rejects.toThrow();
  expect(fake.onUnauthorized).not.toHaveBeenCalled();
  expect(pool.has(row.id, "owner")).toBe(true);
  await expect(pool.listTools(row.id, "owner")).rejects.toThrow();
  expect(fake.onUnauthorized).toHaveBeenCalledWith(row, "owner", false, { passive: false });
  expect(fake.methods.filter(method => method === "initialize")).toHaveLength(2);
});

it("rejects partial, oversized, empty and duplicate lists on automatic discovery", async () => {
  let page = 0;
  let reply = () => ({ tools: [tool("item_" + ++page)], nextCursor: "repeat" });
  server(() => reply());
  for (const getPage of [
    () => ({ tools: [tool("item_" + ++page)], nextCursor: "repeat" }),
    () => ({ tools: [], nextCursor: String(++page) }),
    () => ({ tools: Array.from({ length: 11 }, (_, i) => tool("item_" + i)), nextCursor: "" }),
    () => ({ tools: [], nextCursor: "" }),
    () => ({ tools: [tool("same"), tool("same")], nextCursor: "" }),
  ]) {
    reply = getPage;
    await expect(pool.listTools(row.id, "owner", passive)).rejects.toThrow("fullständig verktygslista");
  }
});

it("fetches every page before passing on a live list_changed notification", async () => {
  let first = true;
  const fake = server(cursor => {
    if (first) { first = false; return { tools: [tool("old")] }; }
    return cursor ? { tools: [tool("second")] } : { tools: [tool("first")], nextCursor: "next" };
  }, true);
  await pool.listTools(row.id, "owner");
  await vi.waitFor(() => expect(fake.onToolsChanged).toHaveBeenCalledWith(row.id, "owner", [tool("first"), tool("second")]));
});

it("routes a member's notification to creator discovery without retrieving that member's list again", async () => {
  const redirect = vi.fn(() => true);
  const fake = server(() => ({ tools: [tool("private")] }), true, { onToolsInvalidated: redirect });
  await pool.listTools(row.id, "member");
  await vi.waitFor(() => expect(redirect).toHaveBeenCalledWith(row));
  expect(fake.methods.filter(method => method === "tools/list")).toHaveLength(1);
  expect(fake.onToolsChanged).not.toHaveBeenCalled();
});

it("limits the entire passive connection even when SSE never supplies its endpoint", async () => {
  server(() => ({}), false, { loadConnector: async () => ({ ...row, transport: "sse" }) });
  const aborted = vi.fn();
  vi.stubGlobal("fetch", (_input: unknown, init?: RequestInit) => new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener("abort", () => { aborted(); reject(init.signal?.reason); }, { once: true });
  }));
  vi.useFakeTimers();
  try {
    const result = expect(pool.listTools(row.id, "owner", passive)).rejects.toThrow("Tidsgränsen");
    await vi.advanceTimersByTimeAsync(config.connectTimeoutMs + 1);
    await result;
    expect(aborted).toHaveBeenCalled();
    expect(pool.size).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it.each(["warm", "write"] as const)("releases a stalled SSE %s connection without replaying an action", async (mode) => {
  let stalled = true;
  const fake = server(() => ({ tools: [tool("search")] }), false, {
    loadConnector: async () => ({ ...row, transport: stalled ? "sse" : "streamable_http" }),
  });
  const normal = globalThis.fetch;
  const aborted = vi.fn();
  const hang = vi.fn((_input: unknown, init?: RequestInit) => new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener("abort", () => { aborted(); reject(init.signal?.reason); }, { once: true });
  }));
  vi.stubGlobal("fetch", hang);
  vi.useFakeTimers();
  try {
    const pending = mode === "warm"
      ? pool.warm(row.id, "owner")
      : pool.callTool(row.id, "owner", "add_source", {}, new AbortController().signal);
    const result = expect(pending).rejects.toThrow("Tidsgränsen för SSE-anslutningen");
    await vi.advanceTimersByTimeAsync(config.connectTimeoutMs + 1);
    await result;
    expect(hang).toHaveBeenCalledTimes(1);
    expect(aborted).toHaveBeenCalledOnce();
    expect(pool.size).toBe(0);
    expect(fake.onUnauthorized).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
  // The next explicit request for this same user must get a fresh connection.
  stalled = false;
  vi.stubGlobal("fetch", normal);
  expect(await pool.listTools(row.id, "owner")).toEqual([tool("search")]);
  expect(fake.methods).toEqual(["initialize", "notifications/initialized", "tools/list"]);
});
