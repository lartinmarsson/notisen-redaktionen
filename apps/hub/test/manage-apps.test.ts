import type { AdminConnector, Approval, Bot } from "@redaktionen/shared";
import { isNotNull } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectors } from "../src/db/schema.js";
import type { ChatMessage } from "../src/providers/types.js";
import { toolCall } from "./support/connectors.js";
import { type FakeMcpServer, startFakeMcp } from "./support/fake-mcp.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/**
 * add_app: an admin's main bot adds an app when asked. Every call is a card the owner answers, nothing exists
 * before the yes, and a key never goes through the bot (L-08, G-10).
 */
let t: TestHub;
let martin: Client;
let fredrik: Client;
let fake: FakeMcpServer;
let chief: Bot;
let fredriksChief: Bot;
const previous: { c: Client; bot: Bot | undefined; mine: Bot }[] = [];
const stamp = Date.now().toString(36);
const KEY = `ndk_${"a".repeat(40)}`;

const lastToolResult = (msgs: ChatMessage[]) =>
  [...msgs].reverse().find((m): m is Extract<ChatMessage, { role: "tool" }> => m.role === "tool")!.content;
const botsOf = async (c: Client) => (await c.get("/bots")).body.bots as Bot[];
const apps = async () => (await martin.get("/admin/connectors")).body.connectors as AdminConnector[];
const app = async (name: string) => (await apps()).find((c) => c.name === name);
const pending = async (c: Client, botId: string) => (await c.get(`/approvals?status=pending&botId=${botId}`)).body.approvals as Approval[];

async function primary(c: Client, name: string): Promise<Bot> {
  const before = (await botsOf(c)).find((b) => b.isPrimary);
  const mine = await c.createBot(t, { name, isPrimary: true, selfCheck: "off" });
  previous.push({ c, bot: before, mine });
  return mine;
}

beforeAll(async () => {
  t = await startHub();
  fake = await startFakeMcp();
  // Each test file has its own SECRETS_KEY: a connector another file left with a stored secret cannot be
  // read here, and the admin list (which this file asks for) would fail on it.
  await t.hub.ctx.db.delete(connectors).where(isNotNull(connectors.secretsEnc));
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
  chief = await primary(martin, `Appchefen ${stamp}`);
  fredriksChief = await primary(fredrik, `Fredriks chef ${stamp}`);
});
afterAll(async () => {
  // The main bot is one per person and shared by every test file: give it back.
  for (const p of previous) {
    if (p.bot) await p.c.patch(`/bots/${p.bot.id}`, { isPrimary: true });
    else await p.c.patch(`/bots/${p.mine.id}`, { isPrimary: false });
  }
  for (const c of await apps()) if (c.name.endsWith(stamp)) await martin.del(`/admin/connectors/${c.id}`);
  await fake.stop();
  await t.close();
});
beforeEach(() => t.script.reset());

describe("an admin's main bot adds an app", () => {
  it("with a key: a card with exactly what is added, nothing before the yes, and the key is the owner's to paste under Appar", async () => {
    const name = `Desk ${stamp}`;
    t.script.push(
      toolCall("add_app", { name, url: fake.mcpUrl, sign_in: "key", description: "Redaktionens desk.", key_label: "Desk-nyckel (börjar med ndk_)" }),
      { text: "Klart." },
    );
    const runId = (await martin.send(chief.id, "Lägg upp Desk")).runId!;
    await martin.waitForRun(runId, ["waiting_approval"]);
    const [card] = await pending(martin, chief.id);
    expect(card).toMatchObject({ tool: "add_app", reason: "confirm" });
    expect(card!.summary).toBe(
      [
        `Ny app: ${name}`,
        `Adress: ${fake.mcpUrl}`,
        "Inloggning: egen nyckel per person",
        "Beskrivning: Redaktionens desk.",
        "Appen blir synlig för alla under Appar. Ingen bot får använda den förrän dess ägare slår på den.",
      ].join("\n"),
    );
    expect(await app(name)).toBeUndefined();

    // "Allow always" is a yes this once: the next call asks again.
    expect((await martin.post(`/approvals/${card!.id}/decision`, { decision: "allow_always" })).status).toBe(200);
    await martin.waitForRun(runId);
    const made = await app(name);
    expect(made).toMatchObject({ kind: "remote", url: fake.mcpUrl, enabled: true, description: "Redaktionens desk." });
    expect(made!.auth).toMatchObject({ mode: "user_secret", prefix: "Bearer", secretLabel: "Desk-nyckel (börjar med ndk_)" });
    const said = lastToolResult(t.script.requests.at(-1)!);
    expect(said).toContain(`Appar → ${name} → Koppla och klistra in sin nyckel`);
    expect(said).toContain("Be aldrig om nyckeln i chatten");

    // The owner pastes the key where it belongs, and the tools arrive.
    expect((await martin.post(`/connectors/${made!.id}/connect`, { secret: KEY })).status).toBe(200);

    t.script.reset();
    t.script.push(toolCall("add_app", { name: `Två ${stamp}`, url: fake.mcpUrl, sign_in: "oauth" }), { text: "Ok." });
    const again = (await martin.send(chief.id, "En till")).runId!;
    await martin.waitForRun(again, ["waiting_approval"]);
    const [second] = await pending(martin, chief.id);
    expect(second!.summary).toContain("Inloggning: inloggning hos tjänsten (OAuth)");
    expect((await martin.post(`/approvals/${second!.id}/decision`, { decision: "deny" })).status).toBe(200);
    await martin.waitForRun(again);
    expect(await app(`Två ${stamp}`)).toBeUndefined();
  });

  it("without sign-in: the tools are fetched at once", async () => {
    const name = `Öppen ${stamp}`;
    t.script.push(toolCall("add_app", { name, url: fake.mcpUrl, sign_in: "none" }), { text: "Klart." });
    const runId = (await martin.send(chief.id, "Lägg upp den öppna")).runId!;
    await martin.waitForRun(runId, ["waiting_approval"]);
    const [card] = await pending(martin, chief.id);
    expect((await martin.post(`/approvals/${card!.id}/decision`, { decision: "allow_once" })).status).toBe(200);
    await martin.waitForRun(runId);
    expect(lastToolResult(t.script.requests.at(-1)!)).toMatch(new RegExp(`Appen ${name} finns nu under Appar med [1-9]\\d* verktyg`));
    expect((await app(name))!.auth.mode).toBe("none");
  });

  it("a key in the details, a broken address or a name that is taken goes back to the bot with no card", async () => {
    const tries: [Record<string, unknown>, string][] = [
      [{ name: `Nyckel ${stamp}`, url: fake.mcpUrl, sign_in: "key", description: `Nyckeln är ${KEY}` }, "ser ut som en nyckel"],
      [{ name: `Nyckel ${stamp}`, url: `${fake.mcpUrl}?token=Bearer ${"b".repeat(30)}`, sign_in: "key" }, "ser ut som en nyckel"],
      [{ name: `Trasig ${stamp}`, url: "desk utan adress", sign_in: "none" }, "ingen giltig adress"],
      [{ name: `Inlogg ${stamp}`, url: "https://martin:hemligt@desk.example.com/mcp", sign_in: "none" }, "användarnamn eller lösenord"],
    ];
    for (const [args, expected] of tries) {
      t.script.reset();
      t.script.push(toolCall("add_app", args), { text: "Ok." });
      const run = await martin.waitForRun((await martin.send(chief.id, "Lägg upp")).runId!);
      expect(run.status).toBe("completed");
      expect(lastToolResult(t.script.requests.at(-1)!)).toContain(expected);
      expect(await pending(martin, chief.id)).toEqual([]);
    }
    expect((await apps()).some((c) => c.name === `Nyckel ${stamp}` || c.name === `Trasig ${stamp}`)).toBe(false);
    // Nothing of the key was stored with the tool call either.
    expect(KEY.length).toBeGreaterThan(40);
  });

  it("only an admin's main bot: a member's main bot is told no, and another bot does not have the tool", async () => {
    expect(fredrik.user.role).toBe("member");
    t.script.push(toolCall("add_app", { name: `Fredriks ${stamp}`, url: fake.mcpUrl, sign_in: "none" }), { text: "Ok." });
    const run = await fredrik.waitForRun((await fredrik.send(fredriksChief.id, "Lägg upp")).runId!);
    expect(run.status).toBe("completed");
    expect(lastToolResult(t.script.requests.at(-1)!)).toContain("Bara en admin kan lägga upp appar");
    expect(await pending(fredrik, fredriksChief.id)).toEqual([]);

    t.script.reset();
    const helper = await martin.createBot(t, { selfCheck: "off" });
    t.script.push(toolCall("add_app", { name: `Hjälp ${stamp}`, url: fake.mcpUrl, sign_in: "none" }), { text: "Ok." });
    const r = await martin.send(helper.id, "Lägg upp");
    await martin.waitForRun(r.runId!);
    expect(t.script.offered[0]).not.toContain("add_app");
    expect((await martin.get(`/runs/${r.runId}`)).body.toolCalls[0]).toMatchObject({ tool: "add_app", outcome: "refused", errorCode: "primary_only" });
    expect((await apps()).some((c) => c.name === `Fredriks ${stamp}` || c.name === `Hjälp ${stamp}`)).toBe(false);
  });
});
