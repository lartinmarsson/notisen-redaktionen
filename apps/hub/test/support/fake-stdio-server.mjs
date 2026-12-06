// A fake MCP server over stdio, started by the hub as a command connector in tests.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const server = new McpServer({ name: "fake-stdio", version: "1.0.0" });
server.registerTool(
  "whoami",
  { description: "Säger vems nyckel processen fick.", annotations: { readOnlyHint: true } },
  async () => ({
    content: [{ type: "text", text: `nyckel=${process.env.FAKE_KEY ?? "ingen"} statisk=${process.env.STATIC_VALUE ?? "ingen"} pid=${process.pid}` }],
  }),
);
await server.connect(new StdioServerTransport());
