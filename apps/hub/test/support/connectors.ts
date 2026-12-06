import type { AdminConnector } from "@redaktionen/shared";
import { expect } from "vitest";
import type { Client, TestHub } from "./harness.js";
import type { FakeMcpServer } from "./fake-mcp.js";

let counter = 0;

/** Creates a remote connector for a fake server through the admin API. */
export async function addConnector(
  admin: Client,
  fake: FakeMcpServer,
  auth: Record<string, unknown> = { mode: "none" },
  extra: Record<string, unknown> = {},
): Promise<AdminConnector> {
  counter += 1;
  const res = await admin.post("/admin/connectors", {
    name: `Testapp ${Date.now().toString(36)}${counter}`,
    slug: `t${Date.now().toString(36).slice(-8)}${counter}`,
    kind: "remote",
    url: fake.mcpUrl,
    auth,
    ...extra,
  });
  if (res.status !== 201) throw new Error(`addConnector failed: ${JSON.stringify(res.body)}`);
  return res.body.connector as AdminConnector;
}

export async function tools(admin: Client, connectorId: string) {
  const res = await admin.get(`/admin/connectors/${connectorId}/tools`);
  expect(res.status).toBe(200);
  return res.body.tools as { id: string; name: string; modelName: string; reviewed: boolean; effectiveClass: string; effectiveCategories: string[] }[];
}

export async function review(admin: Client, connectorId: string, toolName: string, body: Record<string, unknown> = {}) {
  const t = (await tools(admin, connectorId)).find((x) => x.name === toolName)!;
  const res = await admin.patch(`/admin/connectors/${connectorId}/tools/${t.id}`, { reviewed: true, ...body });
  expect(res.status).toBe(200);
  return res.body.tool;
}

export async function modelName(admin: Client, connectorId: string, toolName: string): Promise<string> {
  return (await tools(admin, connectorId)).find((x) => x.name === toolName)!.modelName;
}

/** Connects the person and gives the bot access. */
export async function enable(c: Client, botId: string, connectorId: string, access = "read_write", secret?: string) {
  const con = await c.post(`/connectors/${connectorId}/connect`, secret ? { secret } : {});
  if (con.status !== 200) throw new Error(`connect failed: ${JSON.stringify(con.body)}`);
  const acc = await c.put(`/bots/${botId}/connectors/${connectorId}`, { access });
  expect(acc.status).toBe(200);
}

export function toolCall(name: string, args: Record<string, unknown> = {}) {
  return { toolCalls: [{ name, args }] };
}

export type { TestHub };
