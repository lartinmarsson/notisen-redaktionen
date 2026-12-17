import { randomUUID } from "node:crypto";
import { afterAll, expect, it, vi } from "vitest";
import { formatToolResult } from "../src/connectors/result.js";
import { ConnectorService } from "../src/connectors/service.js";
import type { ConnectorRow, ConnectorToolRow } from "../src/connectors/types.js";
import type { AppContext } from "../src/context.js";
import type { ToolContext } from "../src/gateway/types.js";

const limit = 20_000;
const app = { config: { connectors: { resultMaxChars: limit, sessionIdleMs: 60_000 } } } as unknown as AppContext;
const service = new ConnectorService(app);
const remote = vi.spyOn(service.pool, "callTool").mockResolvedValue(null);
afterAll(async () => {
  remote.mockRestore();
  await service.pool.shutdown();
});

const ctx = { ownerId: randomUUID(), signal: new AbortController().signal } as ToolContext;
const endpoint = "https://notisen.se/api/mcp";
const id = randomUUID();
const long = "x".repeat(limit + 1) + "OMITTED_BODY";
const live = { content_html: long, id, status: "published", visible_to_readers: true,
  category: "sverige", url: "https://notisen.se/sverige/ett-uppslag" };
const payload = (data: unknown) => ({ content: [{ type: "text", text: JSON.stringify(data) }] });

function tool(name: string, url = endpoint, reviewedHash = "v1") {
  return service.toolFromRow({
    name, modelName: "riks__" + name, description: "Test", inputSchema: { type: "object" }, annotations: {},
    toolClass: name === "get_article" ? "read" : "write", categories: [], reviewed: true, reviewedHash, contentHash: "v1",
  } as unknown as ConnectorToolRow, { id: randomUUID(), name: "Riks", slug: "riks", kind: "remote", url } as ConnectorRow);
}

it.each(["get_article", "create_article"])("keeps a verified %s receipt without expanding the text result", async name => {
  const read = name === "get_article";
  const result = read ? payload({ article: live }) :
    { structuredContent: { article: { content_html: long, id, status: "draft" } } };
  remote.mockResolvedValueOnce(result);
  const out = await tool(name).execute(read ? { id } : { status: "draft" }, ctx);
  expect(out).toMatchObject({
    text: formatToolResult(result, limit).text,
    articleReceipt: { ownerId: ctx.ownerId, site: "riks", article: id, action: read ? "inspect" : "draft" },
  });
  expect(JSON.stringify(out)).not.toContain("OMITTED_BODY");
});

it("keeps unknown, mismatched and unreviewed replies inconclusive, and caps errors", async () => {
  const valid = payload({ article: live });
  for (const [reader, result] of [
    [tool("get_article", "https://example.test/mcp"), valid],
    [tool("get_article", endpoint, "old"), valid],
    [tool("get_article"), payload({ article: { ...live, id: randomUUID() } })],
    [tool("get_article"), payload({ article: live, success: false })],
    [tool("get_article"), { content: [{ type: "text", text: JSON.stringify({ article: live }) + "?" }] }],
  ] as const) {
    remote.mockResolvedValueOnce(result);
    expect(await reader.execute({ id }, ctx)).toBe(formatToolResult(result, limit).text);
  }
  remote.mockResolvedValueOnce({ ...valid, isError: true });
  await expect(tool("get_article").execute({ id }, ctx)).rejects.toMatchObject({
    code: "connector_error", message: "Riks svarade med ett fel: " + formatToolResult(valid, limit).text,
  });
});
