import { randomBytes } from "node:crypto";
import { ApprovalSchema, type Bot, BotToolsResponseSchema, type User } from "@redaktionen/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bots, toolCalls } from "../src/db/schema.js";
import { addConnector, enable, toolCall } from "./support/connectors.js";
import { type FakeMcpServer, startFakeMcp } from "./support/fake-mcp.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/**
 * Självständighet (bots.autonomy): one choice per bot for how often it asks its owner.
 * "ask" is every default card; "independent" is Fri surfning (see free-browsing.test.ts for the leak guard and the
 * browser); "free" also lets what at most sends run without a card. Delete, an unreviewed app tool, a proposal and
 * a rule stored for one tool are unchanged at every level, and only the owner sets the level (L-08).
 */

let t: TestHub;
let martin: Client; // admin
let fredrik: Client;
let fake: FakeMcpServer;
const uniq = () => randomBytes(4).toString("hex");

beforeAll(async () => {
  t = await startHub();
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
  fake = await startFakeMcp();
});
afterAll(async () => {
  await t.close();
  await fake.stop();
});
beforeEach(() => t.script.reset());

const mail = () => toolCall("send_email", { to: "a@example.com", subject: "Hej", body: "Hej" });

async function setLevel(bot: Bot, autonomy: string): Promise<Bot> {
  const res = await martin.patch(`/bots/${bot.id}`, { autonomy });
  expect(res.status).toBe(200);
  expect((res.body.bot as Bot).autonomy).toBe(autonomy);
  return res.body.bot as Bot;
}

async function pending(botId: string) {
  return ((await martin.get(`/approvals?status=pending&botId=${botId}`)).body.approvals as unknown[]).map((a) => ApprovalSchema.parse(a));
}

/** Runs one tool call and says whether it ran straight through (true) or parked on a card (false, then denied). */
async function runs(botId: string, call: ReturnType<typeof toolCall>): Promise<boolean> {
  t.script.push(call, { text: "Klart." });
  const { runId } = await martin.send(botId, "Kör");
  const run = await martin.waitForRun(runId!, ["completed", "failed", "stopped", "waiting_approval"]);
  if (run.status !== "waiting_approval") {
    const calls = await t.hub.ctx.db.select().from(toolCalls).where(eq(toolCalls.runId, runId!));
    return run.status === "completed" && calls.some(c => c.outcome === "ok");
  }
  const [card] = (await pending(botId)).filter((a) => a.runId === runId);
  await martin.post(`/approvals/${card!.id}/decision`, { decision: "deny" });
  await martin.waitForRun(runId!);
  return false;
}

describe("Självständighet", () => {
  it("a new bot asks often; Självständig still asks before a mail; Kör fritt sends it without a card", async () => {
    const bot = await martin.createBot(t);
    expect(bot.autonomy).toBe("ask");
    expect(await runs(bot.id, mail())).toBe(false);

    await setLevel(bot, "independent");
    expect(await runs(bot.id, mail())).toBe(false);

    await setLevel(bot, "free");
    expect(await runs(bot.id, mail())).toBe(true);
    expect(await pending(bot.id)).toEqual([]);
    // The tools view says the same thing the gateway does: allowed, as the default.
    const view = BotToolsResponseSchema.parse((await martin.get(`/bots/${bot.id}/tools`)).body);
    expect(view.tools.find((x) => x.name === "send_email")).toMatchObject({ rule: "allow", isDefaultRule: true });

    // Back to asking often: the card is back.
    await setLevel(bot, "ask");
    expect(await runs(bot.id, mail())).toBe(false);
  });

  it("Kör fritt: a rule the owner stored for one tool wins over the level", async () => {
    const bot = await setLevel(await martin.createBot(t), "free");
    expect((await martin.put(`/bots/${bot.id}/tools/send_email`, { rule: "ask" })).status).toBe(200);
    expect(await runs(bot.id, mail())).toBe(false);
    expect((await martin.put(`/bots/${bot.id}/tools/send_email`, { rule: "block" })).status).toBe(200);
    t.script.push(mail(), { text: "Klart." });
    const run = await martin.waitForRun((await martin.send(bot.id, "Kör")).runId!);
    expect(run.status).toBe("completed");
    expect(await pending(bot.id)).toEqual([]);
    const calls = await t.hub.ctx.db.select().from(toolCalls).where(eq(toolCalls.runId, run.id));
    expect(calls.map((c) => c.outcome)).not.toContain("ok");
    const last = [...t.script.requests.at(-1)!].reverse().find((m) => m.role === "tool");
    expect(last?.content).toContain("spärrat");
  });

  it("Kör fritt in an app: a reviewed sending tool runs on \"fråga först\"; delete and an unreviewed tool still ask", async () => {
    const connector = await addConnector(martin, fake);
    const bot = await setLevel(await martin.createBot(t), "free");
    await enable(martin, bot.id, connector.id, "read_write");
    const tool = (name: string) => `${connector.slug}__${name}`;

    // Not reviewed yet: asks, whatever the level.
    expect(await runs(bot.id, toolCall(tool("send_message"), { to: "kanal", text: "Hej" }))).toBe(false);

    expect((await martin.post(`/admin/connectors/${connector.id}/tools/accept`, {})).status).toBe(200);
    expect(await runs(bot.id, toolCall(tool("send_message"), { to: "kanal", text: "Hej" }))).toBe(true);
    expect(await runs(bot.id, toolCall(tool("delete_item"), { id: "1" }))).toBe(false);

    // The same app for a bot that asks often: the card is there.
    const careful = await martin.createBot(t);
    await enable(martin, careful.id, connector.id, "read_write");
    expect(await runs(careful.id, toolCall(tool("send_message"), { to: "kanal", text: "Hej" }))).toBe(false);
  });

  it("the prompt says the level in one line, and nothing for a bot that asks often", async () => {
    const bot = await martin.createBot(t);
    const system = async () => {
      t.script.push({ text: "Hej." });
      await martin.waitForRun((await martin.send(bot.id, "Hej")).runId!);
      return t.script.requests.at(-1)![0]!.content as string;
    };
    const plain = await system();
    expect(plain).not.toContain("Kör fritt");
    expect(plain).not.toContain("Självständig:");
    await setLevel(bot, "independent");
    expect(await system()).toContain("har ställt dig på Självständig");
    await setLevel(bot, "free");
    const free = await system();
    expect(free).toContain("har ställt dig på Kör fritt");
    expect(free).toContain("utan godkännandefrågor");
  });

  it("only the owner sets it: a colleague and update_bot cannot, an unknown level is refused, a copy and a moved bot start over", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    expect((await fredrik.patch(`/bots/${bot.id}`, { autonomy: "free" })).status).toBe(403);
    expect((await martin.patch(`/bots/${bot.id}`, { autonomy: "allt" })).status).toBe(400);
    expect(((await martin.get(`/bots/${bot.id}`)).body.bot as Bot).autonomy).toBe("ask");
    expect((await fredrik.get(`/bots/${bot.id}`)).body.publicBot).not.toHaveProperty("autonomy");

    // update_bot (the main bot, on the owner's yes): the field is not part of the tool.
    const previousPrimary = ((await martin.get("/bots")).body.bots as Bot[]).find((b) => b.isPrimary);
    const chief = await martin.createBot(t, { name: `Chefen ${uniq()}`, isPrimary: true, selfCheck: "off" });
    try {
      t.script.push({ toolCalls: [{ name: "update_bot", args: { bot: bot.name, label: "Ny etikett", autonomy: "free" } }] }, { text: "Ok." });
      const runId = (await martin.send(chief.id, "Låt den köra fritt")).runId!;
      await martin.waitForRun(runId, ["waiting_approval"]);
      const [card] = (await pending(chief.id)).filter((a) => a.runId === runId);
      expect(card).toMatchObject({ tool: "update_bot" });
      await martin.post(`/approvals/${card!.id}/decision`, { decision: "allow_once" });
      await martin.waitForRun(runId);
      const after = (await martin.get(`/bots/${bot.id}`)).body.bot as Bot;
      expect(after.label).toBe("Ny etikett");
      expect(after.autonomy).toBe("ask");
    } finally {
      if (previousPrimary) await martin.patch(`/bots/${previousPrimary.id}`, { isPrimary: true });
      else await martin.patch(`/bots/${chief.id}`, { isPrimary: false });
    }

    await setLevel(bot, "free");
    const copy = await martin.post(`/bots/${bot.id}/duplicate`, { name: `Kopia ${uniq()}` });
    expect(copy.status).toBe(201);
    expect((copy.body.bot as Bot).autonomy).toBe("ask");
    expect(((await martin.get(`/bots/${bot.id}`)).body.bot as Bot).autonomy).toBe("free");

    const made = await martin.post("/admin/users", { email: `niva-${uniq()}@exempel.se`, name: `Mottagare ${uniq()}` });
    expect(made.status).toBe(201);
    const to = made.body.user as User;
    const moved = await martin.post(`/admin/users/${martin.user.id}/bots/transfer`, { botIds: [bot.id], toUserId: to.id });
    expect(moved.status).toBe(200);
    const [row] = await t.hub.ctx.db.select().from(bots).where(eq(bots.id, bot.id));
    expect(row).toMatchObject({ ownerId: to.id, autonomy: "ask" });
  });
});
