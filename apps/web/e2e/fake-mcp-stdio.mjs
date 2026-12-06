// A fake MCP server over stdio for the command-connector e2e test (the hub starts it).
// One tool, "hello", that answers with the GREETING environment variable the admin set.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer({ name: "fejk-stdio", version: "1.0.0" });
server.registerTool(
  "hello",
  {
    title: "Säg hej",
    description: "Hälsar med texten i miljövariabeln GREETING.",
    inputSchema: { name: z.string().optional() },
    annotations: { readOnlyHint: true },
  },
  async ({ name }) => ({ content: [{ type: "text", text: `${process.env.GREETING ?? "(ingen hälsning)"} ${name ?? ""}`.trim() }] }),
);
await server.connect(new StdioServerTransport());
