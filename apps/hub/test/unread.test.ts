import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BotSchema } from "@redaktionen/shared";
import { type Client, startHub, type TestHub } from "./support/harness.js";

let t: TestHub;
let martin: Client;
let fredrik: Client;

beforeAll(async () => {
  t = await startHub();
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
});
afterAll(() => t.close());
beforeEach(() => t.script.reset());

const unread = async (c: Client, botId: string) => BotSchema.parse((await c.get(`/bots/${botId}`)).body.bot).unreadCount;

describe("unread state", () => {
  it("counts bot and system messages after the read marker and pushes the count over WebSocket", async () => {
    const bot = await martin.createBot(t);
    expect(await unread(martin, bot.id)).toBe(0);
    const ws = await martin.ws();

    t.script.push({ text: "Svar ett." });
    const { runId } = await martin.send(bot.id, "Hej");
    await martin.waitForRun(runId!);
    // Posting marked the thread read; the reply arrived afterwards.
    expect(await unread(martin, bot.id)).toBe(1);
    await ws.waitFor((e) => e.type === "bot.updated" && e.bot.id === bot.id && e.bot.unreadCount === 1);

    // Messages arriving while the owner is away (system message from a paused bot, a thumbs-down follow-up).
    const { messages } = (await martin.get(`/bots/${bot.id}/messages`)).body;
    const botMsg = messages.find((m: { senderType: string }) => m.senderType === "bot");
    await martin.post(`/messages/${botMsg.id}/feedback`, { rating: "down" });
    expect(await unread(martin, bot.id)).toBe(2);
    await ws.waitFor((e) => e.type === "bot.updated" && e.bot.id === bot.id && e.bot.unreadCount === 2);

    const read = await martin.post(`/bots/${bot.id}/read`);
    expect(read.status).toBe(200);
    expect(read.body.bot.unreadCount).toBe(0);
    await ws.waitFor((e) => e.type === "bot.updated" && e.bot.id === bot.id && e.bot.unreadCount === 0);
    expect((await martin.get("/bots")).body.bots.find((b: { id: string }) => b.id === bot.id).unreadCount).toBe(0);
    ws.close();
  });

  it("posting a message marks the thread read", async () => {
    const bot = await martin.createBot(t);
    t.script.push({ text: "Ett." }, { text: "Två." });
    await martin.waitForRun((await martin.send(bot.id, "1")).runId!);
    expect(await unread(martin, bot.id)).toBe(1);
    t.script.push({ chunks: ["Långsamt"], delayMs: 400 });
    const { runId } = await martin.send(bot.id, "2");
    expect(await unread(martin, bot.id)).toBe(0);
    await martin.waitForRun(runId!);
    expect(await unread(martin, bot.id)).toBe(1);
  });

  it("only the owner can mark read; colleagues never see the count", async () => {
    const bot = await martin.createBot(t);
    expect((await fredrik.post(`/bots/${bot.id}/read`)).status).toBe(403);
    expect((await fredrik.get(`/bots/${bot.id}`)).body.publicBot.unreadCount).toBeUndefined();
  });
});
