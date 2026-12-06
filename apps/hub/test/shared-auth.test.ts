import { AdminConnectorSchema, ConnectorSchema } from "@redaktionen/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectorConnections } from "../src/db/schema.js";
import { addConnector as addRaw, review, toolCall } from "./support/connectors.js";
import { type FakeMcpServer, startFakeMcp } from "./support/fake-mcp.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

let t: TestHub;
let fake: FakeMcpServer;
let martin: Client;
let fredrik: Client;

beforeAll(async () => {
  t = await startHub();
  fake = await startFakeMcp();
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
});
afterAll(async () => {
  await t.close();
  await fake.stop();
});
beforeEach(() => t.script.reset());

/** Adds a connector and reviews list_notes as a read tool (unreviewed tools ask first). */
async function addConnector(admin: Client, server: FakeMcpServer, auth?: Record<string, unknown>) {
  const c = await addRaw(admin, server, auth);
  await review(admin, c.id, "list_notes", { toolClass: "read", categories: [] });
  return c;
}

const lastToolResult = (msgs: { role: string; content: unknown }[]) => String(msgs.filter((m) => m.role === "tool").at(-1)?.content ?? "");

describe("connectors with shared credentials (auth none / shared_secret)", () => {
  it("are connected for everyone without a click, and bot access still decides", async () => {
    const connector = await addConnector(martin, fake);
    const secretOne = await addConnector(martin, fake, { mode: "shared_secret", secret: "delad-nyckel" });
    for (const c of [connector, secretOne]) {
      const mine = ConnectorSchema.parse((await fredrik.get(`/connectors/${c.id}`)).body.connector);
      expect(mine).toMatchObject({ status: "connected", statusMessage: null });
    }
    // No row per person.
    const rows = await t.hub.ctx.db.select().from(connectorConnections).where(eq(connectorConnections.connectorId, connector.id));
    expect(rows).toHaveLength(0);

    // Bot access is off by default: nothing offered until the owner turns it on, no connect needed.
    const bot = await fredrik.createBot(t);
    const name = `${connector.slug}__list_notes`;
    t.script.push({ text: "Hej." });
    await fredrik.waitForRun((await fredrik.send(bot.id, "Hej")).runId!);
    expect(t.script.lastTools()).not.toContain(name);
    expect((await fredrik.put(`/bots/${bot.id}/connectors/${connector.id}`, { access: "read" })).status).toBe(200);
    t.script.push(toolCall(name), { text: "Klart." });
    const run = await fredrik.waitForRun((await fredrik.send(bot.id, "Lista")).runId!);
    expect(run.status).toBe("completed");
    expect(t.script.offered.at(-2)).toContain(name);
    expect(lastToolResult(t.script.requests.at(-1)!)).toContain("Anteckningar");
    const calls = (await fredrik.get(`/runs/${run.id}`)).body.toolCalls;
    expect(calls[0]).toMatchObject({ tool: name, outcome: "ok" });
    const botView = (await fredrik.get(`/bots/${bot.id}/connectors`)).body.connectors.find((c: { connector: { id: string } }) => c.connector.id === connector.id);
    expect(botView.connector.status).toBe("connected");
    expect(botView.tools.find((x: { name: string }) => x.name === name).offered).toBe(true);
  });

  it("cannot be disconnected; connect is accepted and stores nothing", async () => {
    const connector = await addConnector(martin, fake);
    const res = await fredrik.del(`/connectors/${connector.id}/connection`);
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/gemensam inloggning/);
    const con = await fredrik.post(`/connectors/${connector.id}/connect`, {});
    expect(con.status).toBe(200);
    expect(con.body.connector.status).toBe("connected");
    expect(await t.hub.ctx.db.select().from(connectorConnections).where(eq(connectorConnections.connectorId, connector.id))).toHaveLength(0);
    // Switched off by an admin: disabled, as before.
    await martin.patch(`/admin/connectors/${connector.id}`, { enabled: false });
    expect((await fredrik.get(`/connectors/${connector.id}`)).body.connector.status).toBe("disabled");
  });

  it("old per-person rows (even needs_auth) change nothing", async () => {
    const connector = await addConnector(martin, fake);
    const bot = await fredrik.createBot(t);
    await fredrik.put(`/bots/${bot.id}/connectors/${connector.id}`, { access: "read" });
    await t.hub.ctx.db
      .insert(connectorConnections)
      .values({ connectorId: connector.id, userId: fredrik.user.id, status: "needs_auth", statusMessage: "Gammal rad." });
    expect((await fredrik.get(`/connectors/${connector.id}`)).body.connector).toMatchObject({ status: "connected", statusMessage: null });
    expect((await fredrik.get(`/bots/${bot.id}`)).body.bot.connectorsNeedingAuth).toEqual([]);
    expect((await fredrik.get("/inbox")).body.items.some((i: { kind: string; connectorId?: string }) => i.connectorId === connector.id)).toBe(false);
    const name = `${connector.slug}__list_notes`;
    t.script.push(toolCall(name), { text: "Klart." });
    const run = await fredrik.waitForRun((await fredrik.send(bot.id, "Lista")).runId!);
    expect((await fredrik.get(`/runs/${run.id}`)).body.toolCalls[0]).toMatchObject({ outcome: "ok" });
    // Disconnect is still refused and leaves the old row alone.
    expect((await fredrik.del(`/connectors/${connector.id}/connection`)).status).toBe(400);
    const rows = await t.hub.ctx.db
      .select()
      .from(connectorConnections)
      .where(and(eq(connectorConnections.connectorId, connector.id), eq(connectorConnections.userId, fredrik.user.id)));
    expect(rows).toHaveLength(1);
  });
});

describe("auth.prefix: omitted or null = default, \"\" = none", () => {
  async function headerSent(prefix: unknown, headerName?: string): Promise<{ prefix: string | null; header: string | undefined }> {
    const auth: Record<string, unknown> = { mode: "shared_secret", secret: "s3cret" };
    if (prefix !== "omit") auth.prefix = prefix;
    if (headerName) auth.headerName = headerName;
    const created = AdminConnectorSchema.parse(await addConnector(martin, fake, auth));
    const bot = await martin.createBot(t);
    await martin.put(`/bots/${bot.id}/connectors/${created.id}`, { access: "read" });
    fake.authHeaders.length = 0;
    t.script.push(toolCall(`${created.slug}__list_notes`), { text: "Ok." });
    await martin.waitForRun((await martin.send(bot.id, "Lista")).runId!);
    return { prefix: created.auth.prefix, header: fake.authHeaders.at(-1) };
  }

  it("Authorization: omitted and null send Bearer, empty string sends the value as is", async () => {
    expect(await headerSent("omit")).toEqual({ prefix: "Bearer", header: "Bearer s3cret" });
    expect(await headerSent(null)).toEqual({ prefix: "Bearer", header: "Bearer s3cret" });
    expect(await headerSent("")).toEqual({ prefix: "", header: "s3cret" });
    expect(await headerSent("Token")).toEqual({ prefix: "Token", header: "Token s3cret" });
  });

  it("another header: the default is no prefix", async () => {
    const created = AdminConnectorSchema.parse(await addConnector(martin, fake, { mode: "shared_secret", secret: "x", headerName: "X-Api-Key" }));
    expect(created.auth).toMatchObject({ headerName: "X-Api-Key", prefix: "" });
    const withNull = AdminConnectorSchema.parse(await addConnector(martin, fake, { mode: "shared_secret", secret: "x", headerName: "X-Api-Key", prefix: null }));
    expect(withNull.auth.prefix).toBe("");
  });

  it("update: omitted keeps, null resets to the default, \"\" removes; modes without a header show null", async () => {
    const c = AdminConnectorSchema.parse(await addConnector(martin, fake, { mode: "shared_secret", secret: "x", prefix: "Token" }));
    const patch = async (auth: Record<string, unknown>) =>
      AdminConnectorSchema.parse((await martin.patch(`/admin/connectors/${c.id}`, { auth: { mode: "shared_secret", ...auth } })).body.connector).auth.prefix;
    expect(await patch({})).toBe("Token");
    expect(await patch({ prefix: "" })).toBe("");
    expect(await patch({})).toBe("");
    expect(await patch({ prefix: null })).toBe("Bearer");
    const none = AdminConnectorSchema.parse(await addConnector(martin, fake));
    expect(none.auth.prefix).toBeNull();
  });
});
