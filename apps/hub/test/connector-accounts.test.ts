import { AdminConnectorSchema, ConnectorSchema } from "@redaktionen/shared";
import { inArray, isNotNull } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectors } from "../src/db/schema.js";
import type { ChatMessage } from "../src/providers/types.js";
import { addConnector, review, toolCall, tools } from "./support/connectors.js";
import { type FakeMcpServer, startFakeMcp } from "./support/fake-mcp.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/**
 * Several accounts at one service: connectors on the same server address are slots of one app
 * (`appId`), an admin adds a slot by duplicating one, and each person names their own account.
 */

let t: TestHub;
let martin: Client; // admin
let fredrik: Client;
let first: FakeMcpServer;
let second: FakeMcpServer;
let keyed: FakeMcpServer;
/** Everything this file adds, removed again at the end (the test database is shared between files). */
const created: string[] = [];

const letters = () => Math.random().toString(36).replace(/[^a-z]/g, "").slice(0, 5) || "abcde";

beforeAll(async () => {
  t = await startHub();
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
  first = await startFakeMcp();
  second = await startFakeMcp();
  keyed = await startFakeMcp({ auth: "keys", keys: { "nyckel-jobb": "jobb", "nyckel-privat": "privat", "nyckel-fredrik": "fredrik" } });
  // A connector another test file left on a port this file happened to get again would be the
  // oldest on that address and so the app: start from clean addresses.
  const urls = [first, second, keyed].flatMap((s) => [s.mcpUrl, `${s.mcpUrl}/`]);
  await t.hub.ctx.db.delete(connectors).where(inArray(connectors.url, urls));
  // Each test file has its own SECRETS_KEY: a connector another file left with a stored secret cannot be
  // read here, and the admin list (which this file asks for) would fail on it.
  await t.hub.ctx.db.delete(connectors).where(isNotNull(connectors.secretsEnc));
});
afterAll(async () => {
  for (const id of created) await martin.del(`/admin/connectors/${id}`);
  await t.close();
  await first.stop();
  await second.stop();
  await keyed.stop();
});
beforeEach(() => t.script.reset());

const lastToolResult = (msgs: ChatMessage[]) =>
  [...msgs].reverse().find((m): m is Extract<ChatMessage, { role: "tool" }> => m.role === "tool")!.content;

async function add(server: FakeMcpServer, auth: Record<string, unknown> = { mode: "user_secret" }, extra: Record<string, unknown> = {}) {
  const connector = await addConnector(martin, server, auth, extra);
  created.push(connector.id);
  return connector;
}

async function personal(c: Client, connectorId: string) {
  const res = await c.get(`/connectors/${connectorId}`);
  expect(res.status).toBe(200);
  return ConnectorSchema.parse(res.body.connector);
}

async function listed(c: Client, connectorId: string) {
  const list = (await c.get("/connectors")).body.connectors as { id: string }[];
  return ConnectorSchema.parse(list.find((x) => x.id === connectorId));
}

describe("appId", () => {
  it("connectors on the same address are one app, the oldest of them; others are their own", async () => {
    const a = await add(first);
    const b = await add(first);
    // The same address with a trailing slash is the same server.
    const c = await add(first, { mode: "user_secret" }, { url: `${first.mcpUrl}/` });
    const other = await add(second);

    expect(AdminConnectorSchema.parse(a).appId).toBe(a.id);
    expect(b.appId).toBe(a.id);
    expect(c.appId).toBe(a.id);
    expect(other.appId).toBe(other.id);

    // The same in each person's own list, in the single read and in the admin list.
    for (const who of [martin, fredrik]) {
      expect((await listed(who, a.id)).appId).toBe(a.id);
      expect((await listed(who, b.id)).appId).toBe(a.id);
      expect((await listed(who, c.id)).appId).toBe(a.id);
      expect((await listed(who, other.id)).appId).toBe(other.id);
    }
    expect((await personal(fredrik, c.id)).appId).toBe(a.id);
    const adminRes = await martin.get("/admin/connectors");
    expect(adminRes.status, JSON.stringify(adminRes.body).slice(0, 400)).toBe(200);
    const adminList = adminRes.body.connectors as { id: string; appId: string }[];
    expect(adminList.find((x) => x.id === b.id)!.appId).toBe(a.id);
    // A bot's tool list carries it too (the app groups there as well).
    const bot = await martin.createBot(t);
    const groups = (await martin.get(`/bots/${bot.id}/connectors`)).body.connectors as { connector: { id: string; appId: string } }[];
    expect(groups.find((g) => g.connector.id === c.id)!.connector.appId).toBe(a.id);

    // Nothing is stored: when the oldest goes, the next oldest is the app.
    expect((await martin.del(`/admin/connectors/${a.id}`)).status).toBe(200);
    expect((await personal(martin, b.id)).appId).toBe(b.id);
    expect((await personal(martin, c.id)).appId).toBe(b.id);
    // Moved to another address, a slot joins what is there; being the older of the two, it is now that app.
    expect((await martin.patch(`/admin/connectors/${c.id}`, { url: second.mcpUrl })).status).toBe(200);
    expect((await personal(martin, c.id)).appId).toBe(c.id);
    expect((await personal(martin, other.id)).appId).toBe(c.id);
    expect((await personal(martin, b.id)).appId).toBe(b.id);
  });
});

describe("POST /admin/connectors/:id/duplicate", () => {
  it("copies configuration and reviews into a new slot nobody is connected to; the same person connects both with different keys", async () => {
    const src = await add(
      keyed,
      { mode: "user_secret", secretLabel: "Din nyckel" },
      { description: "Anteckningar per konto.", icon: { initial: "Ko", color: "#0f766e" }, headers: { "X-Static": "statisk-hemlighet-kopia" } },
    );
    const bot = await martin.createBot(t);
    expect((await martin.post(`/connectors/${src.id}/connect`, { secret: "nyckel-jobb" })).status).toBe(200);
    // CONNECTOR_AUTO_ACCESS is off in this file: access is given per bot.
    expect((await martin.put(`/bots/${bot.id}/connectors/${src.id}`, { access: "read_write" })).status).toBe(200);
    await review(martin, src.id, "list_notes", { toolClass: "read", categories: [] });
    const before = AdminConnectorSchema.parse((await martin.get(`/admin/connectors/${src.id}`)).body.connector);
    expect(before.toolCount).toBeGreaterThan(1);

    // Admin only; the name must be free (whatever its case).
    const name = `Konto privat ${letters()}`;
    expect((await fredrik.post(`/admin/connectors/${src.id}/duplicate`, { name })).status).toBe(403);
    const taken = await martin.post(`/admin/connectors/${src.id}/duplicate`, { name: src.name.toUpperCase() });
    expect(taken.status).toBe(409);
    expect(taken.body.error.message).toContain("finns redan");
    expect((await martin.post(`/admin/connectors/${src.id}/duplicate`, { name: "x" })).status).toBe(400);
    expect((await martin.post("/admin/connectors/00000000-0000-4000-8000-000000000000/duplicate", { name })).status).toBe(404);

    const res = await martin.post(`/admin/connectors/${src.id}/duplicate`, { name });
    expect(res.status).toBe(201);
    const copy = AdminConnectorSchema.parse(res.body.connector);
    created.push(copy.id);
    expect(copy.id).not.toBe(src.id);
    expect(copy).toMatchObject({
      name,
      appId: src.id,
      description: "Anteckningar per konto.",
      icon: { initial: "Ko", color: "#0f766e" },
      kind: "remote",
      enabled: true,
      url: before.url,
      transport: before.transport,
      headerNames: ["X-Static"],
      toolCount: before.toolCount,
      unreviewedCount: before.unreviewedCount,
    });
    expect(copy.auth).toEqual(before.auth);
    expect(copy.slug).not.toBe(src.slug);
    expect(copy.slug).toMatch(/^[a-z][a-z0-9]{1,15}$/);
    // Stored secrets are copied, never returned.
    expect(JSON.stringify(res.body)).not.toContain("statisk-hemlighet-kopia");
    expect(JSON.stringify(res.body)).not.toContain("nyckel-jobb");

    // The tools came along with their review, under the copy's own model-facing names.
    const copied = await tools(martin, copy.id);
    const original = await tools(martin, src.id);
    expect(copied.map((x) => x.name).sort()).toEqual(original.map((x) => x.name).sort());
    const notes = copied.find((x) => x.name === "list_notes")!;
    expect(notes).toMatchObject({ reviewed: true, effectiveClass: "read", modelName: `${copy.slug}__list_notes` });
    expect(copied.find((x) => x.name === "send_message")).toMatchObject({ reviewed: false, effectiveClass: "write" });
    expect(new Set([...copied, ...original].map((x) => x.modelName)).size).toBe(copied.length + original.length);

    // Logged as a new connector, naming what it is a copy of.
    const events = (await martin.get("/admin/events?limit=200")).body.events as { type: string; objectId: string | null; payload: Record<string, unknown> }[];
    const logged = events.find((e) => e.type === "connector.created" && e.objectId === copy.id)!;
    // (The event view hides authMode, like every key named auth*.)
    expect(logged.payload).toMatchObject({ connector: copy.slug, copyOf: src.slug });

    // Nobody is connected to the new slot and no bot has access to it.
    expect((await personal(martin, copy.id)).status).toBe("not_connected");
    expect((await personal(fredrik, copy.id)).status).toBe("not_connected");
    const access = async (connectorId: string) =>
      ((await martin.get(`/bots/${bot.id}/connectors`)).body.connectors as { connector: { id: string }; access: string }[]).find(
        (x) => x.connector.id === connectorId,
      )!.access;
    expect(await access(src.id)).toBe("read_write");
    expect(await access(copy.id)).toBe("off");
    const usage = (await martin.get(`/admin/connectors/${copy.id}/usage`)).body;
    expect(usage).toMatchObject({ connectedUsers: 0, bots: [] });

    // The same person connects the copy with another key; the original keeps its own.
    expect((await martin.post(`/connectors/${copy.id}/connect`, { secret: "fel-nyckel" })).status).toBe(400);
    expect((await martin.post(`/connectors/${copy.id}/connect`, { secret: "nyckel-privat" })).status).toBe(200);
    expect((await personal(martin, copy.id)).status).toBe("connected");
    expect((await personal(martin, src.id)).status).toBe("connected");
    // No access to the new slot until it is given (with CONNECTOR_AUTO_ACCESS on, connecting gives it).
    expect(await access(copy.id)).toBe("off");

    // Läs on both keeps the bot's tool list short (only the reviewed read tool of each slot).
    for (const id of [src.id, copy.id]) expect((await martin.put(`/bots/${bot.id}/connectors/${id}`, { access: "read" })).status).toBe(200);
    t.script.push(toolCall(`${src.slug}__list_notes`), { text: "Klart." });
    await martin.waitForRun((await martin.send(bot.id, "Jobbets anteckningar")).runId!);
    const fromOriginal = lastToolResult(t.script.requests.at(-1)!);
    t.script.push(toolCall(notes.modelName), { text: "Klart." });
    await martin.waitForRun((await martin.send(bot.id, "Privata anteckningar")).runId!);
    const fromCopy = lastToolResult(t.script.requests.at(-1)!);
    expect(fromOriginal).toContain("hemligt-jobb-1");
    expect(fromOriginal).not.toContain("hemligt-privat");
    expect(fromCopy).toContain("hemligt-privat-1");
    expect(fromCopy).not.toContain("hemligt-jobb");
    expect(keyed.calls.filter((c) => c.tool === "list_notes").map((c) => c.account)).toEqual(["jobb", "privat"]);

    // Disconnecting one account leaves the other.
    expect((await martin.del(`/connectors/${copy.id}/connection`)).status).toBe(200);
    expect((await personal(martin, copy.id)).status).toBe("not_connected");
    expect((await personal(martin, src.id)).status).toBe("connected");
  });

  it("a derived short name that is taken gets a number", async () => {
    const src = await add(first, { mode: "oauth" });
    const base = `Kontotest ${letters()}`;
    const one = await martin.post(`/admin/connectors/${src.id}/duplicate`, { name: `${base} ett` });
    expect(one.status).toBe(201);
    created.push(one.body.connector.id);
    // Another name with the same letters and digits: the same derived short name.
    const two = await martin.post(`/admin/connectors/${src.id}/duplicate`, { name: `${base}-ett` });
    expect(two.status).toBe(201);
    created.push(two.body.connector.id);
    expect(two.body.connector.slug).not.toBe(one.body.connector.slug);
    expect(two.body.connector.slug).toMatch(/^[a-z][a-z0-9]{1,15}$/);
    expect(two.body.connector.slug.endsWith("2")).toBe(true);
    // An OAuth slot is saved without contacting the server, like the one it copies.
    expect(two.body.connector).toMatchObject({ appId: src.appId, toolCount: 0, auth: { mode: "oauth" } });
  });
});

describe("accountLabel", () => {
  it("the person names their own account; it shows only to them and goes when they disconnect", async () => {
    const connector = await add(keyed);
    const label = `Jobbet ${letters()}xq`;

    // Without a connection of one's own there is nothing to name.
    const none = await martin.patch(`/connectors/${connector.id}/connection`, { label });
    expect(none.status).toBe(409);
    expect(none.body.error.message).toContain("inget eget konto");
    expect((await martin.patch("/connectors/00000000-0000-4000-8000-000000000000/connection", { label })).status).toBe(404);

    expect((await martin.post(`/connectors/${connector.id}/connect`, { secret: "nyckel-jobb" })).status).toBe(200);
    expect((await personal(martin, connector.id)).accountLabel).toBeNull();
    const ws = await martin.ws();
    const set = await martin.patch(`/connectors/${connector.id}/connection`, { label: `  ${label}  ` });
    expect(set.status).toBe(200);
    expect(ConnectorSchema.parse(set.body.connector)).toMatchObject({ status: "connected", accountLabel: label });
    expect((await listed(martin, connector.id)).accountLabel).toBe(label);
    // The person's other tabs are told to fetch it.
    await ws.waitFor((e) => e.type === "connection.updated" && e.connectorId === connector.id);
    ws.close();

    // At most 80 characters; anything else in the body is refused.
    expect((await martin.patch(`/connectors/${connector.id}/connection`, { label: "x".repeat(81) })).status).toBe(400);
    expect((await martin.patch(`/connectors/${connector.id}/connection`, {})).status).toBe(400);
    expect((await personal(martin, connector.id)).accountLabel).toBe(label);

    // A colleague on the same connector has their own (empty) name and never sees Martin's.
    expect((await fredrik.patch(`/connectors/${connector.id}/connection`, { label: "Smyg" })).status).toBe(409);
    expect((await fredrik.post(`/connectors/${connector.id}/connect`, { secret: "nyckel-fredrik" })).status).toBe(200);
    expect((await personal(fredrik, connector.id)).accountLabel).toBeNull();
    const fredriksBot = await fredrik.createBot(t);
    for (const path of ["/connectors", `/connectors/${connector.id}`, `/bots/${fredriksBot.id}/tools`, `/bots/${fredriksBot.id}/connectors`]) {
      expect(JSON.stringify((await fredrik.get(path)).body)).not.toContain(label);
    }
    // Not in the admin's views or the event log either.
    for (const path of ["/admin/connectors", `/admin/connectors/${connector.id}`, `/admin/connectors/${connector.id}/usage`, "/admin/events?limit=200"]) {
      expect(JSON.stringify((await martin.get(path)).body)).not.toContain(label);
    }
    expect((await fredrik.patch(`/connectors/${connector.id}/connection`, { label: "Fredriks" })).status).toBe(200);
    expect((await personal(martin, connector.id)).accountLabel).toBe(label);
    expect((await personal(fredrik, connector.id)).accountLabel).toBe("Fredriks");

    // Connecting again (a new key) keeps the name; "" or null clears it.
    expect((await martin.post(`/connectors/${connector.id}/connect`, { secret: "nyckel-privat" })).status).toBe(200);
    expect((await personal(martin, connector.id)).accountLabel).toBe(label);
    expect((await martin.patch(`/connectors/${connector.id}/connection`, { label: "" })).body.connector.accountLabel).toBeNull();
    expect((await martin.patch(`/connectors/${connector.id}/connection`, { label })).body.connector.accountLabel).toBe(label);
    expect((await martin.patch(`/connectors/${connector.id}/connection`, { label: null })).body.connector.accountLabel).toBeNull();

    // Disconnecting clears it: a new connection starts without a name.
    await martin.patch(`/connectors/${connector.id}/connection`, { label });
    const gone = await martin.del(`/connectors/${connector.id}/connection`);
    expect(gone.body.connector).toMatchObject({ status: "not_connected", accountLabel: null });
    expect((await martin.post(`/connectors/${connector.id}/connect`, { secret: "nyckel-jobb" })).status).toBe(200);
    expect((await personal(martin, connector.id)).accountLabel).toBeNull();
    // Fredrik's is untouched by all of it.
    expect((await personal(fredrik, connector.id)).accountLabel).toBe("Fredriks");
  });

  it("a shared connector has no account of one's own to name", async () => {
    const shared = await add(second, { mode: "none" });
    expect((await personal(martin, shared.id)).status).toBe("connected");
    expect((await martin.patch(`/connectors/${shared.id}/connection`, { label: "Mitt" })).status).toBe(409);
    expect((await personal(martin, shared.id)).accountLabel).toBeNull();
  });
});
