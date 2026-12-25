import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { events as activityLog } from "../src/db/schema.js";
import { parseReview } from "../src/engine/selfcheck.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

let t: TestHub;
let martin: Client;
let light: string;
let heavy: string;

beforeAll(async () => {
  t = await startHub();
  martin = await t.login("Martin");
  light = await t.scriptedModel("scripted-light-c", "Lätt granskare");
  heavy = await t.scriptedModel("scripted-heavy-c", "Tung granskare");
});
afterAll(() => t.close());
beforeEach(() => t.script.reset());

async function run(botId: string, text: string, extra: Record<string, unknown> = {}) {
  const res = await martin.post(`/bots/${botId}/messages`, { text, ...extra });
  expect(res.status).toBe(201);
  return martin.waitForRun(res.body.runId);
}

const messagesOf = async (botId: string) =>
  (await martin.get(`/bots/${botId}/messages`)).body.messages as { text: string; senderType: string; superseded: boolean; runId: string | null }[];

describe("self-check before delivery (L-01, B-06)", () => {
  it("parses the review's answer", () => {
    const draft = "Summan är 300 kr.\nTack för frågan.";
    expect(parseReview('{"ok": true}', draft)).toEqual({ ok: true });
    // Step D: each problem quotes the draft exactly and has a kind.
    expect(
      parseReview('Svar: {"ok": false, "problems": [{"quote": "Summan är 300 kr.", "kind": "fact", "problem": "Summan är fel"}]}', draft),
    ).toEqual({ ok: false, problems: [{ quote: "Summan är 300 kr.", kind: "fact", text: "Summan är fel" }] });
    // A problem without a quote that occurs in the draft is dropped; none left = passed.
    expect(parseReview('{"ok": false, "problems": ["Summan är fel"]}', draft)).toEqual({ ok: true });
    expect(parseReview('{"ok": false, "problems": [{"quote": "Summan är 400 kr.", "kind": "fact", "problem": "x"}]}', draft)).toEqual({ ok: true });
    expect(parseReview('{"ok": false}', draft)).toEqual({ ok: true });
    expect(
      parseReview(
        '{"ok": false, "problems": [{"quote": "Tack  för frågan.", "kind": "form", "problem": "Onödig artighet"}, {"problem": "y"}]}',
        draft,
      ),
    ).toEqual({ ok: false, problems: [{ quote: "Tack  för frågan.", kind: "form", text: "Onödig artighet" }] });
    expect(parseReview("Jag vet inte", draft)).toBeNull();
  });

  it("a passing review delivers the draft and records the outcome and cost", async () => {
    const bot = await martin.createBot(t, { selfCheck: "always" });
    expect(bot.selfCheck).toBe("always");
    t.script.push({ text: "Intäkterna var 120 000 kr." }, { text: '{"ok": true}' });
    const r = await run(bot.id, "Hur mycket drog vi in?");
    expect(r).toMatchObject({ status: "completed", selfCheck: { status: "passed", note: null, escalatedTier: null } });
    expect(r.answerTier).toBe(r.tier);
    expect(r.selfCheck!.costUsd).toBeGreaterThanOrEqual(0);
    // The review is a separate request without tools, with the draft as data.
    expect(t.script.offered[1]).toEqual([]);
    const review = JSON.stringify(t.script.requests[1]);
    expect(review).toContain("[Självgranskning av ett utkast]");
    expect(review).toContain("<utkast>");
    expect(review).toContain("Intäkterna var 120 000 kr.");
    const msgs = await messagesOf(bot.id);
    expect(msgs.filter((m) => m.senderType === "bot").map((m) => [m.text, m.superseded])).toEqual([["Intäkterna var 120 000 kr.", false]]);
    const [log] = await t.hub.ctx.db
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.type, "run.checked"), eq(activityLog.objectId, r.id)));
    expect(log!.payload).toMatchObject({ status: "passed", problems: 0 });
  });

  it("problems start one correction round a tier up; the corrected answer is delivered", async () => {
    const bot = await martin.createBot(t, { selfCheck: "always", lightModelId: light, heavyModelId: heavy, lockedTier: "light" });
    t.script.push(
      { text: "Summan är 300 kr." },
      { text: '{"ok": false, "problems": [{"quote": "Summan är 300 kr.", "kind": "fact", "problem": "100 + 250 är 350, inte 300."}]}' },
      { text: "Summan är 350 kr." },
    );
    const r = await run(bot.id, "Vad är 100 + 250 kr?");
    expect(t.script.models).toEqual(["scripted-light-c", "scripted-light-c", "scripted"]);
    expect(r).toMatchObject({
      status: "completed",
      tier: "light",
      modelName: "Skriptad testmodell",
      selfCheck: { status: "corrected", note: "100 + 250 är 350, inte 300.", escalatedTier: "standard", escalatedModelName: "Skriptad testmodell" },
      // The delivered answer came from the correction round (M5 step C).
      answerTier: "standard",
    });
    // The correction turn names the problems.
    expect(JSON.stringify(t.script.requests[2]!.at(-1))).toContain("100 + 250 är 350, inte 300.");
    const msgs = await messagesOf(bot.id);
    const bots = msgs.filter((m) => m.senderType === "bot");
    expect(bots.map((m) => [m.text, m.superseded])).toEqual([
      ["Summan är 300 kr.", true],
      ["Summan är 350 kr.", false],
    ]);
    expect(msgs.some((m) => m.senderType === "system" && /Självgranskningen hittade problem.*Standard/.test(m.text))).toBe(true);
    const [log] = await t.hub.ctx.db
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.type, "run.checked"), eq(activityLog.objectId, r.id)));
    expect(log!.payload).toMatchObject({ status: "corrected", problems: 1, escalatedTier: "standard" });
  });

  it("Tung corrects on Tung, and the check runs at most once", async () => {
    const bot = await martin.createBot(t, { selfCheck: "always", heavyModelId: heavy, lockedTier: "heavy" });
    t.script.push(
      { text: "Utkast." },
      { text: '{"ok": false, "problems": [{"quote": "Utkast.", "kind": "fact", "problem": "Saknar slutsats."}]}' },
      { text: "Rättat svar med slutsats." },
    );
    const r = await run(bot.id, "Analysera läget");
    expect(t.script.models).toEqual(["scripted-heavy-c", "scripted-heavy-c", "scripted-heavy-c"]);
    expect(r.selfCheck).toMatchObject({ status: "corrected", escalatedTier: "heavy", escalatedModelName: "Tung granskare" });
    // No second review of the corrected answer.
    expect(t.script.requests).toHaveLength(3);
  });

  it("an unusable review delivers the draft unchecked (status error)", async () => {
    const bot = await martin.createBot(t, { selfCheck: "always" });
    t.script.push({ text: "Svaret." }, { text: "Hmm, svårt att säga." });
    const r = await run(bot.id, "Fråga");
    expect(r.selfCheck).toMatchObject({ status: "error", note: expect.stringMatching(/ogranskat/) });
    expect((await messagesOf(bot.id)).filter((m) => m.senderType === "bot").map((m) => m.text)).toEqual(["Svaret."]);
  });

  it("mode off and scheduled do not check a person's message; scheduled checks a routine's run", async () => {
    const off = await martin.createBot(t, { selfCheck: "off" });
    t.script.push({ text: "Svar." });
    expect((await run(off.id, "Hej")).selfCheck).toBeNull();
    const scheduled = await martin.createBot(t);
    expect(scheduled.selfCheck).toBe("scheduled");
    t.script.push({ text: "Svar." });
    expect((await run(scheduled.id, "Hej")).selfCheck).toBeNull();
    expect(t.script.requests).toHaveLength(2);

    const routine = (
      await martin.post(`/bots/${scheduled.id}/routines`, { name: "Koll", task: "Kolla läget", schedule: { kind: "interval", minutes: 60 } })
    ).body.routine;
    // Other scheduler tests advance the shared database clock by hours.
    // A surviving routine would consume their scripted model responses.
    onTestFinished(async () => {
      await martin.del(`/routines/${routine.id}`);
    });
    t.script.push({ text: "Läget är lugnt." }, { text: '{"ok": true}' });
    const started = await martin.post(`/routines/${routine.id}/run`);
    expect(started.status).toBe(202);
    const deadline = Date.now() + 8000;
    let runId: string | null = null;
    while (!runId && Date.now() < deadline) {
      runId = (await martin.get(`/routines/${routine.id}/runs`)).body.runs[0]?.runId ?? null;
      if (!runId) await new Promise((r) => setTimeout(r, 40));
    }
    const done = await martin.waitForRun(runId!);
    expect(done).toMatchObject({ trigger: "routine", selfCheck: { status: "passed" } });

    // The setting can be changed.
    const patched = await martin.patch(`/bots/${off.id}`, { selfCheck: "always" });
    expect(patched.body.bot.selfCheck).toBe("always");
  });

  it("the demo model fails the check on request (demo command)", async () => {
    const bot = await martin.createBot(t, { modelId: t.demoModelId, selfCheck: "always" });
    const r = await run(bot.id, "Skriv en kort hälsning och underkänn utkastet");
    expect(r.selfCheck).toMatchObject({ status: "corrected", note: expect.stringMatching(/underkänna/) });
    const bots = (await messagesOf(bot.id)).filter((m) => m.senderType === "bot");
    expect(bots.at(-1)!.text).toMatch(/^Rättat svar \(demo\)/);
    expect(bots.at(-2)!.superseded).toBe(true);
  });
});
