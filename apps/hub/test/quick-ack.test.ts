import type { Group, Message, RealtimeEvent } from "@redaktionen/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { models, runs } from "../src/db/schema.js";
import { ackLineFromAnswer, ackLineFromJson, cleanAckLine } from "../src/engine/ack-line.js";
import { needsAckModel, receiptText, wantsReceipt } from "../src/engine/ack-message.js";
import { quickAckApplies, RECEIPT_DELAY_MS } from "../src/engine/ack.js";
import { unreadCount } from "../src/services/bots.js";
import { parseTierAnswer } from "../src/engine/tiers.js";
import { type ChatMessage, type ModelRequest, type ModelTurn, ProviderError } from "../src/providers/types.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";
import { ScriptedProvider, type ScriptStep, type ScriptTurn } from "./support/scripted-provider.js";

/** Records whether each request asked for a reasoning effort. */
class EffortProvider extends ScriptedProvider {
  readonly hadEffortKey: boolean[] = [];
  override reset(): void {
    super.reset();
    this.hadEffortKey.length = 0;
  }
  override streamTurn(req: ModelRequest): Promise<ModelTurn> {
    this.hadEffortKey.push("reasoningEffort" in req);
    return super.streamTurn(req);
  }
}

let t: TestHub;
let martin: Client;
let light: string;
let heavy: string;
const script = new EffortProvider();

beforeAll(async () => {
  t = await startHub({ config: { quickAck: true }, script });
  martin = await t.login("Martin");
  light = await t.scriptedModel("scripted-light", "Lätt testmodell");
  heavy = await t.scriptedModel("scripted-heavy", "Tung testmodell");
});
afterAll(() => t.close());
beforeEach(async () => {
  script.reset();
  t.hub.ctx.config.quickAck = true;
  await t.hub.ctx.db.update(models).set({ reasoningEffort: null }).where(eq(models.id, light));
});

const systemOf = (msgs: ChatMessage[]) => String(msgs[0]?.content ?? "");
const isAck = (msgs: ChatMessage[]) => systemOf(msgs).startsWith("Du skriver en statusrad");
const isClassify = (msgs: ChatMessage[]) => systemOf(msgs).startsWith("Du sorterar uppgifter");
/** Answers the ack call with `ack` and every other call with `main`, whichever comes first. */
const route =
  (ack: ScriptTurn, main: ScriptTurn): ScriptStep =>
  (msgs) =>
    isAck(msgs) ? ack : main;

async function send(botId: string, text: string, extra: Record<string, unknown> = {}) {
  const res = await martin.post(`/bots/${botId}/messages`, { text, ...extra });
  expect(res.status).toBe(201);
  return res.body.runId as string;
}
const statusLines = (events: RealtimeEvent[], runId: string) =>
  events.flatMap((e) => (e.type === "run.updated" && e.run.id === runId ? [e.run.statusLine] : []));
async function dbRun(runId: string) {
  const [row] = await t.hub.ctx.db.select().from(runs).where(eq(runs.id, runId));
  return row!;
}
async function until<T>(f: () => Promise<T>, ok: (v: T) => boolean, timeoutMs = 6000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await f();
    if (ok(v)) return v;
    if (Date.now() > deadline) throw new Error(`never matched: ${JSON.stringify(v)}`);
    await new Promise((r) => setTimeout(r, 40));
  }
}
const ackRequests = () => script.requests.filter(isAck).length;

describe("the quick line: washing and parsing", () => {
  it("uses varied contextual first-person receipts without copying identifiers or claims of success", () => {
    const task = "Har vi obesvarade mejl på test@example.invalid?";
    expect(needsAckModel(task)).toBe(false);
    const first = receiptText(task, "Jag har redan skickat mejlet …", null, "a");
    expect(first).toMatch(/mejl/);
    const second = receiptText(task, "Jag kollar test@example.invalid …", first, "a");
    expect(second).not.toBe(first);
    expect(second).toMatch(/mejl/);
    expect([first, second].join(" ")).not.toMatch(/@|example|skickat/);
    expect(receiptText("Testa kopplingen till Desk igen", undefined, null, "b")).toContain("Desk");
    expect(receiptText("Kontrollera budgeten", "Kollar budgeten …", null, "c")).toBe("Jag kollar budgeten.");
    for (const text of ["", "Tack!", "Hej", "Bra", "Avbryt nu", "Stopp."]) expect(wantsReceipt(text)).toBe(false);
  });

  it("reserves receipts for work and live data, with no boilerplate when context is missing", () => {
    for (const q of [
      "så vi försöker undvika att ha samma bilder återkommande",
      "Slänger du ut nu ett snabbt svar alltid? Även på såna här frågor?",
      "Varför svarar du alltid så snabbt?", "Har du förstått?", "Vad är CRM?",
      "Kom ihåg att vi vill ha fler källor", "Använd inte samma bild igen", "Kan du låta bli?",
      "Kolla inte inkorgen", "Tack för att du kollade mejlen!", "Hur tänkte du där?",
    ]) {
      expect(wantsReceipt(q), q).toBe(false);
      expect(needsAckModel(q), q).toBe(false);
    }
    for (const q of [
      "Har det kommit in några mail på redaktionen som är obesvarade?",
      "Kan du kolla nu igen koppling till Desk?", "Hitta nya källor", "Sök på nätet efter rapporten",
      "Jag hade velat att du kan sätta upp en rutin för felanmälningar.",
    ]) expect(wantsReceipt(q), q).toBe(true);
    expect(receiptText("Undersök budgeten", undefined, null, "a")).toBeNull();
    expect(receiptText("Undersök budgeten", "Jag går igenom det nu.", null, "a")).toBeNull();
    expect(receiptText("Kolla inkorgen", "Jag kollar upp det.", null, "a")).toMatch(/inkorgen|mejlen/);
  });

  it("one short line, no quotes or markdown, cut at a word; empty, questions and answers are dropped", () => {
    expect(cleanAckLine("Kollar inkorgen och skriver ett utkast till svar")).toBe("Kollar inkorgen och skriver ett utkast till svar …");
    expect(cleanAckLine('  "Läser rapporten."  ')).toBe("Läser rapporten …");
    expect(cleanAckLine("**Söker i kalendern**")).toBe("Söker i kalendern …");
    expect(cleanAckLine("Rad: `Letar fram fakturan`")).toBe("Letar fram fakturan …");
    expect(cleanAckLine("« Sammanfattar mejlen »")).toBe("Sammanfattar mejlen …");
    const long = cleanAckLine(`Går igenom ${"alla mejl från förra veckan ".repeat(5)}och sorterar dem`)!;
    expect(long.length).toBeLessThanOrEqual(80);
    expect(long).toMatch(/^Går igenom alla mejl från förra veckan .*[a-zåäö] …$/);
    expect(cleanAckLine("Kollar inkorgen\nSedan skriver jag svaret")).toBeNull();
    expect(cleanAckLine("")).toBeNull();
    expect(cleanAckLine("   \n  ")).toBeNull();
    expect(cleanAckLine('""')).toBeNull();
    expect(cleanAckLine("Vill du att jag skickar mejlet?")).toBeNull();
    expect(cleanAckLine("Svaret är 42. Det beror på att budgeten räcker.")).toBeNull();
    expect(cleanAckLine("Räknar t.ex. på budgeten")).toBe("Räknar t.ex. på budgeten …");
    expect(cleanAckLine(42)).toBeNull();
  });

  it("reads the line from JSON and the tier as before; a one-word answer still gives the tier", () => {
    const json = '{"nivå": "tung", "rad": "Gör en plan för kvartalet"}';
    expect(parseTierAnswer(json)).toBe("heavy");
    expect(ackLineFromJson(json)).toBe("Gör en plan för kvartalet …");
    expect(ackLineFromJson('```json\n{"nivå":"lätt","rad":"Hälsar tillbaka"}\n```')).toBe("Hälsar tillbaka …");
    expect(ackLineFromJson('{"nivå":"lätt", "rad": "Hälsar \\"glatt\\" tillbaka",}')).toBe('Hälsar "glatt" tillbaka …');
    expect(ackLineFromJson("lätt")).toBeNull();
    expect(parseTierAnswer("lätt")).toBe("light");
    expect(ackLineFromAnswer("Läser mejlet")).toBe("Läser mejlet …");
    expect(ackLineFromAnswer('{"rad":"Läser mejlet"}')).toBe("Läser mejlet …");
  });

  it("applies only to a person's message in a DM, and only when switched on", () => {
    const on = { quickAck: true };
    expect(quickAckApplies(on, { trigger: "message", groupId: null })).toBe(true);
    expect(quickAckApplies({ quickAck: false }, { trigger: "message", groupId: null })).toBe(false);
    expect(quickAckApplies(on, { trigger: "message", groupId: "g" })).toBe(false);
    for (const trigger of ["routine", "exchange", "slack", "group_turn", "handoff", "webhook"] as const) {
      expect(quickAckApplies(on, { trigger, groupId: null })).toBe(false);
    }
  });
});

describe("the quick line with the classification (one call)", () => {
  it("the classification gives the tier and line, but a fast answer needs no receipt", async () => {
    const bot = await martin.createBot(t, { lightModelId: light, heavyModelId: heavy });
    const ws = await martin.ws();
    script.push({ text: '{"nivå": "tung", "rad": "Gör en plan för kvartalet och räknar på budgeten"}' }, { chunks: ["Här ", "är planen."], delayMs: 50 });
    const runId = await send(bot.id, "Gör en plan i fem steg för nästa kvartal och räkna på budgeten");
    const r = await martin.waitForRun(runId);
    expect(r).toMatchObject({ status: "completed", tier: "heavy", tierReason: "classified", modelId: heavy });
    expect(script.models).toEqual(["scripted-light", "scripted-heavy"]);
    expect(isClassify(script.requests[0]!)).toBe(true);
    expect(systemOf(script.requests[0]!)).toContain("JSON");
    // Shown as the status line until the answer took over …
    await ws.waitFor((e) => e.type === "run.updated" && e.run.id === runId && e.run.status === "completed");
    const lines = statusLines(ws.events, runId);
    ws.close();
    expect(lines).toContain("Gör en plan för kvartalet och räknar på budgeten …");
    expect(lines.indexOf("Gör en plan för kvartalet och räknar på budgeten …")).toBeLessThan(lines.lastIndexOf(null));
    // … not "Tänker …" right after it.
    const shown = lines.indexOf("Gör en plan för kvartalet och räknar på budgeten …");
    expect(lines.slice(shown + 1, shown + 2)).not.toContain("Tänker …");
    // Not in the thread or in what the model sees.
    const { messages } = (await martin.get(`/bots/${bot.id}/messages`)).body;
    expect(messages.some((m: Message) => m.kind === "ack")).toBe(false);
    expect(JSON.stringify(messages)).not.toContain("räknar på budgeten …");
    expect(JSON.stringify(script.requests[1])).not.toContain("Gör en plan för kvartalet och räknar");
    // One call: its cost is in the run's, and it is measured as "classify".
    expect(r.tokensIn).toBe(200);
    const row = await dbRun(runId);
    expect(row.timings?.map((x) => x.kind)).toContain("classify");
    expect(row.timings?.find((x) => x.kind === "classify")).toMatchObject({ model: "Lätt testmodell", tokensIn: 100, tokensOut: 20, toolCalls: 0 });
    expect(row.timings?.some((x) => x.kind === "ack")).toBe(false);
  });

  it("the model starts as soon as the tier has streamed; the line and the call's cost land when the call ends", async () => {
    const bot = await martin.createBot(t, { lightModelId: light, heavyModelId: heavy });
    const ws = await martin.ws();
    script.push(
      { chunks: ['{"nivå": "tung", ', '"rad": "Gör en plan för kvartalet"}'], delayMs: 250 },
      { chunks: ["Här ", "är planen."], delayMs: 500 },
    );
    const runId = await send(bot.id, "Gör en plan i fem steg för nästa kvartal");
    const r = await martin.waitForRun(runId);
    expect(r).toMatchObject({ status: "completed", tier: "heavy", tierReason: "classified", modelId: heavy });
    await ws.waitFor((e) => e.type === "run.updated" && e.run.id === runId && e.run.status === "completed");
    const lines = statusLines(ws.events, runId);
    ws.close();
    // The line came while the model was already working, and "Tänker …" never came back after it.
    const shown = lines.indexOf("Gör en plan för kvartalet …");
    expect(shown).toBeGreaterThan(lines.indexOf("Tänker …"));
    expect(lines.slice(shown + 1)).not.toContain("Tänker …");
    const row = await until(
      () => dbRun(runId),
      (x) => x.tokensIn === 200,
    );
    const classify = row.timings!.find((x) => x.kind === "classify")!;
    const model = row.timings!.find((x) => x.kind === "model")!;
    expect(Date.parse(model.at)).toBeLessThan(Date.parse(classify.at) + classify.ms);
    expect(classify.ms).toBeGreaterThanOrEqual(450);
  });

  it("a one-word answer works as before (no line)", async () => {
    const bot = await martin.createBot(t, { lightModelId: light, heavyModelId: heavy });
    const ws = await martin.ws();
    script.push({ text: "Lätt." }, { text: "Hej!" });
    const runId = await send(bot.id, "Hej");
    expect(await martin.waitForRun(runId)).toMatchObject({ status: "completed", tier: "light", modelId: light });
    await ws.waitFor((e) => e.type === "run.updated" && e.run.id === runId && e.run.status === "completed");
    const lines = statusLines(ws.events, runId);
    ws.close();
    expect(lines.filter((l) => l !== null && l !== "Tänker …")).toEqual([]);
    expect(script.models).toEqual(["scripted-light", "scripted-light"]);
  });

  it('asks for reasoning effort "low" only when the classifier\'s row has one', async () => {
    const bot = await martin.createBot(t, { lightModelId: light, heavyModelId: heavy });
    script.push({ text: "lätt" }, { text: "Hej!" });
    await martin.waitForRun(await send(bot.id, "Hej"));
    expect(script.hadEffortKey[0]).toBe(false);
    await t.hub.ctx.db.update(models).set({ reasoningEffort: "high" }).where(eq(models.id, light));
    script.push({ text: "lätt" }, { text: "Hej!" });
    await martin.waitForRun(await send(bot.id, "Hej igen"));
    expect(script.efforts[2]).toBe("low");
  });

  it("quickAck off: today's prompt, no line, no ack call", async () => {
    t.hub.ctx.config.quickAck = false;
    const bot = await martin.createBot(t, { lightModelId: light, heavyModelId: heavy });
    script.push({ text: "tung" }, { text: "Planen." });
    expect(await martin.waitForRun(await send(bot.id, "Planera"))).toMatchObject({ tier: "heavy", tierReason: "classified" });
    expect(systemOf(script.requests[0]!)).not.toContain("JSON");
    expect(systemOf(script.requests[0]!)).toContain("Svara med exakt ett ord");
    const locked = await martin.createBot(t, { lightModelId: light, lockedTier: "standard" });
    script.push({ text: "Svar." });
    expect(await martin.waitForRun(await send(locked.id, "Hej"))).toMatchObject({ status: "completed", tierReason: "bot_lock" });
    expect(script.models.slice(2)).toEqual(["scripted"]);
  });
});

describe("the quick line on its own, next to the real call", () => {
  it.each([true, false])("no extra bubble or line for a slow conversational reply (locked %s)", async locked => {
    const bot = await martin.createBot(t, { lightModelId: light, ...(locked ? { lockedTier: "standard" as const } : {}) });
    if (!locked) script.push({ text: "standard" });
    script.push({ text: "Jag svarar direkt.", delayMs: RECEIPT_DELAY_MS + 450 });
    const runId = await send(bot.id, locked ? "så vi försöker undvika att ha samma bilder återkommande" :
      "Slänger du ut nu ett snabbt svar alltid? Även på såna här frågor?");
    expect((await martin.waitForRun(runId)).status).toBe("completed");
    const rows: Message[] = (await martin.get("/bots/" + bot.id + "/messages")).body.messages;
    expect(rows.filter(m => m.senderType === "bot")).toMatchObject([{ kind: "chat", text: "Jag svarar direkt." }]);
    expect(ackRequests()).toBe(0);
    if (!locked) expect(systemOf(script.requests[0]!)).toContain("Svara med exakt ett ord");
  });

  it("saves one stable receipt across tool steps, not an unread answer or future model context", async () => {
    const bot = await martin.createBot(t, { lightModelId: light, lockedTier: "standard" });
    const ws = await martin.ws();
    script.push(
      { toolCalls: [{ name: "list_files", args: {} }] },
      { text: "Här är förslaget.", delayMs: RECEIPT_DELAY_MS + 800 },
    );
    const runId = await send(bot.id, "Hur kan vi fånga upp felanmälningarna?");
    await ws.waitFor(e => e.type === "message.created" && e.message.runId === runId && e.message.kind === "ack");
    const run = await martin.waitForRun(runId);
    const receipts = ws.events.filter(e => e.type === "message.created" && e.message.runId === runId && e.message.kind === "ack");
    ws.close();
    expect(receipts).toHaveLength(1);
    expect(run.status).toBe("completed");
    expect(ackRequests()).toBe(0);
    const rows: Message[] = (await martin.get(`/bots/${bot.id}/messages`)).body.messages;
    expect(rows.map(m => m.kind)).toEqual(["chat", "ack", "chat"]);
    const ack = rows[1]!;
    expect(ack).toMatchObject({ runId, senderType: "bot", senderBotId: bot.id, status: "complete" });
    expect(ack.text).toContain("felanmälningarna");
    expect(await unreadCount(t.hub.ctx.db, ack.threadId, rows[0]!.senderUserId!)).toBe(1);
    expect((await martin.post(`/messages/${ack.id}/feedback`, { rating: "up" })).status).toBe(400);
    script.push({ text: "Nästa svar." });
    await martin.waitForRun(await send(bot.id, "Sammanfatta förslaget", { replyToId: ack.id }));
    expect(JSON.stringify(script.requests.at(-1))).not.toContain(ack.text);
    expect(JSON.stringify(script.requests.at(-1))).toContain("Här är förslaget.");
  });

  it("never adds a receipt once streaming has begun, even when the answer takes a while", async () => {
    const bot = await martin.createBot(t);
    script.push({ chunks: ["Jag ", "kollar ", "nu."], delayMs: 440 });
    const runId = await send(bot.id, "Testa kopplingen till Desk");
    await martin.waitForRun(runId);
    const rows: Message[] = (await martin.get(`/bots/${bot.id}/messages`)).body.messages;
    expect(rows.filter(m => m.senderType === "bot")).toMatchObject([{ kind: "chat", text: "Jag kollar nu." }]);
  });

  it("drops the original receipt if the owner steers before it lands", async () => {
    const bot = await martin.createBot(t);
    script.push({ text: "Första svaret.", delayMs: RECEIPT_DELAY_MS + 600 }, { text: "Justerat." });
    const runId = await send(bot.id, "Kolla inkorgen");
    await until(async () => script.requests.length, n => n === 1);
    expect(await martin.send(bot.id, "Bara gårdagens mejl")).toMatchObject({ runId, steered: true });
    await martin.waitForRun(runId);
    const rows: Message[] = (await martin.get(`/bots/${bot.id}/messages`)).body.messages;
    expect(rows.some(m => m.kind === "ack")).toBe(false);
  });

  it("a locked bot with a Lätt model: the line shows while the real call runs; its cost counts", async () => {
    const bot = await martin.createBot(t, { lightModelId: light, lockedTier: "standard" });
    const ws = await martin.ws();
    const step = route({ text: "Letar fram siffrorna" }, { chunks: ["Klart."], delayMs: RECEIPT_DELAY_MS + 700 });
    script.push(step, step);
    const runId = await send(bot.id, "Hur gick försäljningen i november?");
    await ws.waitFor((e) => e.type === "run.updated" && e.run.id === runId && e.run.statusLine === "Letar fram siffrorna …");
    const r = await martin.waitForRun(runId);
    ws.close();
    expect(r).toMatchObject({ status: "completed", tierReason: "bot_lock", modelId: t.scriptedModelId });
    expect(script.models.sort()).toEqual(["scripted", "scripted-light"]);
    expect(ackRequests()).toBe(1);
    expect(script.offered[script.requests.findIndex(isAck)]).toEqual([]);
    expect(JSON.stringify(script.requests.find((m) => !isAck(m)))).not.toContain("Letar fram siffrorna");
    const row = await until(() => dbRun(runId), (x) => x.tokensIn === 200);
    expect(row.costUsd).toBeGreaterThan(0);
    expect(row.timings?.map((x) => x.kind)).toContain("ack");
    expect(row.timings?.some((x) => x.kind === "classify")).toBe(false);
    const { messages } = (await martin.get(`/bots/${bot.id}/messages`)).body;
    expect(messages.filter((m: Message) => m.senderType === "bot")).toMatchObject([
      { kind: "ack", text: "Jag letar fram siffrorna.", status: "complete", runId },
      { kind: "chat", text: "Klart." },
    ]);
  });

  it("the real call never waits for a slow line; a late line is dropped", async () => {
    const bot = await martin.createBot(t, { lightModelId: light, lockedModelId: heavy });
    const ws = await martin.ws();
    const step = route({ text: "Kollar saken", delayMs: 2500 }, { text: "Svar." });
    script.push(step, step);
    const started = Date.now();
    const runId = await send(bot.id, "Kolla saken");
    const r = await martin.waitForRun(runId);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(r).toMatchObject({ status: "completed", modelId: heavy });
    // The line arrives after the answer: never shown, but its cost still counts (the timing is stored just
    // before the cost, so wait for the cost).
    const row = await until(() => dbRun(runId), (x) => x.tokensIn === 200);
    expect(row.timings?.some((y) => y.kind === "ack")).toBe(true);
    expect(row.statusLine).toBeNull();
    expect(statusLines(ws.events, runId)).not.toContain("Kollar saken …");
    ws.close();
  });

  it("a line after a tool took the status line is dropped too", async () => {
    const bot = await martin.createBot(t, { lightModelId: light, lockedTier: "standard" });
    const ws = await martin.ws();
    const ack: ScriptTurn = { text: "Söker i minnet", delayMs: 700 };
    const steps: ScriptStep[] = [
      route(ack, { toolCalls: [{ name: "list_files", args: {} }] }),
      route(ack, { toolCalls: [{ name: "list_files", args: {} }] }),
      route(ack, { text: "Inget hittat.", delayMs: 900 }),
    ];
    script.push(...steps);
    const runId = await send(bot.id, "Undersök vad vi vet om x");
    const r = await martin.waitForRun(runId);
    expect(r.status).toBe("completed");
    await until(() => dbRun(runId), (x) => (x.timings ?? []).some((y) => y.kind === "ack"));
    expect(statusLines(ws.events, runId)).not.toContain("Söker i minnet …");
    ws.close();
  });

  it("a failed line never fails the run or shows", async () => {
    const bot = await martin.createBot(t, { lightModelId: light, lockedTier: "standard" });
    const step = route({ error: new ProviderError("http", "HTTP 503", "", 503) }, { text: "Svar.", delayMs: 200 });
    script.push(step, step);
    const runId = await send(bot.id, "Vad hände i går?");
    const r = await martin.waitForRun(runId);
    expect(r).toMatchObject({ status: "completed", error: null });
    expect(ackRequests()).toBe(1);
    const { messages } = (await martin.get(`/bots/${bot.id}/messages`)).body;
    expect(messages.filter((m: { senderType: string }) => m.senderType === "system")).toEqual([]);
    expect(messages.at(-1).text).toBe("Svar.");
    expect(r.tokensIn).toBe(100);
  });

  it("a stopped run stops the line", async () => {
    const bot = await martin.createBot(t, { lightModelId: light, lockedTier: "standard" });
    const step = route({ text: "x", hang: true }, { chunks: [], hang: true });
    script.push(step, step);
    const runId = await send(bot.id, "Vad hände i går?");
    await until(async () => script.requests.length, (n) => n === 2);
    expect((await martin.post(`/runs/${runId}/stop`)).status).toBe(200);
    const r = await martin.waitForRun(runId);
    expect(r.status).toBe("stopped");
    await new Promise((res) => setTimeout(res, 200));
    const row = await dbRun(runId);
    expect((row.timings ?? []).some((y) => y.kind === "ack")).toBe(false);
    expect(row.statusLine).not.toBe("x …");
  });

  it("no line without a Lätt model of its own, or when the run is on the Lätt model", async () => {
    const plain = await martin.createBot(t, { heavyModelId: heavy, lockedTier: "heavy" });
    script.push({ text: "Svar." });
    expect(await martin.waitForRun(await send(plain.id, "Hej"))).toMatchObject({ status: "completed" });
    const onLight = await martin.createBot(t, { lightModelId: light, lockedTier: "light" });
    script.push({ text: "Svar." });
    expect(await martin.waitForRun(await send(onLight.id, "Hej"))).toMatchObject({ status: "completed", modelId: light });
    expect(ackRequests()).toBe(0);
    expect(script.models).toEqual(["scripted-heavy", "scripted-light"]);
  });

  it("no line on the demo model", async () => {
    // Locked: the run is on the demo model, the Lätt model is never asked.
    const locked = await martin.createBot(t, { modelId: t.demoModelId, lightModelId: light, lockedTier: "standard" });
    expect(await martin.waitForRun(await send(locked.id, "Hej"))).toMatchObject({ status: "completed" });
    expect(script.models).toEqual([]);
    // Classified to the demo model: the classification's line is not shown.
    const ws = await martin.ws();
    const classified = await martin.createBot(t, { modelId: t.demoModelId, lightModelId: light });
    script.push({ text: '{"nivå":"standard","rad":"Tittar på saken"}' });
    const runId = await send(classified.id, "Hej");
    expect(await martin.waitForRun(runId)).toMatchObject({ status: "completed", tierReason: "classified", modelId: t.demoModelId });
    expect(statusLines(ws.events, runId)).not.toContain("Tittar på saken …");
    ws.close();
  });

  it("no line for a routine's run or a group", async () => {
    const steps = Array.from({ length: 20 }, () => route({ text: "FEL: kvittens" }, { text: "Klart." }));
    script.push(...steps);
    const bot = await martin.createBot(t, { lightModelId: light, lockedTier: "standard" });
    const routine = (
      await martin.post(`/bots/${bot.id}/routines`, { name: "Koll", task: "Kolla läget", schedule: { kind: "weekly", days: [5], times: ["15:00"] } })
    ).body.routine;
    expect((await martin.post(`/routines/${routine.id}/run`)).status).toBe(202);
    await until(async () => (await martin.get(`/routines/${routine.id}/runs`)).body.runs, (rs: { status: string }[]) => rs.length > 0 && rs[0]!.status === "completed");

    const other = await martin.createBot(t, { lightModelId: light, lockedTier: "standard" });
    const g = (await martin.post("/groups", { botIds: [bot.id, other.id] })).body.group as Group;
    expect((await martin.post(`/groups/${g.id}/messages`, { text: `@${bot.name} hej` })).status).toBe(201);
    let quiet = 0;
    await until(
      async () => {
        const cur = (await martin.get(`/groups/${g.id}`)).body.group as Group;
        quiet = !cur.activeRunId && cur.queuedBotIds.length === 0 ? quiet + 1 : 0;
        return quiet;
      },
      (q) => q >= 3,
    );
    const groupRuns = await t.hub.ctx.db.select().from(runs).where(eq(runs.groupId, g.id));
    expect(groupRuns.length).toBeGreaterThan(0);
    expect(ackRequests()).toBe(0);
  });
});
