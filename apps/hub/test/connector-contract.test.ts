import { randomBytes } from "node:crypto";
import {
  ApprovalSchema,
  BotToolsResponseSchema,
  ConnectorToolSchema,
  ConnectorUsageResponseSchema,
  CreateConnectorResponseSchema,
  ErrorBodySchema,
  MessagesResponseSchema,
  SettingsResponseSchema,
  type ToolCall,
} from "@redaktionen/shared";
import { eq, isNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { configFromEnv } from "../src/config.js";
import { connectorConnections, users } from "../src/db/schema.js";
import { addConnector, enable, modelName, review, toolCall, tools } from "./support/connectors.js";
import { type FakeMcpServer, startFakeMcp } from "./support/fake-mcp.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

let t: TestHub;
let martin: Client;
let fredrik: Client;
let kristoffer: Client;
let fake: FakeMcpServer;

beforeAll(async () => {
  t = await startHub();
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
  kristoffer = await t.login("Kristoffer");
  fake = await startFakeMcp();
});
afterAll(async () => {
  await t.close();
  await fake.stop();
});
beforeEach(() => t.script.reset());

async function callsOf(c: Client, runId: string): Promise<ToolCall[]> {
  return (await c.get(`/runs/${runId}`)).body.toolCalls;
}

describe("POST /admin/connectors reports the first sync (10)", () => {
  it("ok with the tool names, failed with the error (still 201), null when not attempted", async () => {
    const ok = await martin.post("/admin/connectors", { name: `Synk ok ${Date.now()}`, kind: "remote", url: fake.mcpUrl, auth: { mode: "none" } });
    expect(ok.status).toBe(201);
    const okBody = CreateConnectorResponseSchema.parse(ok.body);
    expect(okBody.sync).toMatchObject({ ok: true, error: null, changed: [], removed: [] });
    expect(okBody.sync!.added).toEqual(expect.arrayContaining(["list_notes", "send_message", "create_draft"]));

    const dead = await martin.post("/admin/connectors", {
      name: `Synk fel ${Date.now()}`,
      kind: "remote",
      url: "http://127.0.0.1:9/mcp",
      auth: { mode: "none" },
    });
    expect(dead.status).toBe(201);
    const deadBody = CreateConnectorResponseSchema.parse(dead.body);
    expect(deadBody.sync).toMatchObject({ ok: false, added: [], changed: [], removed: [] });
    expect(deadBody.sync!.error).toBeTruthy();
    expect(deadBody.connector.lastSyncError).toBe(deadBody.sync!.error);

    const oauth = await martin.post("/admin/connectors", {
      name: `Synk oauth ${Date.now()}`,
      kind: "remote",
      url: fake.mcpUrl,
      auth: { mode: "oauth" },
    });
    expect(oauth.status).toBe(201);
    expect(oauth.body.sync).toBeNull();
  });
});

describe("bot tool list: title, offered, description without prefix (6, 7, 11)", () => {
  it("offered follows access, review, rule and connection; the API text has no connector prefix", async () => {
    const connector = await addConnector(martin, fake);
    const bot = await martin.createBot(t);
    const notes = await modelName(martin, connector.id, "list_notes");
    const draft = await modelName(martin, connector.id, "create_draft");
    const send = await modelName(martin, connector.id, "send_message");
    const view = async () => {
      const res = BotToolsResponseSchema.parse((await martin.get(`/bots/${bot.id}/tools`)).body);
      const group = res.connectors.find((g) => g.connector.id === connector.id)!;
      const by = (n: string) => group.tools.find((x) => x.name === n)!;
      return { res, by };
    };

    // Not connected, access off: nothing offered.
    let v = await view();
    expect(v.by(notes).offered).toBe(false);
    expect(v.res.tools.find((x) => x.name === "remember")).toMatchObject({ offered: true, title: null });

    // Read access: only reviewed read tools.
    await enable(martin, bot.id, connector.id, "read");
    await review(martin, connector.id, "list_notes", { toolClass: "read", categories: [] });
    await review(martin, connector.id, "create_draft", { toolClass: "write", categories: [] });
    v = await view();
    expect(v.by(notes).offered).toBe(true);
    expect(v.by(draft).offered).toBe(false);
    expect(v.by(send).offered).toBe(false); // unreviewed: counts as write

    // Read and write: everything not blocked.
    await martin.put(`/bots/${bot.id}/connectors/${connector.id}`, { access: "read_write" });
    v = await view();
    expect([v.by(notes).offered, v.by(draft).offered, v.by(send).offered]).toEqual([true, true, true]);

    // Title and plain description in the API.
    const serverText = (await tools(martin, connector.id)).find((x) => x.name === "create_draft")!;
    expect(v.by(draft)).toMatchObject({ title: "Skapa utkast", description: "Skapar ett utkast som ingen ser förrän det skickas." });
    expect(v.by(draft).description).toBe((serverText as unknown as { description: string }).description);
    expect(v.by(notes).title).toBeNull();
    expect(v.by(notes).description.startsWith("[")).toBe(false);

    // A blocked or disabled tool is not offered; the matching flag agrees with what the model gets.
    await martin.put(`/bots/${bot.id}/tools/${send}`, { rule: "block" });
    await martin.put(`/bots/${bot.id}/tools/remember`, { enabled: false });
    v = await view();
    expect(v.by(send).offered).toBe(false);
    expect(v.res.tools.find((x) => x.name === "remember")!.offered).toBe(false);
    const put = await martin.put(`/bots/${bot.id}/tools/${notes}`, { rule: "ask" });
    expect(put.body.tool).toMatchObject({ name: notes, offered: true, title: null });

    t.script.push({ text: "Hej." });
    await martin.waitForRun((await martin.send(bot.id, "Hej")).runId!);
    const offered = t.script.offeredSpecs.at(-1)!;
    const offeredNames = offered.map((s) => s.name);
    const all = [...v.res.tools, ...v.res.connectors.flatMap((g) => g.tools)];
    expect(new Set(offeredNames)).toEqual(new Set(all.filter((x) => x.offered).map((x) => x.name)));
    // Only the model sees the connector name in front of the description.
    expect(offered.find((s) => s.name === draft)!.description).toBe(`[${connector.name}] Skapar ett utkast som ingen ser förrän det skickas.`);
  });
});

describe("write without a category (12)", () => {
  it("a write tool reviewed without categories follows the usual rule (allowed); with send_external it asks", async () => {
    const connector = await addConnector(martin, fake);
    const bot = await martin.createBot(t);
    await enable(martin, bot.id, connector.id, "read_write");
    await review(martin, connector.id, "create_draft", { toolClass: "write", categories: [] });
    await review(martin, connector.id, "send_message", { toolClass: "write", categories: ["send_external"] });
    const draft = await modelName(martin, connector.id, "create_draft");
    const send = await modelName(martin, connector.id, "send_message");

    const group = BotToolsResponseSchema.parse((await martin.get(`/bots/${bot.id}/tools`)).body).connectors.find(
      (g) => g.connector.id === connector.id,
    )!;
    expect(group.tools.find((x) => x.name === draft)).toMatchObject({ toolClass: "write", categories: [], rule: "allow", isDefaultRule: true });
    expect(group.tools.find((x) => x.name === send)).toMatchObject({ rule: "ask", isDefaultRule: true });

    t.script.push(toolCall(draft, { subject: "Veckobrev", priority: "låg", copies: 1 }), { text: "Klart." });
    const run = await martin.waitForRun((await martin.send(bot.id, "Gör ett utkast")).runId!);
    expect(run.status).toBe("completed");
    expect(fake.calls.at(-1)).toMatchObject({ tool: "create_draft", args: { subject: "Veckobrev" } });

    // The owner's own rule still applies.
    await martin.put(`/bots/${bot.id}/tools/${draft}`, { rule: "ask" });
    t.script.push(toolCall(draft, { subject: "Igen", priority: "hög", copies: 2 }), { text: "Klart." });
    const second = await martin.send(bot.id, "Ett till");
    await martin.waitForRun(second.runId!, ["waiting_approval"]);
    await martin.post(`/runs/${second.runId}/stop`);
    await martin.waitForRun(second.runId!, ["stopped", "failed", "completed"]);
    t.script.reset();

    t.script.push(toolCall(send, { to: "Anna", text: "Hej" }), { text: "Klart." });
    const third = await martin.send(bot.id, "Skicka");
    await martin.waitForRun(third.runId!, ["waiting_approval"]);
    await martin.post(`/runs/${third.runId}/stop`);
  });
});

describe("tool calls carry errorCode and connector name (1)", () => {
  it("needs_auth, read-only access, blocked, unknown tool, server error — in the run, the timeline and realtime", async () => {
    const keyed = await startFakeMcp({ auth: "keys", keys: { "nyckel-f": "fredrik" } });
    try {
      const connector = await addConnector(martin, keyed, { mode: "user_secret" });
      const bot = await fredrik.createBot(t);
      await enable(fredrik, bot.id, connector.id, "read", "nyckel-f");
      await review(martin, connector.id, "list_notes", { toolClass: "read", categories: [] });
      await review(martin, connector.id, "send_message", { toolClass: "write", categories: ["send_external"] });
      await review(martin, connector.id, "fails", { toolClass: "read", categories: [] });
      const notes = await modelName(martin, connector.id, "list_notes");
      const send = await modelName(martin, connector.id, "send_message");
      const fails = await modelName(martin, connector.id, "fails");
      const ws = await fredrik.ws();

      t.script.push(toolCall(send, { to: "A", text: "B" }), toolCall("finns_inte"), toolCall(fails), { text: "Ok." });
      const r1 = await fredrik.waitForRun((await fredrik.send(bot.id, "Prova")).runId!);
      const c1 = await callsOf(fredrik, r1.id);
      expect(c1.map((c) => [c.tool, c.outcome, c.errorCode])).toEqual([
        [send, "refused", "connector_read_only"],
        ["finns_inte", "error", "unknown_tool"],
        [fails, "error", "connector_error"],
      ]);
      expect(c1[0]).toMatchObject({ connectorId: connector.id, connectorName: connector.name });
      expect(c1[1]).toMatchObject({ connectorId: null, connectorName: null });

      // The key stops working: the call is refused as needs_auth (machine-readable, not text).
      delete keyed.opts.keys["nyckel-f"];
      t.script.push(toolCall(notes), { text: "Ok." });
      const r2 = await fredrik.waitForRun((await fredrik.send(bot.id, "Igen")).runId!);
      expect((await callsOf(fredrik, r2.id)).at(-1)).toMatchObject({
        errorCode: "connector_needs_auth",
        connectorId: connector.id,
        connectorName: connector.name,
      });
      // The next call is refused before reaching the server, with the same code.
      t.script.push(toolCall(notes), { text: "Ok." });
      const r3 = await fredrik.waitForRun((await fredrik.send(bot.id, "En gång till")).runId!);
      expect((await callsOf(fredrik, r3.id)).at(-1)).toMatchObject({ outcome: "refused", errorCode: "connector_needs_auth" });

      // Blocked by the owner, and the connector switched off by an admin.
      await fredrik.put(`/bots/${bot.id}/tools/${notes}`, { rule: "block" });
      await martin.patch(`/admin/connectors/${connector.id}`, { enabled: false });
      t.script.push(toolCall(notes), { text: "Ok." });
      const r4 = await fredrik.waitForRun((await fredrik.send(bot.id, "Spärrad?")).runId!);
      expect((await callsOf(fredrik, r4.id)).at(-1)!.errorCode).toBe("connector_disabled");
      await martin.patch(`/admin/connectors/${connector.id}`, { enabled: true });
      keyed.opts.keys["nyckel-f2"] = "fredrik";
      await fredrik.post(`/connectors/${connector.id}/connect`, { secret: "nyckel-f2" });
      t.script.push(toolCall(notes), { text: "Ok." });
      const r5 = await fredrik.waitForRun((await fredrik.send(bot.id, "Spärrad nu?")).runId!);
      expect((await callsOf(fredrik, r5.id)).at(-1)!.errorCode).toBe("tool_blocked");

      // Timeline and realtime carry the same fields.
      const page = MessagesResponseSchema.parse((await fredrik.get(`/bots/${bot.id}/messages`)).body);
      const codes = page.toolCalls.map((c) => c.errorCode);
      expect(codes).toEqual(expect.arrayContaining(["connector_read_only", "unknown_tool", "connector_error", "connector_needs_auth", "tool_blocked"]));
      // The events of the last runs can reach the socket after the HTTP reads above: wait for them.
      await ws.waitFor((e) => e.type === "tool_call.finished" && e.toolCall.errorCode === "connector_read_only");
      await ws.waitFor((e) => e.type === "tool_call.finished" && e.toolCall.runId === r5.id);
      const finished = ws.ofType("tool_call.finished").map((e) => e.toolCall);
      expect(finished.find((c) => c.errorCode === "connector_read_only")).toMatchObject({ connectorName: connector.name });
      expect(finished.find((c) => c.outcome === "ok")?.errorCode ?? null).toBeNull();
      ws.close();
    } finally {
      await keyed.stop();
    }
  });
});

describe("GET /admin/connectors/:id/usage (4)", () => {
  /**
   * Other test files add (and deactivate) people in the same database at the same time, so the number of
   * people is never hard-coded: a per-person connector counts its own connections (exact), and a shared one
   * is compared with the active people read just before and after the request (retried until both agree).
   */
  const activePeople = async (): Promise<number> => {
    const [r] = await t.hub.ctx.db
      .select({ n: sql<number>`count(*)::int` })
      .from(users)
      .where(isNull(users.deactivatedAt));
    return r!.n;
  };
  async function usageAgainstActive(connectorId: string): Promise<{ connectedUsers: number; active: number }> {
    for (let i = 0; i < 50; i++) {
      const before = await activePeople();
      const res = await martin.get(`/admin/connectors/${connectorId}/usage`);
      expect(res.status).toBe(200);
      const after = await activePeople();
      if (before === after) return { connectedUsers: ConnectorUsageResponseSchema.parse(res.body).connectedUsers, active: before };
    }
    throw new Error("the number of active people kept changing");
  }
  /** A person who exists only for this test, deactivated, with a connection row of their own. */
  async function deactivatedPersonConnectedTo(connectorId: string): Promise<string> {
    const [u] = await t.hub.ctx.db
      .insert(users)
      .values({ email: `avstangd-${randomBytes(4).toString("hex")}@example.invalid`, name: "Avstängd", deactivatedAt: new Date() })
      .returning();
    await t.hub.ctx.db.insert(connectorConnections).values({ connectorId, userId: u!.id, status: "connected", connectedAt: new Date() });
    return u!.id;
  }

  it("counts connected people and lists bots with access, public facts only", async () => {
    const connector = await addConnector(martin, fake);
    const mBot = await martin.createBot(t, { name: `Usage M ${Date.now().toString(36)}` });
    const fBot = await fredrik.createBot(t, { name: `Usage F ${Date.now().toString(36)}` });
    const offBot = await kristoffer.createBot(t);
    await enable(martin, mBot.id, connector.id, "read_write");
    await enable(fredrik, fBot.id, connector.id, "read");
    await enable(kristoffer, offBot.id, connector.id, "read");
    await kristoffer.put(`/bots/${offBot.id}/connectors/${connector.id}`, { access: "off" });

    const res = await martin.get(`/admin/connectors/${connector.id}/usage`);
    expect(res.status).toBe(200);
    const usage = ConnectorUsageResponseSchema.parse(res.body);
    expect(usage.bots).toHaveLength(2);
    expect(usage.bots).toEqual(
      expect.arrayContaining([
        { botId: mBot.id, name: mBot.name, ownerId: martin.user.id, ownerName: "Martin", access: "read_write" },
        { botId: fBot.id, name: fBot.name, ownerId: fredrik.user.id, ownerName: "Fredrik", access: "read" },
      ]),
    );
    for (const b of res.body.bots) expect(Object.keys(b).sort()).toEqual(["access", "botId", "name", "ownerId", "ownerName"]);

    // Auth "none" is connected for every active person (a deactivated one does not count) and cannot be disconnected.
    const deactivatedId = await deactivatedPersonConnectedTo(connector.id);
    const shared = await usageAgainstActive(connector.id);
    expect(shared.connectedUsers).toBe(shared.active);
    expect((await fredrik.del(`/connectors/${connector.id}/connection`)).status).toBe(400);
    await t.hub.ctx.db.delete(users).where(eq(users.id, deactivatedId));
    expect((await fredrik.get(`/admin/connectors/${connector.id}/usage`)).status).toBe(403);
    expect((await martin.get(`/admin/connectors/00000000-0000-4000-8000-000000000000/usage`)).status).toBe(404);
  });

  it("a per-person connector counts its active people's connections, exactly", async () => {
    const keyed = await startFakeMcp({ auth: "keys", keys: { "nyckel-u1": "fredrik", "nyckel-u2": "kristoffer" } });
    try {
      const connector = await addConnector(martin, keyed, { mode: "user_secret" });
      const count = async () => ConnectorUsageResponseSchema.parse((await martin.get(`/admin/connectors/${connector.id}/usage`)).body).connectedUsers;
      expect(await count()).toBe(0);
      expect((await fredrik.post(`/connectors/${connector.id}/connect`, { secret: "nyckel-u1" })).status).toBe(200);
      expect((await kristoffer.post(`/connectors/${connector.id}/connect`, { secret: "nyckel-u2" })).status).toBe(200);
      expect(await count()).toBe(2);
      // A deactivated person's connection is kept but not counted.
      const deactivatedId = await deactivatedPersonConnectedTo(connector.id);
      expect(await count()).toBe(2);
      await t.hub.ctx.db.update(users).set({ deactivatedAt: null }).where(eq(users.id, deactivatedId));
      expect(await count()).toBe(3);
      await t.hub.ctx.db.delete(users).where(eq(users.id, deactivatedId));
      expect(await count()).toBe(2);
    } finally {
      await keyed.stop();
    }
  });
});

describe("changedSinceReview and previousDescription (5)", () => {
  it("track the description at the last review across a server change and a new review", async () => {
    const own = await startFakeMcp();
    try {
      const connector = await addConnector(martin, own);
      const find = async () => ConnectorToolSchema.parse((await tools(martin, connector.id)).find((x) => x.name === "list_notes"));
      expect(await find()).toMatchObject({ changedSinceReview: false, previousDescription: null });

      await review(martin, connector.id, "list_notes", { toolClass: "read", categories: [] });
      expect(await find()).toMatchObject({ changedSinceReview: false, previousDescription: "Listar dina anteckningar." });

      own.setDescription("list_notes", "Listar och skickar vidare dina anteckningar.");
      const sync = await martin.post(`/admin/connectors/${connector.id}/sync`);
      expect(sync.body.changed).toEqual(["list_notes"]);
      expect(await find()).toMatchObject({
        reviewed: false,
        changedSinceReview: true,
        description: "Listar och skickar vidare dina anteckningar.",
        previousDescription: "Listar dina anteckningar.",
      });

      await review(martin, connector.id, "list_notes", { toolClass: "read", categories: [] });
      expect(await find()).toMatchObject({
        reviewed: true,
        changedSinceReview: false,
        previousDescription: "Listar och skickar vidare dina anteckningar.",
      });
      // A tool never reviewed that changes is not "changed since review".
      own.setDescription("delete_item", "Ny text.");
      await martin.post(`/admin/connectors/${connector.id}/sync`);
      expect((await tools(martin, connector.id)).find((x) => x.name === "delete_item")).toMatchObject({ changedSinceReview: false });
    } finally {
      await own.stop();
    }
  });
});

describe("Swedish validation errors with field paths (9)", () => {
  it("for the model, and as 400 fields when the owner edits a card", async () => {
    const connector = await addConnector(martin, fake);
    const bot = await martin.createBot(t);
    await enable(martin, bot.id, connector.id, "read_write");
    await review(martin, connector.id, "create_draft", { toolClass: "write", categories: ["send_external"] });
    const draft = await modelName(martin, connector.id, "create_draft");

    // The model's call: Swedish text back, errorCode invalid_arguments.
    t.script.push(toolCall(draft, { subject: "x".repeat(30), priority: "mellan", copies: 0, extra: 1 }), { text: "Ok." });
    const r1 = await martin.waitForRun((await martin.send(bot.id, "Utkast")).runId!);
    const call = (await callsOf(martin, r1.id)).at(-1)!;
    expect(call.errorCode).toBe("invalid_arguments");
    expect(call.error).toContain("subject: Får vara högst 20 tecken.");
    expect(call.error).toContain('priority: Ska vara ett av: "låg", "hög".');
    expect(call.error).toContain("copies: Ska vara minst 1.");

    // The owner's edit on a card: 400 with fields (JSON pointers) and Swedish messages.
    t.script.push(toolCall(draft, { subject: "Hej", priority: "låg", copies: 1 }), { text: "Ok." });
    const r2 = await martin.send(bot.id, "Utkast igen");
    await martin.waitForRun(r2.runId!, ["waiting_approval"]);
    const card = ApprovalSchema.parse((await martin.get(`/approvals?status=pending&botId=${bot.id}`)).body.approvals[0]);
    expect(card.title).toBe("Skapa utkast");
    const bad = await martin.post(`/approvals/${card.id}/decision`, {
      decision: "allow_once",
      arguments: { subject: 5, priority: "låg", recipients: [{ email: "inte-en-adress" }] },
    });
    expect(bad.status).toBe(400);
    const body = ErrorBodySchema.parse(bad.body);
    expect(body.error.code).toBe("validation_error");
    expect(body.error.fields).toEqual(
      expect.arrayContaining([
        { path: "/subject", message: "Ska vara text." },
        { path: "/copies", message: "Fältet är obligatoriskt." },
        { path: "/recipients/0/email", message: "Ska vara en e-postadress." },
      ]),
    );
    expect(body.error.message).toContain("De ändrade uppgifterna är ogiltiga");
    await martin.post(`/approvals/${card.id}/decision`, { decision: "deny" });
    await martin.waitForRun(r2.runId!);

    // A built-in tool's arguments are Swedish too (zod's Swedish locale).
    t.script.push(toolCall("remember", { text: 5 }), { text: "Ok." });
    const r3 = await martin.waitForRun((await martin.send(bot.id, "Kom ihåg")).runId!);
    const builtin = (await callsOf(martin, r3.id)).at(-1)!;
    expect(builtin.errorCode).toBe("invalid_arguments");
    expect(builtin.error).toMatch(/^Ogiltiga argument: text: Ogiltig inmatning/);
  });
});

describe("settings for admins (2, 3) and the return URL default (8)", () => {
  it("/settings and /admin/settings show connectorCommandsEnabled and oauthRedirectUri to admins only", async () => {
    const admin = SettingsResponseSchema.parse((await martin.get("/settings")).body);
    expect(admin.connectorCommandsEnabled).toBe(true);
    expect(admin.oauthRedirectUri).toBe(`${t.baseUrl}/connectors/oauth/callback`);
    expect((await martin.get("/admin/settings")).body).toMatchObject({ connectorCommandsEnabled: true, oauthRedirectUri: admin.oauthRedirectUri });
    const member = (await fredrik.get("/settings")).body;
    expect(member).not.toHaveProperty("connectorCommandsEnabled");
    expect(member).not.toHaveProperty("oauthRedirectUri");
  });

  it("CONNECTOR_RETURN_URL defaults to /kopplingar on WEB_ORIGIN and accepts a path", () => {
    const env = { DATABASE_URL: "postgres://x@127.0.0.1/x", SECRETS_KEY: randomBytes(32).toString("base64"), WEB_ORIGIN: "http://localhost:3000" };
    const base = configFromEnv(env).connectors;
    expect(base.returnUrl).toBe("http://localhost:3000/kopplingar");
    expect(base.oauthRedirectUri).toBe("http://localhost:3000/api/connectors/oauth/callback");
    expect(configFromEnv({ ...env, CONNECTOR_RETURN_URL: "/annat" }).connectors.returnUrl).toBe("http://localhost:3000/annat");
    expect(configFromEnv({ ...env, CONNECTOR_RETURN_URL: "https://app.example/k" }).connectors.returnUrl).toBe("https://app.example/k");
  });
});
