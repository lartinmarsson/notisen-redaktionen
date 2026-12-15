import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { connectorConnections, connectors } from "../src/db/schema.js";
import { addConnector, modelName, toolCall } from "./support/connectors.js";
import { testConfig } from "./support/env.js";
import { type FakeMcpServer, startFakeMcp } from "./support/fake-mcp.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/**
 * CONNECTOR_AUTO_ACCESS (the default, on): a connected app is on for the person's bots. The other test files run
 * with it off and give access per bot.
 */
let t: TestHub;
let martin: Client;
let fredrik: Client;
let keyed: FakeMcpServer;
const made: string[] = [];

beforeAll(async () => {
  const connectors = { ...testConfig().connectors, autoAccess: true };
  t = await startHub({ config: { connectors } });
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
  keyed = await startFakeMcp({ auth: "keys", keys: { "nyckel-martin": "martin", "nyckel-fredrik": "fredrik" } });
});
afterAll(async () => {
  // The database is shared by every test file: leave no connected app behind.
  for (const id of made) await martin.del(`/admin/connectors/${id}`);
  await t.close();
  await keyed.stop();
});
beforeEach(() => t.script.reset());

async function pendingApprovals(c: Client, botId: string) {
  return (await c.get(`/approvals?status=pending&botId=${botId}`)).body.approvals as { id: string; tool: string }[];
}

describe("a connected app is on for the person's bots", () => {
  it("keeps personal Relay keys opt-in for existing and new bots without changing explicit choices or other apps", async () => {
    const { db, connectors: service } = t.hub.ctx;
    const before = await fredrik.createBot(t);
    const selected = await fredrik.createBot(t);
    const endpoint = "https://relay.notisen.se/mcp";
    // Seed inert rows without DNS resolution. Stub discovery before simulating a local sign-in.
    const slot = async (label: string, url: string, authMode: "user_secret" | "oauth" = "user_secret") => {
      const slug = label + Date.now().toString(36);
      const [row] = await db.insert(connectors).values({
        slug, name: slug, iconInitial: "R", iconColor: "#123456", kind: "remote", url, authMode,
      }).returning();
      made.push(row!.id);
      return row!.id;
    };
    const relay = await slot("personal", endpoint);
    const slash = await slot("slash", endpoint + "/");
    const other = await slot("relay", "https://relay.notisen.se.example.test/mcp");
    const oauth = await slot("oauth", endpoint, "oauth");
    const discovery = vi.spyOn(service.pool, "listTools").mockResolvedValue([]);
    try {
      const connect = async (id: string) => {
        expect((await fredrik.post("/connectors/" + id + "/connect", { secret: "local-test-only" })).status).toBe(200);
      };
      await connect(relay);
      await connect(slash);
      expect(await service.access(before.id, relay)).toBe("off");
      expect(await service.access(before.id, slash)).toBe("off");
      expect((await fredrik.put("/bots/" + selected.id + "/connectors/" + relay, { access: "read" })).status).toBe(200);
      await connect(relay);
      expect(await service.access(selected.id, relay)).toBe("read");
      expect(await service.access(before.id, relay)).toBe("off");
      expect(discovery).toHaveBeenCalledTimes(3);

      await db.insert(connectorConnections).values([other, oauth].map((connectorId) => ({
        connectorId, userId: fredrik.user.id, status: "connected" as const,
      })));
      const after = await fredrik.createBot(t);
      expect(await service.access(after.id, relay)).toBe("off");
      expect(await service.access(after.id, slash)).toBe("off");
      expect(await service.access(after.id, other)).toBe("read_write");
      expect(await service.access(after.id, oauth)).toBe("read_write");
    } finally {
      discovery.mockRestore();
    }
  });

  it("connecting an app turns it on for the person's bots, never over a stored choice; a new bot gets it too", async () => {
    const connector = await addConnector(martin, keyed, { mode: "user_secret" });
    made.push(connector.id);
    const access = async (c: Client, botId: string) =>
      ((await c.get(`/bots/${botId}/connectors`)).body.connectors as { connector: { id: string }; access: string }[]).find(
        (x) => x.connector.id === connector.id,
      )!.access;
    const before = await martin.createBot(t);
    const turnedOff = await martin.createBot(t);
    await martin.put(`/bots/${turnedOff.id}/connectors/${connector.id}`, { access: "off" });
    const colleagues = await fredrik.createBot(t);
    expect(await access(martin, before.id)).toBe("off");

    expect((await martin.post(`/connectors/${connector.id}/connect`, { secret: "nyckel-martin" })).status).toBe(200);
    expect(await access(martin, before.id)).toBe("read_write");
    // The owner's own "Av" stands, and nobody else's bots are touched.
    expect(await access(martin, turnedOff.id)).toBe("off");
    expect(await access(fredrik, colleagues.id)).toBe("off");
    // Connecting again changes nothing that was chosen since.
    await martin.put(`/bots/${before.id}/connectors/${connector.id}`, { access: "read" });
    expect((await martin.post(`/connectors/${connector.id}/connect`, { secret: "nyckel-martin" })).status).toBe(200);
    expect(await access(martin, before.id)).toBe("read");

    // A bot made afterwards has the owner's connected apps on.
    // Every tool loaded at once: Martin has many connected apps on the shared test database, which would put the bot in search mode.
    const after = await martin.createBot(t, { selfCheck: "off", toolLoading: "all" });
    expect(await access(martin, after.id)).toBe("read_write");
    // Choosing work profiles or a template with every box unchecked does not grant app access.
    const desk = await martin.createBot(t, { competencies: ["inbox", "reporter"] });
    const blankTemplate = await martin.createBot(t, { competencies: [], startWithoutApps: true });
    expect(await access(martin, desk.id)).toBe("off");
    expect(await access(martin, blankTemplate.id)).toBe("off");
    expect(await access(fredrik, (await fredrik.createBot(t)).id)).toBe("off");

    // Nothing is loosened: a tool no admin has reviewed still asks before the call.
    const notesTool = await modelName(martin, connector.id, "list_notes");
    const calls = keyed.calls.length;
    t.script.push(toolCall(notesTool));
    const runId = (await martin.send(after.id, "Mina anteckningar")).runId!;
    await martin.waitForRun(runId, ["waiting_approval"]);
    const card = (await pendingApprovals(martin, after.id))[0]!;
    expect(card.tool).toBe(notesTool);
    expect(keyed.calls.length).toBe(calls);
    t.script.push({ text: "Ok." });
    await martin.post(`/approvals/${card.id}/decision`, { decision: "deny" });
    await martin.waitForRun(runId);
    // Slow on the shared test database: Martin has every bot the other files made, and each is published.
  }, 90_000);
});
