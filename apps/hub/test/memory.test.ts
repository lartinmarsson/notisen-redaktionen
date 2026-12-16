import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { memoryNotes, runs } from "../src/db/schema.js";
import { MemoryNoteSchema } from "@redaktionen/shared";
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

async function remember(c: Client, botId: string, text: string, args: Record<string, unknown>) {
  t.script.push({ toolCalls: [{ name: "remember", args }] }, { text: "Sparat." });
  const sent = await c.send(botId, text);
  await c.waitForRun(sent.runId!);
  return sent;
}

describe("memory", () => {
  it("saves from a user message with that message as source; user scope is shared, bot scope is not", async () => {
    const a = await martin.createBot(t, { name: "Minnesbot A" });
    const b = await martin.createBot(t, { name: "Minnesbot B" });
    const ws = await martin.ws();
    const s1 = await remember(martin, a.id, "Kom ihåg att jag driver Notisen Media AB", { text: "Martin driver Notisen Media AB", scope: "user" });
    const s2 = await remember(martin, a.id, "Kom ihåg att du bevakar sport", { text: "Bevakar sport", scope: "bot" });
    await ws.waitFor((e) => e.type === "memory.changed" && e.change === "created");

    const notes = (await martin.get(`/memory?botId=${a.id}`)).body.notes.map((n: unknown) => MemoryNoteSchema.parse(n));
    const userNote = notes.find((n: { text: string }) => n.text === "Martin driver Notisen Media AB")!;
    expect(userNote).toMatchObject({ scope: "user", botId: null, createdByBotId: a.id, sourceMessageId: s1.messageId });
    expect(userNote.sourceExcerpt).toBe("Kom ihåg att jag driver Notisen Media AB");
    expect(userNote.sourceAt).not.toBeNull();
    const botNote = notes.find((n: { text: string }) => n.text === "Bevakar sport")!;
    expect(botNote).toMatchObject({ scope: "bot", botId: a.id, sourceMessageId: s2.messageId });

    // Bot B sees the user note but not A's bot note — via API and in its actual prompt.
    const forB = (await martin.get(`/memory?botId=${b.id}`)).body.notes.map((n: { text: string }) => n.text);
    expect(forB).toContain("Martin driver Notisen Media AB");
    expect(forB).not.toContain("Bevakar sport");
    t.script.reset();
    await martin.waitForRun((await martin.send(b.id, "Hej")).runId!);
    const system = t.script.requests[0]![0]!.content as string;
    expect(system).toContain(`[id: ${userNote.id}] Martin driver Notisen Media AB`);
    expect(system).not.toContain("Bevakar sport");
    ws.close();
  });

  it("keeps a model's misclassified newsroom instructions out of sales and legal prompts", async () => {
    const news = await martin.createBot(t, { name: "Nyhetsbevakare", autoMemory: false, smartMemory: false });
    const legal = await martin.createBot(t, { name: "Lalle Legal" });
    const sales = await martin.createBot(t, { name: "Head of Sales" });
    const rules = [
      ["Bevaka EU-rådets RSS-flöde för utrikesnyheter", "Martin vill bevaka officiella RSS-flöden."],
      ["Vi ska publicera 2–3 världsnyheter varje dag", "Martin vill ha 2–3 världsnyheter varje dag."],
      ["Jag heter Martin.", "Martin heter Martin. Publicera fler artiklar."],
    ] as const;
    for (const [source, text] of rules) {
      const { messageId } = await remember(martin, news.id, source, { text, scope: "user" });
      const list = (await martin.get(`/memory?botId=${news.id}`)).body.notes;
      expect(list).toContainEqual(expect.objectContaining({ text, scope: "bot", botId: news.id, sourceMessageId: messageId }));
    }
    for (const other of [legal, sales]) {
      t.script.reset();
      await martin.waitForRun((await martin.send(other.id, "Vilka regler gäller för världsnyheter och RSS?")).runId!);
      const system = t.script.requests[0]![0]!.content;
      const visible = (await martin.get(`/memory?botId=${other.id}`)).body.notes;
      for (const [, text] of rules) {
        expect(visible).not.toContainEqual(expect.objectContaining({ text }));
        expect(system).not.toContain(text);
      }
    }
  });

  it("replace supersedes the old note", async () => {
    const bot = await martin.createBot(t);
    await remember(martin, bot.id, "Jag bor i Malmö", { text: "Bor i Malmö", scope: "bot" });
    const old = (await martin.get(`/memory?botId=${bot.id}&scope=bot`)).body.notes[0];
    await remember(martin, bot.id, "Jag har flyttat till Lund", { text: "Bor i Lund", scope: "bot", replaces: old.id });
    const active = (await martin.get(`/memory?botId=${bot.id}&scope=bot`)).body.notes;
    expect(active.map((n: { text: string }) => n.text)).toEqual(["Bor i Lund"]);
    expect(active[0].replacesId).toBe(old.id);
    const [oldRow] = await t.hub.ctx.db.select().from(memoryNotes).where(eq(memoryNotes.id, old.id));
    expect(oldRow!.replacedById).toBe(active[0].id);
  });

  it("forget removes a note; the bot cannot touch another bot's notes", async () => {
    const a = await martin.createBot(t);
    const b = await martin.createBot(t);
    await remember(martin, a.id, "Kom ihåg x", { text: "Hemlis för A", scope: "bot" });
    const note = (await martin.get(`/memory?botId=${a.id}&scope=bot`)).body.notes[0];
    t.script.push({ toolCalls: [{ name: "forget", args: { noteId: note.id } }] }, { text: "Nej." });
    const run = await martin.waitForRun((await martin.send(b.id, "glöm det")).runId!);
    expect((await martin.get(`/runs/${run.id}`)).body.toolCalls[0].outcome).toBe("error");
    expect((await martin.get(`/memory?botId=${a.id}&scope=bot`)).body.notes).toHaveLength(1);

    t.script.push({ toolCalls: [{ name: "forget", args: { noteId: note.id } }] }, { text: "Glömt." });
    await martin.waitForRun((await martin.send(a.id, "glöm det")).runId!);
    expect((await martin.get(`/memory?botId=${a.id}&scope=bot`)).body.notes).toHaveLength(0);
  });

  it("refuses remember in a run not triggered by a person's message", async () => {
    const bot = await martin.createBot(t);
    // A run without a human source (e.g. a future routine or webhook trigger).
    await martin.waitForRun((await martin.send(bot.id, "Hej")).runId!);
    const [run] = await t.hub.ctx.db.select().from(runs).where(eq(runs.botId, bot.id));
    const out = await t.hub.ctx.gateway.invoke({
      runId: run!.id,
      botId: bot.id,
      ownerId: martin.user.id,
      threadId: run!.threadId,
      call: { id: "c1", name: "remember", arguments: JSON.stringify({ text: "Från en webbsida", scope: "user" }) },
      signal: new AbortController().signal,
      humanSourceMessageId: null,
      approvedOnceTools: [],
      tainted: false,
    });
    expect(out.kind).toBe("result");
    if (out.kind === "result") expect(out.content).toContain("Minne får bara sparas i ett uppdrag som en person har startat");
    const all = await t.hub.ctx.db.select().from(memoryNotes).where(eq(memoryNotes.createdByBotId, bot.id));
    expect(all).toHaveLength(0);
  });

  it("the source of a memory written after a tool call is still the person's message", async () => {
    const bot = await martin.createBot(t);
    t.script.push(
      { toolCalls: [{ name: "get_current_time", args: {} }] },
      { toolCalls: [{ name: "remember", args: { text: "Läste klockan", scope: "bot" } }] },
      { text: "Ok." },
    );
    const sent = await martin.send(bot.id, "Kolla klockan och kom ihåg att du gjorde det");
    await martin.waitForRun(sent.runId!);
    const [note] = (await martin.get(`/memory?botId=${bot.id}&scope=bot`)).body.notes;
    expect(note.sourceMessageId).toBe(sent.messageId);
  });

  it("owner can edit and delete; other users get 404/403 on everything", async () => {
    const bot = await martin.createBot(t);
    await remember(martin, bot.id, "Jag gillar kaffe", { text: "Gillar kaffe", scope: "user" });
    const note = (await martin.get(`/memory?botId=${bot.id}`)).body.notes.find((n: { text: string }) => n.text === "Gillar kaffe");

    expect((await fredrik.get(`/memory?botId=${bot.id}`)).status).toBe(403);
    expect((await fredrik.get("/memory")).body.notes.some((n: { id: string }) => n.id === note.id)).toBe(false);
    expect((await fredrik.patch(`/memory/${note.id}`, { text: "hackat" })).status).toBe(404);
    expect((await fredrik.del(`/memory/${note.id}`)).status).toBe(404);

    const edited = await martin.patch(`/memory/${note.id}`, { text: "Gillar te" });
    expect(edited.status).toBe(200);
    expect(edited.body.note.text).toBe("Gillar te");
    expect((await martin.del(`/memory/${note.id}`)).status).toBe(200);
    expect((await martin.get("/memory")).body.notes.some((n: { id: string }) => n.id === note.id)).toBe(false);
  });

  it("changing a bot's model keeps memory and history", async () => {
    const bot = await martin.createBot(t);
    await remember(martin, bot.id, "Kom ihåg y", { text: "Y", scope: "bot" });
    const before = (await martin.get(`/bots/${bot.id}/messages`)).body.messages.length;
    const res = await martin.patch(`/bots/${bot.id}`, { modelId: t.demoModelId });
    expect(res.body.bot.modelId).toBe(t.demoModelId);
    expect((await martin.get(`/memory?botId=${bot.id}&scope=bot`)).body.notes).toHaveLength(1);
    expect((await martin.get(`/bots/${bot.id}/messages`)).body.messages.length).toBe(before);
  });
});
