import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { BotToolsResponseSchema, type AdminConnector } from "@redaktionen/shared";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectorConnections, connectors } from "../src/db/schema.js";
import { addConnector, enable, modelName, review, toolCall } from "./support/connectors.js";
import { type FakeMcpServer, startFakeMcp } from "./support/fake-mcp.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

// The Gmail id and attachment id deliberately exist in BOTH inboxes. A wrong
// choice could return a valid response with somebody else's file, not just 404.
const messageId = "18f123456789abcd";
const scope = "https://www.googleapis.com/auth/gmail.readonly";
let t: TestHub;
let owner: Client;
let botId: string;
let mcp: FakeMcpServer;
let gmail: Server;
let personal: AdminConnector;
let desk: AdminConnector;
let readDesk: string;
let readPersonal: string;
const seen: string[] = [];
let deskStatus = 200;

beforeAll(async () => {
  gmail = createServer((req, res) => {
    const auth = req.headers.authorization;
    const inbox = auth === "Bearer key-desk" ? "desk" : auth === "Bearer key-personal" ? "personal" : "unknown";
    seen.push(inbox);
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (inbox === "unknown") return send(401, {});
    if (inbox === "desk" && deskStatus !== 200) return send(deskStatus, {});
    const url = new URL(req.url ?? "", "http://127.0.0.1");
    const path = `/gmail/v1/users/me/messages/${messageId}`;
    if (url.pathname === path) {
      return send(200, {
        id: messageId,
        payload: { parts: [{ filename: `${inbox}.txt`, mimeType: "text/plain", body: { attachmentId: "file" } }] },
      });
    }
    if (url.pathname === `${path}/attachments/file`) return send(200, { data: Buffer.from(inbox).toString("base64url") });
    return send(404, {});
  });
  await new Promise<void>((resolve) => gmail.listen(0, "127.0.0.1", resolve));
  mcp = await startFakeMcp({
    auth: "keys",
    keys: { "key-desk": "desk", "key-personal": "personal" },
    extraTools: [{ name: "get_message", description: "Hämta mejl.", params: ["id", "messageId", "message_id"], readOnly: true, openWorld: false }],
  });
  t = await startHub({ config: { gmailApiUrl: `http://127.0.0.1:${(gmail.address() as AddressInfo).port}` } });
  owner = await t.login("Martin");
  botId = (await owner.createBot(t, { selfCheck: "off", toolLoading: "all", startWithoutApps: true })).id;
  async function inbox(key: string) {
    const c = await addConnector(owner, mcp, { mode: "user_secret" });
    await enable(owner, botId, c.id, "read", key);
    await review(owner, c.id, "get_message", { toolClass: "read", categories: [] });
    return c;
  }
  personal = await inbox("key-personal");
  desk = await inbox("key-desk");
  readDesk = await modelName(owner, desk.id, "get_message");
  readPersonal = await modelName(owner, personal.id, "get_message");
  // Keep the discovered MCP catalog but stub every network entry point BEFORE
  // changing the stored endpoints. Only the fake REST endpoint receives requests.
  const { pool } = t.hub.ctx.connectors;
  pool.warm = async () => {};
  pool.listTools = async () => [];
  pool.callTool = async () => ({ content: [{ type: "text", text: JSON.stringify({ id: messageId }) }] });
  for (const c of [personal, desk]) {
    await t.hub.ctx.db.update(connectors).set({ url: "https://gmailmcp.googleapis.com/mcp/v1self", authMode: "oauth" }).where(eq(connectors.id, c.id));
    await t.hub.ctx.db.update(connectorConnections).set({ scope, accessTokenEnc: sql`${connectorConnections.secretEnc}`, secretEnc: null }).where(and(
      eq(connectorConnections.connectorId, c.id), eq(connectorConnections.userId, owner.user.id),
    ));
  }
});

afterAll(async () => {
  for (const c of [desk, personal]) if (c) await owner.del(`/admin/connectors/${c.id}`);
  await t?.close();
  await mcp?.stop();
  await new Promise((resolve) => gmail.close(resolve));
});
beforeEach(() => {
  t.script.reset();
  seen.length = 0;
  deskStatus = 200;
});

async function fetchAttachments(connectorSlug?: string, ...reads: ReturnType<typeof toolCall>[]) {
  t.script.push(...reads, toolCall("gmail_get_attachments", { messageId, ...(connectorSlug && { connectorSlug }) }), { text: "Klart." });
  const run = await owner.waitForRun((await owner.send(botId, "Hämta bilagorna till mejlet.")).runId!);
  expect(run.status).toBe("completed");
  return t.script.requests.at(-1)!.filter((m) => m.role === "tool").at(-1)!.content;
}

describe("Gmail attachment routing", () => {
  it("reports the model's attachment access on GET and PUT as named inbox grants change", async () => {
    const bot = await owner.createBot(t, { selfCheck: "off", toolLoading: "all", startWithoutApps: true });
    const base = "/bots/" + bot.id;
    const tool = "gmail_get_attachments";
    const access = async (c: AdminConnector, value: "read" | "off") => {
      expect((await owner.put(base + "/connectors/" + c.id, { access: value })).status).toBe(200);
    };
    const check = async (offered: boolean) => {
      const { tools } = BotToolsResponseSchema.parse((await owner.get(base + "/tools")).body);
      const attachment = tools.find(x => x.name === tool);
      expect(attachment).toMatchObject({ offered, unavailableReason: offered ? null : expect.stringContaining("Gmail") });
      t.script.push({ text: "Hej." });
      const run = await owner.waitForRun((await owner.send(bot.id, "Hej")).runId!);
      expect(run.status).toBe("completed");
      expect(t.script.offered.at(-1)!.includes(tool)).toBe(offered);
    };

    await check(false); // connected for the owner, but not granted to this bot
    const path = base + "/tools/" + tool;
    expect((await owner.put(path, { enabled: true })).body.tool.offered).toBe(false);
    await access(desk, "read");
    await check(true); // the named editorial account alone suffices
    expect((await owner.put(path, { enabled: false })).body.tool.offered).toBe(false);
    expect((await owner.put(path, { enabled: true })).body.tool.offered).toBe(true);
    await access(personal, "read");
    await access(desk, "off");
    await check(true); // a separate granted account remains
    await access(personal, "off");
    await check(false);
    expect(seen).toHaveLength(0);
  });

  it("uses the chosen mailbox for both metadata and file even if another mailbox has the same message id", async () => {
    expect(await fetchAttachments(desk.slug)).toContain("desk.txt");
    expect(t.script.offered[0]).toContain("gmail_get_attachments");
    expect(seen).toEqual(["desk", "desk"]);
  });

  it.each(["messageId", "message_id", "id"])("binds a read by %s to the same connector without another model call", async (key) => {
    expect(await fetchAttachments(undefined, toolCall(readDesk, { [key]: messageId }))).toContain("desk.txt");
    expect(seen).toEqual(["desk", "desk"]);
  });

  it("never guesses from previous runs, or from the last read of a different message", async () => {
    expect(await fetchAttachments(undefined, toolCall(readDesk, { id: "18f0000000000000" }))).toContain("connectorSlug");
    expect(seen).toEqual([]);
  });

  it("stops a conflicting slug before obtaining the other inbox's mail", async () => {
    expect(await fetchAttachments(personal.slug, toolCall(readDesk, { messageId }))).toContain("connectorSlug");
    expect(seen).toEqual([]);
  });

  it("requires a choice if both inboxes were read for this message id", async () => {
    expect(await fetchAttachments(undefined, toolCall(readPersonal, { messageId }), toolCall(readDesk, { messageId }))).toContain("connectorSlug");
    expect(seen).toEqual([]);
  });

  it("never falls through to the other inbox when the requested bot access is off", async () => {
    const path = `/bots/${botId}/connectors/${desk.id}`;
    expect((await owner.put(path, { access: "off" })).status).toBe(200);
    try {
      expect(await fetchAttachments(desk.slug)).toContain("läsåtkomst");
      expect(seen).toEqual([]);
    } finally {
      expect((await owner.put(path, { access: "read" })).status).toBe(200);
    }
  });

  it("cannot use a connector that needs a fresh login", async () => {
    const where = and(eq(connectorConnections.connectorId, desk.id), eq(connectorConnections.userId, owner.user.id));
    await t.hub.ctx.db.update(connectorConnections).set({ status: "needs_auth" }).where(where);
    try {
      expect(await fetchAttachments(desk.slug)).toContain("läsåtkomst");
      expect(seen).toEqual([]);
    } finally {
      await t.hub.ctx.db.update(connectorConnections).set({ status: "connected" }).where(where);
    }
  });

  it("respects disabled connectors even with valid scopes and a connected account", async () => {
    await t.hub.ctx.db.update(connectors).set({ enabled: false }).where(eq(connectors.id, desk.id));
    try {
      expect(await fetchAttachments(desk.slug)).toContain("läsåtkomst");
      expect(seen).toEqual([]);
    } finally {
      await t.hub.ctx.db.update(connectors).set({ enabled: true }).where(eq(connectors.id, desk.id));
    }
  });

  it("ignores another Workspace connector even with the same Gmail read scope", async () => {
    await t.hub.ctx.db.update(connectors).set({ url: "https://drivemcp.googleapis.com/mcp/v1self" }).where(eq(connectors.id, desk.id));
    try {
      expect(await fetchAttachments(desk.slug)).toContain("läsåtkomst");
      expect(seen).toEqual([]);
    } finally {
      await t.hub.ctx.db.update(connectors).set({ url: "https://gmailmcp.googleapis.com/mcp/v1self" }).where(eq(connectors.id, desk.id));
    }
  });

  it.each([401, 403, 404])("never tries the other mailbox after HTTP %s", async (status) => {
    deskStatus = status;
    expect(await fetchAttachments(desk.slug)).toContain(status === 404 ? "Mejlet eller bilagan finns inte" : `HTTP ${status}`);
    expect(seen).toEqual(["desk"]);
  });
});
