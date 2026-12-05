import { BotPublicSchema } from "@redaktionen/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Client, startHub, type TestHub } from "./support/harness.js";

let t: TestHub;
let martin: Client; // admin
let fredrik: Client;
let kristoffer: Client;

beforeAll(async () => {
  t = await startHub();
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
  kristoffer = await t.login("Kristoffer");
});
afterAll(() => t.close());

const PUBLIC_KEYS = ["archived", "area", "avatar", "id", "label", "name", "ownerId", "ownerName", "status"];

describe("colleague visibility (U-04)", () => {
  it("colleagues only get the public profile", async () => {
    const bot = await fredrik.createBot(t, {
      name: "Ekonomen",
      label: "Ekonomiansvarig",
      area: "Sköter fakturor.",
      instructions: "HEMLIG INSTRUKTION",
    });
    t.script.push({ toolCalls: [{ name: "remember", args: { text: "HEMLIGT MINNE", scope: "bot" } }] }, { text: "HEMLIGT SVAR" });
    await fredrik.waitForRun((await fredrik.send(bot.id, "HEMLIGT MEDDELANDE")).runId!);

    const list = await kristoffer.get("/bots/colleagues");
    const seen = list.body.bots.find((b: { id: string }) => b.id === bot.id);
    expect(Object.keys(seen).sort()).toEqual(PUBLIC_KEYS);
    expect(BotPublicSchema.strict().parse(seen)).toMatchObject({ name: "Ekonomen", label: "Ekonomiansvarig", ownerName: "Fredrik" });
    expect(JSON.stringify(list.body)).not.toContain("HEMLIG");

    const one = await kristoffer.get(`/bots/${bot.id}`);
    expect(Object.keys(one.body)).toEqual(["publicBot"]);
    expect(Object.keys(one.body.publicBot).sort()).toEqual(PUBLIC_KEYS);

    for (const path of [
      `/bots/${bot.id}/messages`,
      `/bots/${bot.id}/messages/search?q=HEMLIGT`,
      `/bots/${bot.id}/runs`,
      `/bots/${bot.id}/tools`,
      `/bots/${bot.id}/events`,
      `/memory?botId=${bot.id}`,
    ]) {
      const res = await kristoffer.get(path);
      expect(res.status, path).toBe(403);
      expect(JSON.stringify(res.body)).not.toContain("HEMLIG");
    }
    expect((await kristoffer.post(`/bots/${bot.id}/messages`, { text: "hej" })).status).toBe(403);
    expect((await kristoffer.patch(`/bots/${bot.id}`, { name: "Kapad" })).status).toBe(403);
    expect((await kristoffer.del(`/bots/${bot.id}`, { confirmName: "Ekonomen" })).status).toBe(403);
    expect((await kristoffer.post(`/bots/${bot.id}/pause`)).status).toBe(403);
    const runId = (await fredrik.get(`/bots/${bot.id}/runs`)).body.runs[0].id;
    expect((await kristoffer.get(`/runs/${runId}`)).status).toBe(404);
    expect((await kristoffer.post(`/runs/${runId}/stop`)).status).toBe(404);
    const msgId = (await fredrik.get(`/bots/${bot.id}/messages`)).body.messages.find((m: { senderType: string }) => m.senderType === "bot").id;
    expect((await kristoffer.post(`/messages/${msgId}/feedback`, { rating: "up" })).status).toBe(403);
  });

  it("admins can read events and pause any bot, but never messages, memory or runs", async () => {
    const bot = await fredrik.createBot(t, { instructions: "HEMLIG" });
    t.script.push({ toolCalls: [{ name: "remember", args: { text: "HEMLIGT MINNE", scope: "user" } }] }, { text: "HEMLIGT SVAR" });
    const { runId } = await fredrik.send(bot.id, "HEMLIGT MEDDELANDE");
    await fredrik.waitForRun(runId!);

    const evs = await martin.get(`/bots/${bot.id}/events`);
    expect(evs.status).toBe(200);
    expect(evs.body.events.length).toBeGreaterThan(0);
    const all = await martin.get(`/admin/events?botId=${bot.id}`);
    expect(all.status).toBe(200);
    expect(JSON.stringify(evs.body) + JSON.stringify(all.body)).not.toContain("HEMLIG");

    expect((await martin.get(`/bots/${bot.id}/messages`)).status).toBe(403);
    expect((await martin.get(`/memory?botId=${bot.id}`)).status).toBe(403);
    expect(JSON.stringify((await martin.get("/memory")).body)).not.toContain("HEMLIGT MINNE");
    expect((await martin.get(`/runs/${runId}`)).status).toBe(404);
    expect(Object.keys((await martin.get(`/bots/${bot.id}`)).body)).toEqual(["publicBot"]);

    expect((await martin.post(`/bots/${bot.id}/pause`)).status).toBe(200);
    expect((await fredrik.get(`/bots/${bot.id}`)).body.bot.paused).toBe(true);
    expect((await fredrik.get(`/bots/${bot.id}/events`)).body.events.some((e: { type: string; payload: { byAdmin?: boolean } }) => e.type === "bot.paused" && e.payload.byAdmin)).toBe(true);
    expect((await fredrik.get("/admin/events")).status).toBe(403);
  });

  it("realtime: colleagues get only public bot updates, never message events", async () => {
    const kWs = await kristoffer.ws();
    const fWs = await fredrik.ws();
    const bot = await fredrik.createBot(t, { instructions: "HEMLIG" });
    t.script.push({ text: "HEMLIGT SVAR" });
    await fredrik.waitForRun((await fredrik.send(bot.id, "HEMLIGT MEDDELANDE")).runId!);
    await fWs.waitFor((e) => e.type === "run.updated" && e.run.status === "completed");
    await kWs.waitFor((e) => e.type === "bot.public_updated" && e.bot.id === bot.id && e.bot.status === "idle");
    const kTypes = new Set(kWs.events.map((e) => e.type));
    expect([...kTypes].every((x) => ["hello", "bot.public_updated", "bot.deleted", "system.emergency_stop"].includes(x))).toBe(true);
    expect(JSON.stringify(kWs.events)).not.toContain("HEMLIG");
    expect(fWs.events.some((e) => e.type === "bot.updated" && e.bot.id === bot.id)).toBe(true);
    kWs.close();
    fWs.close();
  });

  it("the websocket rejects unauthenticated connections", async () => {
    const { default: WebSocket } = await import("ws");
    const ws = new WebSocket(`${t.baseUrl.replace("http", "ws")}/ws`);
    const code = await new Promise<number>((r) => ws.on("close", (c) => r(c)));
    expect(code).toBe(4401);
  });
});
