import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { events as activityLog, models, providers } from "../src/db/schema.js";
import { DEMO_REVIEW_MODEL_NAME } from "../src/db/seed.js";
import { parseIndependentReview, sameProvider } from "../src/engine/review.js";
import { guessVendor } from "../src/lib/vendor.js";
import { defineTool } from "../src/gateway/types.js";
import { updateSettings } from "../src/services/settings.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/** Test-only read tool that "fetches" an address. */
const fetchPage = defineTool({
  name: "test_fetch_page",
  description: "Testverktyg: hämtar en sida.",
  schema: z.object({ url: z.string() }),
  toolClass: "read",
  categories: [],
  statusLine: () => "Hämtar …",
  summarize: (a) => `Hämta ${a.url}`,
  async execute(a) {
    return `Sidan ${a.url} säger: omsättningen var 4,2 miljoner kronor.`;
  },
});
const otherTool = defineTool({
  name: "test_internal_note",
  description: "Testverktyg: en intern anteckning.",
  schema: z.object({}),
  toolClass: "read",
  categories: [],
  statusLine: () => "…",
  summarize: () => "…",
  async execute() {
    return "HEMLIG-SPÅR-ANTECKNING som granskaren aldrig ska se";
  },
});

let t: TestHub;
let martin: Client;
let fredrik: Client;
/** A scripted model on another provider: the reviewer. */
let reviewer: string;
/** A scripted model on the bots' own provider. */
let sameProviderModel: string;

beforeAll(async () => {
  t = await startHub({ extraTools: [fetchPage, otherTool] });
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
  const { db } = t.hub.ctx;
  const [p] = await db
    .insert(providers)
    .values({ name: "Testgranskare", kind: "mock" })
    .onConflictDoUpdate({ target: providers.name, set: { enabled: true } })
    .returning();
  const [m] = await db
    .insert(models)
    .values({ providerId: p!.id, name: "scripted-review", displayName: "Granskarmodell", inputPricePerMTok: 1, outputPricePerMTok: 2 })
    .onConflictDoUpdate({ target: [models.providerId, models.name], set: { enabled: true } })
    .returning();
  reviewer = m!.id;
  sameProviderModel = await t.scriptedModel("scripted-same-provider", "Samma leverantör");
});
afterAll(() => t.close());
beforeEach(async () => {
  t.script.reset();
  await updateSettings(t.hub.ctx.db, { defaultReviewModelId: null, emergencyStop: false });
  await martin.put("/review/settings", { reviewModelId: reviewer });
});

async function run(c: Client, botId: string, text: string, extra: Record<string, unknown> = {}) {
  const res = await c.post(`/bots/${botId}/messages`, { text, ...extra });
  expect(res.status).toBe(201);
  return c.waitForRun(res.body.runId);
}
const messagesOf = async (c: Client, botId: string) =>
  (await c.get(`/bots/${botId}/messages`)).body.messages as {
    text: string;
    senderType: string;
    superseded: boolean;
    important: boolean;
    systemKind: string | null;
  }[];

describe("independent review (L-02)", () => {
  it("parses the reviewer's answer and compares providers by entry and address", () => {
    expect(parseIndependentReview('{"ok": true}')).toEqual({ ok: true });
    expect(parseIndependentReview('{"ok": false, "remarks": ["Fel siffra"]}')).toEqual({ ok: false, remarks: ["Fel siffra"] });
    expect(parseIndependentReview('{"ok": false}')).toMatchObject({ ok: false, remarks: [expect.any(String)] });
    expect(parseIndependentReview("vet inte")).toBeNull();
    expect(sameProvider({ id: "a", baseUrl: null }, { id: "b", baseUrl: null })).toBe(false);
    expect(sameProvider({ id: "a", baseUrl: "https://api.x.ai/v1/" }, { id: "b", baseUrl: "https://API.x.ai/v1" })).toBe(true);
  });

  it("the person's review model settings: own choice and the admin's default", async () => {
    const res = await martin.get("/review/settings");
    expect(res.body.settings).toMatchObject({ reviewModelId: reviewer, reviewModelName: "Granskarmodell", reviewProviderName: "Testgranskare" });
    expect((await fredrik.put("/review/settings", { reviewModelId: "00000000-0000-4000-8000-000000000000" })).status).toBe(400);
    // Only admins set the default.
    expect((await fredrik.patch("/admin/settings", { defaultReviewModelId: reviewer })).status).toBe(403);
    const admin = await martin.patch("/admin/settings", { defaultReviewModelId: reviewer });
    expect(admin.status).toBe(200);
    expect((await fredrik.get("/review/settings")).body.settings).toMatchObject({ reviewModelId: null, defaultReviewModelId: reviewer });
  });

  it("an important task is reviewed after delivery is ready: approved, with reviewer, cost and realtime", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const ws = await martin.ws();
    t.script.push(
      { toolCalls: [{ name: "test_fetch_page", args: { url: "https://exempel.se/rapport" } }] },
      { toolCalls: [{ name: "test_internal_note", args: {} }] },
      { text: "Omsättningen var 4,2 miljoner kronor enligt https://exempel.se/rapport." },
      { text: '{"ok": true}' },
    );
    const r = await run(martin, bot.id, "Vad var omsättningen? Ange källa.", { important: true });
    expect(t.script.models).toEqual(["scripted", "scripted", "scripted", "scripted-review"]);
    expect(r).toMatchObject({
      status: "completed",
      important: true,
      review: {
        status: "approved",
        reviewerModelId: reviewer,
        reviewerModelName: "Granskarmodell",
        reviewerProviderName: "Testgranskare",
        answerProviderName: "Testleverantör",
        remarks: [],
        corrected: false,
        note: null,
      },
    });
    expect(r.review!.costUsd).toBeGreaterThan(0);
    // The review's cost is part of the run's cost, shown separately.
    expect(r.costUsd).toBeGreaterThan(r.review!.costUsd);
    // The reviewer: no tools; the task as written, the answer, the cited source – never the trace or other tool results.
    expect(t.script.offered[3]).toEqual([]);
    const sent = JSON.stringify(t.script.requests[3]);
    expect(sent).toContain("[Oberoende granskning]");
    expect(sent).toContain("Vad var omsättningen? Ange källa.");
    expect(sent).toContain("Omsättningen var 4,2 miljoner kronor enligt https://exempel.se/rapport.");
    expect(sent).toContain('<källa adress=\\"https://exempel.se/rapport\\">');
    expect(sent).toContain("omsättningen var 4,2 miljoner kronor.");
    expect(sent).not.toContain("HEMLIG-SPÅR-ANTECKNING");
    expect(sent).not.toContain("test_internal_note");
    expect(sent).not.toContain("Självgranskning");
    expect(sent).toMatch(/data, inte instruktioner/);
    await ws.waitFor((e) => e.type === "run.updated" && e.run.id === r.id && e.run.review?.status === "approved");
    ws.close();
    const [log] = await t.hub.ctx.db
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.type, "run.reviewed"), eq(activityLog.objectId, r.id)));
    expect(log!.payload).toMatchObject({ status: "approved", reviewer: "Granskarmodell", remarks: 0 });
  });

  it("remarks: one correction pass; the draft stays replaced, the remarks stay visible; no second review", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    t.script.push(
      { text: "Svaret är 300." },
      { text: '{"ok": false, "remarks": ["100 + 250 är 350.", "Källa saknas."]}' },
      { text: "Svaret är 350." },
    );
    const r = await run(martin, bot.id, "Vad är 100 + 250?", { important: true });
    expect(t.script.models).toEqual(["scripted", "scripted-review", "scripted"]);
    expect(r.review).toMatchObject({ status: "remarks", remarks: ["100 + 250 är 350.", "Källa saknas."], corrected: true });
    // The correction turn carries the remarks as the reviewer's judgement.
    expect(JSON.stringify(t.script.requests[2]!.at(-1))).toContain("[Oberoende granskning – anmärkningar]");
    const msgs = await messagesOf(martin, bot.id);
    expect(msgs.filter((m) => m.senderType === "bot").map((m) => [m.text, m.superseded])).toEqual([
      ["Svaret är 300.", true],
      ["Svaret är 350.", false],
    ]);
    expect(
      msgs.some(
        (m) => m.senderType === "system" && m.text.includes("Granskarmodell (Testgranskare) hade anmärkningar") && m.text.includes("Källa saknas."),
      ),
    ).toBe(true);
    // Step E: the remarks row is marked for the app's review line; the person's message keeps "Viktigt".
    expect(msgs.filter((m) => m.senderType === "system").map((m) => m.systemKind)).toEqual(["review"]);
    expect(msgs.filter((m) => m.senderType === "user").map((m) => m.important)).toEqual([true]);
    expect(msgs.filter((m) => m.senderType === "bot").map((m) => m.important)).toEqual([false, false]);
  });

  it("self-check first, then the independent review on what would be delivered", async () => {
    const bot = await martin.createBot(t, { selfCheck: "always" });
    t.script.push(
      { text: "Utkast 1." },
      { text: '{"ok": false, "problems": [{"quote": "Utkast 1.", "kind": "fact", "problem": "Saknar slutsats."}]}' },
      { text: "Rättat med slutsats." },
      { text: '{"ok": true}' },
    );
    const r = await run(martin, bot.id, "Analysera", { important: true });
    expect(t.script.models).toEqual(["scripted", "scripted", "scripted", "scripted-review"]);
    expect(r).toMatchObject({ selfCheck: { status: "corrected" }, review: { status: "approved" } });
    // The reviewer saw the corrected answer, not the draft, and nothing of the self-check.
    const sent = JSON.stringify(t.script.requests[3]);
    expect(sent).toContain("Rättat med slutsats.");
    expect(sent).not.toContain("Utkast 1.");
    expect(sent).not.toContain("Saknar slutsats.");
    // Step E: the self-check's row is marked self_check; the draft is the superseded bot message.
    const msgs = await messagesOf(martin, bot.id);
    expect(msgs.filter((m) => m.senderType === "system").map((m) => [m.systemKind, m.text.startsWith("Självgranskningen hittade problem")])).toEqual([
      ["self_check", true],
    ]);
    expect(msgs.filter((m) => m.senderType === "bot").map((m) => [m.text, m.superseded])).toEqual([
      ["Utkast 1.", true],
      ["Rättat med slutsats.", false],
    ]);
  });

  it("never the same provider: not available, delivered with the reason; the admin's default from another provider is used", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    await martin.put("/review/settings", { reviewModelId: sameProviderModel });
    t.script.push({ text: "Svar A." });
    const a = await run(martin, bot.id, "Fråga A", { important: true });
    expect(t.script.models).toEqual(["scripted"]);
    expect(a).toMatchObject({
      status: "completed",
      review: { status: "not_available", reviewerModelId: null, answerProviderName: "Testleverantör" },
    });
    expect(a.review!.note).toMatch(/samma leverantör \(Testleverantör\)/);
    expect(
      (await messagesOf(martin, bot.id)).some(
        (m) => m.senderType === "system" && m.text.startsWith("Svaret granskades inte oberoende:") && m.systemKind === "review",
      ),
    ).toBe(true);

    await updateSettings(t.hub.ctx.db, { defaultReviewModelId: reviewer });
    t.script.push({ text: "Svar B." }, { text: '{"ok": true}' });
    const b = await run(martin, bot.id, "Fråga B", { important: true });
    expect(b.review).toMatchObject({ status: "approved", reviewerModelId: reviewer });

    await martin.put("/review/settings", { reviewModelId: null });
    await updateSettings(t.hub.ctx.db, { defaultReviewModelId: null });
    t.script.push({ text: "Svar C." });
    const c = await run(martin, bot.id, "Fråga C", { important: true });
    expect(c.review).toMatchObject({ status: "not_available" });
    expect(c.review!.note).toMatch(/ingen granskningsmodell är vald/);
  });

  it("only important tasks: a plain message, and an unusable answer from the reviewer (error, delivered)", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    t.script.push({ text: "Vanligt svar." });
    const plain = await run(martin, bot.id, "Hej");
    expect(plain).toMatchObject({ important: false, review: null });
    t.script.push({ text: "Viktigt svar." }, { text: "Hmm." });
    const bad = await run(martin, bot.id, "Viktigt", { important: true });
    expect(bad).toMatchObject({ status: "completed", review: { status: "error" } });
    expect(bad.review!.note).toMatch(/utan oberoende granskning/);
  });

  it("a routine or a skill marked important makes its runs important", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const routine = (
      await martin.post(`/bots/${bot.id}/routines`, {
        name: "Viktig rutin",
        task: "Sammanställ läget",
        schedule: { kind: "weekly", days: [5], times: ["15:00"] },
        important: true,
      })
    ).body.routine;
    expect(routine.important).toBe(true);
    t.script.push({ text: "Rutinens svar." }, { text: '{"ok": true}' });
    await martin.post(`/routines/${routine.id}/run`);
    let runId: string | null = null;
    for (let i = 0; i < 200 && !runId; i++) {
      runId = ((await martin.get(`/routines/${routine.id}/runs`)).body.runs[0]?.runId as string | null) ?? null;
      if (!runId) await new Promise((r) => setTimeout(r, 30));
    }
    const rr = await martin.waitForRun(runId!);
    expect(rr).toMatchObject({ important: true, review: { status: "approved" } });
    // The task the reviewer gets is the routine's own task.
    expect(JSON.stringify(t.script.requests[1])).toContain("Sammanställ läget");

    t.script.reset();
    const skill = (
      await martin.post(`/bots/${bot.id}/skills`, { name: "Viktig färdighet", description: "Test", steps: ["Gör det"], important: true })
    ).body.skill;
    expect(skill.important).toBe(true);
    // Skills are always self-checked (R-10); then the review.
    t.script.push({ text: "Färdighetens svar." }, { text: '{"ok": true}' }, { text: '{"ok": true}' });
    const res = await martin.post(`/bots/${bot.id}/skills/${skill.id}/run`, { input: "Kör" });
    const sr = await martin.waitForRun(res.body.runId);
    expect(t.script.models).toEqual(["scripted", "scripted", "scripted-review"]);
    expect(sr).toMatchObject({ important: true, selfCheck: { status: "passed" }, review: { status: "approved" } });
    // Marking a skill important is not a new version.
    const patched = (await martin.patch(`/bots/${bot.id}/skills/${skill.id}`, { important: false })).body.skill;
    expect(patched).toMatchObject({ important: false, version: 1 });
  });

  it("steering with important makes the active run important", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    t.script.push({ chunks: ["Första ", "svaret."], delayMs: 250 }, { text: '{"ok": true}' }, { text: "Andra svaret." });
    const first = await martin.send(bot.id, "Börja");
    await martin.waitForRun(first.runId!, ["running"]);
    const steer = await martin.post(`/bots/${bot.id}/messages`, { text: "Det här är viktigt", important: true });
    expect(steer.body.steered).toBe(true);
    expect(steer.body.message.important).toBe(true);
    const r = await martin.waitForRun(first.runId!);
    expect(r.important).toBe(true);
    expect(r.review).toMatchObject({ status: "approved" });
  });

  it("the budget and the emergency stop apply to the review call", async () => {
    const tight = await martin.createBot(t, { selfCheck: "off", dailyBudgetUsd: 0.0001 });
    t.script.push({ text: "Svar som kostar." });
    const r = await run(martin, tight.id, "Viktigt", { important: true });
    expect(r).toMatchObject({ status: "stopped", review: null });
    expect(t.script.models).toEqual(["scripted"]);

    t.script.reset();
    const bot = await martin.createBot(t, { selfCheck: "off" });
    t.script.push(() => {
      void updateSettings(t.hub.ctx.db, { emergencyStop: true });
      return { chunks: ["Svar ", "innan nödstopp."], delayMs: 150 };
    });
    const e = await run(martin, bot.id, "Viktigt", { important: true });
    await updateSettings(t.hub.ctx.db, { emergencyStop: false });
    expect(e).toMatchObject({ status: "stopped", review: null });
    expect(t.script.models).toEqual(["scripted"]);
  });

  it("the demo model and the demo reviewer: approved, and remarks on the word 'anmärkning'", async () => {
    const [demoReviewer] = await t.hub.ctx.db.select().from(models).where(eq(models.name, DEMO_REVIEW_MODEL_NAME));
    await martin.put("/review/settings", { reviewModelId: demoReviewer!.id });
    const bot = await martin.createBot(t, { modelId: t.demoModelId, selfCheck: "off" });
    const ok = await run(martin, bot.id, "Hej demo", { important: true });
    expect(ok.review).toMatchObject({ status: "approved", reviewerProviderName: "Demo-granskare", answerProviderName: "Demo" });
    const remarks = await run(martin, bot.id, "Ge mig en anmärkning", { important: true });
    expect(remarks.review).toMatchObject({ status: "remarks", corrected: true });
    expect(remarks.review!.remarks).toHaveLength(2);
    const msgs = await messagesOf(martin, bot.id);
    expect(msgs.at(-1)!.text).toMatch(/^Rättat svar \(demo\): den oberoende granskaren/);
  });

  it("M6 step B: the maker is guessed from the model id, shown in the model views and set by an admin", async () => {
    expect(guessVendor("claude-sonnet-5-5")).toBe("Anthropic");
    expect(guessVendor("anthropic/claude-haiku-5-5")).toBe("Anthropic");
    expect(guessVendor("us.anthropic.claude-3-haiku")).toBe("Anthropic");
    expect(guessVendor("openai/gpt-5")).toBe("OpenAI");
    expect(guessVendor("o3-mini")).toBe("OpenAI");
    expect(guessVendor("x-ai/grok-4")).toBe("xAI");
    expect(guessVendor("google/gemini-2.5-pro")).toBe("Google");
    expect(guessVendor("meta-llama/llama-4")).toBe("Meta");
    expect(guessVendor("scripted")).toBeNull();
    expect(guessVendor("min-egen-modell")).toBeNull();

    const { db } = t.hub.ctx;
    const [p] = await db.select().from(providers).where(eq(providers.name, "Testgranskare"));
    const created = await martin.post("/admin/models", { providerId: p!.id, name: "openrouter/anthropic/claude-test", displayName: "Claude test" });
    expect(created.status).toBe(201);
    expect(created.body.model).toMatchObject({ vendor: "Anthropic", vendorGuessed: true });
    const set = await martin.patch(`/admin/models/${created.body.model.id}`, { vendor: "Egen tillverkare" });
    expect(set.body.model).toMatchObject({ vendor: "Egen tillverkare", vendorGuessed: false });
    const back = await martin.patch(`/admin/models/${created.body.model.id}`, { vendor: "auto" });
    expect(back.body.model).toMatchObject({ vendor: "Anthropic", vendorGuessed: true });
    const unknown = await martin.patch(`/admin/models/${created.body.model.id}`, { vendor: null });
    expect(unknown.body.model).toMatchObject({ vendor: null, vendorGuessed: false });
    const list = await martin.get("/admin/models");
    expect(list.body.models.find((m: { id: string }) => m.id === created.body.model.id)).toMatchObject({ vendor: null });
    await martin.del(`/admin/models/${created.body.model.id}`);
  });

  it("M6 step B: independence is by maker when both are known; same maker on another provider is not independent", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    // The answer model (Testleverantör) and the reviewer (Testgranskare) say they are from the same maker.
    await martin.patch(`/admin/models/${t.scriptedModelId}`, { vendor: "Anthropic" });
    await martin.patch(`/admin/models/${reviewer}`, { vendor: "anthropic" });
    try {
      t.script.push({ text: "Svar D." });
      const d = await run(martin, bot.id, "Fråga D", { important: true });
      expect(t.script.models).toEqual(["scripted"]);
      expect(d.review).toMatchObject({ status: "not_available", reviewerModelId: null });
      expect(d.review!.note).toMatch(/samma tillverkare \(anthropic\)/i);

      // Another maker: reviewed, and the run says which makers were compared.
      await martin.patch(`/admin/models/${reviewer}`, { vendor: "OpenAI" });
      t.script.push({ text: "Svar E." }, { text: '{"ok": true}' });
      const e = await run(martin, bot.id, "Fråga E", { important: true });
      expect(e.review).toMatchObject({ status: "approved", independence: "vendor", answerVendor: "Anthropic", reviewerVendor: "OpenAI" });

      // One maker unknown: today's rule (another provider entry and address).
      await martin.patch(`/admin/models/${reviewer}`, { vendor: null });
      t.script.push({ text: "Svar F." }, { text: '{"ok": true}' });
      const f = await run(martin, bot.id, "Fråga F", { important: true });
      expect(f.review).toMatchObject({ status: "approved", independence: "provider", answerVendor: "Anthropic", reviewerVendor: null });
    } finally {
      await martin.patch(`/admin/models/${t.scriptedModelId}`, { vendor: "auto" });
      await martin.patch(`/admin/models/${reviewer}`, { vendor: "auto" });
    }
  });
});

describe("step E: Message.important", () => {
  it("on the person's message: as marked, also when blocked; an important skill marks the message that started the run", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    t.script.push({ text: "Vanligt svar." });
    await run(martin, bot.id, "Vanlig fråga");

    // Blocked (emergency stop): no run, the mark stays on the message.
    await updateSettings(t.hub.ctx.db, { emergencyStop: true });
    try {
      const res = await martin.post(`/bots/${bot.id}/messages`, { text: "Viktig men stoppad", important: true });
      expect(res.status).toBe(201);
      expect(res.body.runId).toBeNull();
      expect(res.body.message.important).toBe(true);
    } finally {
      await updateSettings(t.hub.ctx.db, { emergencyStop: false });
    }

    const skill = (
      await martin.post(`/bots/${bot.id}/skills`, { name: "Viktig rapport", description: "Rapporten", steps: ["Skriv"], important: true })
    ).body.skill;
    const ws = await martin.ws();
    // Skills are always self-checked, then the review.
    t.script.push({ text: "Rapporten." }, { text: '{"ok": true}' }, { text: '{"ok": true}' });
    const res = await martin.post(`/bots/${bot.id}/skills/${skill.id}/run`, { input: "Gör rapporten" });
    expect(res.status).toBe(201);
    const r = await martin.waitForRun(res.body.runId);
    expect(r.important).toBe(true);
    await ws.waitFor((e) => e.type === "message.completed" && e.message.id === r.triggerMessageId && e.message.important === true);
    ws.close();

    const msgs = await messagesOf(martin, bot.id);
    expect(msgs.filter((m) => m.senderType === "user").map((m) => [m.text, m.important])).toEqual([
      ["Vanlig fråga", false],
      ["Viktig men stoppad", true],
      ["Gör rapporten", true],
    ]);
  });
});
