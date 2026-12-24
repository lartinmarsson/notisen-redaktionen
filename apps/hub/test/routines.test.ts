import type { RoutineRun, RoutineSchedule } from "@redaktionen/shared";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { parseRoutineText } from "../src/automation/parse.js";
import { requestedRoutine, routineInstruction } from "../src/gateway/routine-directive.js";
import { describeSchedule, nextRuns } from "../src/automation/schedule.js";
import { routineRuns, routines } from "../src/db/schema.js";
import { ProviderError } from "../src/providers/types.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/** The scheduler's clock: tests move it. */
const clock = {
  t: new Date("2026-03-23T08:00:00Z"), // Monday 09.00 in Stockholm (winter time)
  now() {
    return new Date(this.t);
  },
  set(iso: string) {
    this.t = new Date(iso);
  },
};

let t: TestHub;
let martin: Client;
let fredrik: Client;

beforeAll(async () => {
  t = await startHub({ clock });
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
});
afterAll(() => t.close());
beforeEach(() => {
  t.script.reset();
  clock.set("2026-03-23T08:00:00Z");
});
afterEach(async () => {
  // Nothing left for the next test's ticks.
  await t.hub.ctx.db.delete(routines);
  await t.hub.ctx.engine.idle();
});

const ok = (text: string) => {
  const r = parseRoutineText(text);
  if (!r.ok) throw new Error(`${text}: ${r.reason}`);
  return r;
};

async function runsOf(routineId: string): Promise<RoutineRun[]> {
  return (await martin.get(`/routines/${routineId}/runs`)).body.runs;
}

async function waitForRuns(routineId: string, pred: (runs: RoutineRun[]) => boolean, timeoutMs = 8000): Promise<RoutineRun[]> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const runs = await runsOf(routineId);
    if (pred(runs)) return runs;
    if (Date.now() > deadline) throw new Error(`routine runs never matched: ${JSON.stringify(runs)}`);
    await new Promise((r) => setTimeout(r, 40));
  }
}

const ended = (r: RoutineRun) => ["completed", "failed", "stopped", "skipped"].includes(r.status);

async function create(botId: string, body: Record<string, unknown>) {
  const res = await martin.post(`/bots/${botId}/routines`, body);
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  return res.body.routine;
}

const weekly = (days: number[], times: string[]): RoutineSchedule => ({ kind: "weekly", days, times });

describe("the Swedish parser (R-01)", () => {
  it("reads many phrasings", () => {
    const cases: [string, RoutineSchedule, string][] = [
      ["varje fredag 15.00: sammanställ veckans annonsintäkter", weekly([5], ["15:00"]), "sammanställ veckans annonsintäkter"],
      ["Varje dag kl 7: läs nyheterna", weekly([1, 2, 3, 4, 5, 6, 7], ["07:00"]), "läs nyheterna"],
      ["dagligen klockan 18:30: summera dagen", weekly([1, 2, 3, 4, 5, 6, 7], ["18:30"]), "summera dagen"],
      ["vardagar kl 8 och 16: kolla inkorgen", weekly([1, 2, 3, 4, 5], ["08:00", "16:00"]), "kolla inkorgen"],
      ["måndagar och torsdagar kl. 9.30: planera", weekly([1, 4], ["09:30"]), "planera"],
      ["mån–fre 08:15: morgonbrief", weekly([1, 2, 3, 4, 5], ["08:15"]), "morgonbrief"],
      ["tisdag till torsdag kl 11: lunchtips", weekly([2, 3, 4], ["11:00"]), "lunchtips"],
      ["helger kl 10: sammanfatta helgen", weekly([6, 7], ["10:00"]), "sammanfatta helgen"],
      ["på lördagar klockan 3 på eftermiddagen: städa", weekly([6], ["15:00"]), "städa"],
      ["halv nio på vardagar: morgonmöte", weekly([1, 2, 3, 4, 5], ["08:30"]), "morgonmöte"],
      ["kl 6.45: väckning", weekly([1, 2, 3, 4, 5, 6, 7], ["06:45"]), "väckning"],
      ["var 30:e minut: kolla driftstatus", { kind: "interval", minutes: 30 }, "kolla driftstatus"],
      ["var 15 minuter: titta på kön", { kind: "interval", minutes: 15 }, "titta på kön"],
      ["varje kvart: x", { kind: "interval", minutes: 15 }, "x"],
      ["varje timme: y", { kind: "interval", minutes: 60 }, "y"],
      ["varje timma: läs kön", { kind: "interval", minutes: 60 }, "läs kön"],
      ["Läs kön varannan timma", { kind: "interval", minutes: 120 }, "Läs kön"],
      ["var tredje timma: kolla kön", { kind: "interval", minutes: 180 }, "kolla kön"],
      ["varannan timme: z", { kind: "interval", minutes: 120 }, "z"],
      ["var tredje timme: w", { kind: "interval", minutes: 180 }, "w"],
      ["den 1:a varje månad kl 9: skicka påminnelse", { kind: "monthly", day: 1, times: ["09:00"] }, "skicka påminnelse"],
      ["den 15 i varje månad kl 12.00: lön", { kind: "monthly", day: 15, times: ["12:00"] }, "lön"],
      ["varje månad den 25:e kl 10: fakturera", { kind: "monthly", day: 25, times: ["10:00"] }, "fakturera"],
      ["sista dagen i månaden kl 16: bokslut", { kind: "monthly", day: 31, times: ["16:00"] }, "bokslut"],
      ["Sammanställ veckans annonsintäkter varje fredag kl 15", weekly([5], ["15:00"]), "Sammanställ veckans annonsintäkter"],
    ];
    for (const [text, schedule, task] of cases) {
      const r = ok(text);
      expect(r.schedule, text).toEqual(schedule);
      expect(r.task, text).toBe(task);
    }
    expect(ok("varje fredag 15.00: sammanställ veckans annonsintäkter").name).toBe("Sammanställ veckans annonsintäkter");
    expect(describeSchedule(ok("varje fredag 15.00: x").schedule)).toBe("Varje fredag kl. 15:00");
    expect(describeSchedule(ok("vardagar kl 8 och 16: x").schedule)).toBe("Vardagar kl. 08:00 och kl. 16:00");
    expect(describeSchedule(ok("var 30:e minut: x").schedule)).toBe("Var 30:e minut");
    expect(describeSchedule(ok("den 1:a varje månad kl 9: x").schedule)).toBe("Den 1:a varje månad kl. 09:00");
  });

  it("understands whole-minute intervals in Swedish, including the task before the schedule", () => {
    const words = ["varje", "varannan", "var tredje", "var fjärde", "var femte", "var sjätte", "var sjunde",
      "var åttonde", "var nionde", "var tionde", "var elfte", "var tolfte", "var trettonde", "var fjortonde"];
    for (const [i, word] of words.entries()) {
      const minutes = i + 1;
      const schedule = { kind: "interval", minutes };
      expect(ok(`${word} minut: läs kön`)).toMatchObject({ schedule, task: "läs kön" });
      expect(ok(`Läs kön var ${minutes} minut${minutes === 1 ? "" : "er"}`)).toMatchObject({ schedule, task: "Läs kön" });
    }
    expect(describeSchedule(ok("en gång i minuten: kolla kön").schedule)).toBe("Varje minut");
    expect(describeSchedule(ok("varannan minut: kolla kön").schedule)).toBe("Varannan minut");
    expect(describeSchedule(ok("var 10:e minut: kolla kön").schedule)).toBe("Var 10:e minut");
  });

  it("refuses zero, negative and fractional minute intervals without model fallback", () => {
    for (const text of ["var 0:e minut: för ofta", "var 0 minuter: x", "var -1 minut: x", "var 0,5 minut: x", "var 0.30 minut: x"]) {
      expect(parseRoutineText(text)).toMatchObject({ ok: false, final: true, reason: expect.stringMatching(/en minut/) });
    }
  });

  it("explains unparseable text", () => {
    expect(parseRoutineText("när det passar: gör något")).toMatchObject({ ok: false, final: false });
    expect(parseRoutineText("varje fredag: sammanställ")).toMatchObject({ ok: false, reason: expect.stringMatching(/tid/) });
    expect(parseRoutineText("varje fredag 15.00:")).toMatchObject({ ok: false, final: true });
    expect(parseRoutineText("kl 25: x")).toMatchObject({ ok: false });
  });

  it("keeps Swedish time across the change to and from summer time", () => {
    const friday = weekly([5], ["15:00"]);
    // Summer time starts on Sunday 29 March 2026: 15.00 is 14.00 UTC before and 13.00 UTC after.
    const from = new Date("2026-03-26T12:00:00Z");
    expect(nextRuns(friday, from, from).map((d) => d.toISOString())).toEqual([
      "2026-03-27T14:00:00.000Z",
      "2026-04-03T13:00:00.000Z",
      "2026-04-10T13:00:00.000Z",
    ]);
    // Winter time from Sunday 25 October 2026.
    const daily = weekly([1, 2, 3, 4, 5, 6, 7], ["08:00"]);
    const oct = new Date("2026-10-24T12:00:00Z");
    expect(nextRuns(daily, oct, oct).map((d) => d.toISOString())).toEqual([
      "2026-10-25T07:00:00.000Z",
      "2026-10-26T07:00:00.000Z",
      "2026-10-27T07:00:00.000Z",
    ]);
    expect(nextRuns(daily, new Date("2026-10-23T12:00:00Z"), oct)[0]!.toISOString()).toBe("2026-10-24T06:00:00.000Z");
    // 02.30 does not exist on the spring night: it runs an hour later (03.30 summer time).
    const night = weekly([7], ["02:30"]);
    expect(nextRuns(night, from, from, 1)[0]!.toISOString()).toBe("2026-03-29T01:30:00.000Z");
    // A month without the 31st runs on its last day.
    const last: RoutineSchedule = { kind: "monthly", day: 31, times: ["16:00"] };
    expect(nextRuns(last, new Date("2026-04-01T00:00:00Z"), from, 2).map((d) => d.toISOString())).toEqual([
      "2026-04-30T14:00:00.000Z",
      "2026-05-31T14:00:00.000Z",
    ]);
  });
});

describe("routines (R-01–R-05)", () => {
  it("only exposes the mandate summary to its owner and revokes it on scope changes or owner request", async () => {
    const source = await martin.createBot(t);
    const target = await martin.createBot(t);
    const description = { sourceBotId: source.id, targetBotId: target.id, category: "sverige" as const, allowFollowups: true };
    const task = "Kontrollera rikstips";
    const schedule = { kind: "interval", minutes: 30 };
    const row = await create(source.id, { name: "Rikstips", task, schedule, delivery: "decision", newsMandate: description });
    expect(row.newsMandate).toBeUndefined();
    const url = "/routines/" + row.id;
    const grant = { ...description, ownerId: martin.user.id, routineId: row.id, taskHash: "a".repeat(64),
      leifConnectorId: crypto.randomUUID(), riksConnectorId: crypto.randomUUID(),
      since: Date.now(), version: 1 as const, grants: { "riks.publish": "private-hash" } };
    const bind = () => t.hub.ctx.db.update(routines).set({ newsMandate: grant }).where(eq(routines.id, row.id));
    await bind();
    expect((await martin.get(url)).body.routine.newsMandate).toEqual(description);
    expect((await fredrik.get(url)).status).toBe(404);
    expect((await fredrik.patch(url, { revokeNewsMandate: true })).status).toBe(404);
    expect((await martin.patch(url, { name: "Nytt namn", schedule, task, delivery: "decision", skillId: null })).body.routine.newsMandate)
      .toEqual(description);
    expect((await martin.patch(url, { revokeNewsMandate: true })).body.routine.newsMandate).toBeUndefined();
    expect((await martin.patch(url, { newsMandate: grant })).body.routine.newsMandate).toBeUndefined();
    const skill = await martin.post("/bots/" + source.id + "/skills", {
      name: "Källkontroll", description: "Granska källorna", steps: ["Läs källan"], requirements: [], askTools: [],
    });
    expect(skill.status).toBe(201);
    for (const change of [{ schedule: { ...schedule, minutes: 10 } }, { skillId: skill.body.skill.id },
      { task: "Kontrollera lokala tips" }, { delivery: "updates" }]) {
      await bind();
      const saved = await martin.patch(url, change);
      expect(saved.status).toBe(200);
      expect(saved.body.routine.newsMandate).toBeUndefined();
    }
  });

  it("turns plain text into a proposal with the next three runs; the model only when the parser fails", async () => {
    const bot = await martin.createBot(t);
    const res = await martin.post(`/bots/${bot.id}/routines/parse`, { text: "varje fredag 15.00: sammanställ veckans annonsintäkter" });
    expect(res.status).toBe(200);
    expect(res.body.proposal).toEqual({
      name: "Sammanställ veckans annonsintäkter",
      task: "sammanställ veckans annonsintäkter",
      schedule: weekly([5], ["15:00"]),
      description: "Varje fredag kl. 15:00",
      nextRuns: ["2026-03-27T14:00:00.000Z", "2026-04-03T13:00:00.000Z", "2026-04-10T13:00:00.000Z"],
      source: "parser",
    });
    expect(t.script.requests).toHaveLength(0);

    t.script.push({ text: '{"schedule": {"kind": "weekly", "days": [3], "times": ["07:00"]}, "task": "läs pressen"}' });
    const viaModel = await martin.post(`/bots/${bot.id}/routines/parse`, { text: "mitt i veckan i ottan: läs pressen" });
    expect(viaModel.body.proposal).toMatchObject({ source: "model", schedule: weekly([3], ["07:00"]), task: "läs pressen" });
    expect(JSON.stringify(t.script.requests[0])).toContain("<rutin>");

    t.script.push({ text: "Jag förstår inte." });
    const bad = await martin.post(`/bots/${bot.id}/routines/parse`, { text: "när andan faller på: gör något" });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe("routine_unparseable");
    expect(bad.body.error.message).toMatch(/varje fredag 15:00/);

    const minute = await martin.post(`/bots/${bot.id}/routines/parse`, { text: "varje minut: läs kön" });
    expect(minute.body.proposal).toMatchObject({
      source: "parser", description: "Varje minut", schedule: { kind: "interval", minutes: 1 },
      nextRuns: ["2026-03-23T08:01:00.000Z", "2026-03-23T08:02:00.000Z", "2026-03-23T08:03:00.000Z"],
    });
    const tooOften = await martin.post(`/bots/${bot.id}/routines/parse`, { text: "var 0:e minut: x" });
    expect(tooOften.status).toBe(422);
    expect(tooOften.body.error.message).toMatch(/en minut/);
    expect(t.script.requests).toHaveLength(2); // no model call for a final answer
    for (const minutes of [-1, 0, 0.5, 1.5, 10081]) {
      expect((await martin.post(`/bots/${bot.id}/routines`, { name: "x", task: "x", schedule: { kind: "interval", minutes } })).status).toBe(400);
    }
  });

  it("previews a schedule: description and the next five times, the same validation as create, nothing saved", async () => {
    const bot = await martin.createBot(t);
    const res = await martin.post(`/bots/${bot.id}/routines/preview`, { schedule: weekly([5, 1, 5], ["15:00", "09:30"]) });
    expect(res.status).toBe(200);
    expect(res.body.schedule).toEqual(weekly([1, 5], ["09:30", "15:00"]));
    expect(res.body.description).toBe("Måndagar och fredagar kl. 09:30 och kl. 15:00");
    expect(res.body.nextRuns).toHaveLength(5);
    expect(res.body.nextRuns).toEqual(nextRuns(res.body.schedule, clock.now(), clock.now(), 5).map((d) => d.toISOString()));
    const interval = await martin.post(`/bots/${bot.id}/routines/preview`, { schedule: { kind: "interval", minutes: 45 } });
    expect(interval.body.description).toBe("Var 45:e minut");
    expect(new Date(interval.body.nextRuns[0]).getTime() - clock.now().getTime()).toBe(45 * 60_000);
    // Invalid exactly as on create.
    const bad = { kind: "interval", minutes: 0 };
    const preview = await martin.post(`/bots/${bot.id}/routines/preview`, { schedule: bad });
    const create = await martin.post(`/bots/${bot.id}/routines`, { name: "x", task: "x", schedule: bad });
    expect(preview.status).toBe(400);
    expect(preview.body.error).toEqual(create.body.error);
    expect((await martin.post(`/bots/${bot.id}/routines/preview`, { schedule: { kind: "weekly", days: [], times: ["25:00"] } })).status).toBe(400);
    // Nothing saved; owner only.
    expect((await martin.get(`/bots/${bot.id}/routines`)).body.routines).toHaveLength(0);
    expect((await fredrik.post(`/bots/${bot.id}/routines/preview`, { schedule: weekly([1], ["09:00"]) })).status).toBe(403);
  });

  it("runs once when due, in the bot's thread with its own row, and keeps history", async () => {
    const bot = await martin.createBot(t);
    const routine = await create(bot.id, { name: "Annonsintäkter", task: "Sammanställ veckans annonsintäkter", schedule: weekly([1], ["10:00"]) });
    expect(routine).toMatchObject({
      status: "active",
      nextRunAt: "2026-03-23T09:00:00.000Z",
      description: "Varje måndag kl. 10:00",
      delivery: "thread",
    });
    expect(routine.nextRuns).toEqual(["2026-03-23T09:00:00.000Z", "2026-03-30T08:00:00.000Z", "2026-04-06T08:00:00.000Z"]);

    await t.hub.ctx.routines.tick(); // not yet due
    expect(await runsOf(routine.id)).toEqual([]);

    clock.set("2026-03-23T09:00:10Z");
    t.script.push({ text: "Intäkterna var 120 000 kr." });
    await Promise.all([t.hub.ctx.routines.tick(), t.hub.ctx.routines.tick()]);
    await t.hub.ctx.routines.tick();
    const [run] = await waitForRuns(routine.id, (r) => r.length === 1 && ended(r[0]!));
    expect(run).toMatchObject({
      trigger: "schedule",
      status: "completed",
      result: "Intäkterna var 120 000 kr.",
      deliveredTo: "thread",
      scheduledFor: "2026-03-23T09:00:00.000Z",
    });
    expect(run!.costUsd).toBeGreaterThan(0);

    const detail = (await martin.get(`/runs/${run!.runId}`)).body.run;
    expect(detail).toMatchObject({ trigger: "routine", routineId: routine.id, routineRunId: run!.id, tier: "standard", tierReason: "default" });
    const { messages } = (await martin.get(`/bots/${bot.id}/messages`)).body;
    expect(messages.map((m: { kind: string; senderType: string; text: string }) => `${m.kind}/${m.senderType}: ${m.text}`)).toEqual([
      "routine/system: Rutin: Annonsintäkter",
      "chat/bot: Intäkterna var 120 000 kr.",
    ]);
    expect(messages[0].routineId).toBe(routine.id);
    // The owner's task as a trusted turn; no memory tools.
    expect(JSON.stringify(t.script.requests[0]!.at(-1))).toContain("Sammanställ veckans annonsintäkter");
    expect(t.script.offered[0]).not.toContain("remember");
    expect(t.script.offered[0]).toContain("send_email");
    const after = (await martin.get(`/routines/${routine.id}`)).body.routine;
    expect(after.nextRunAt).toBe("2026-03-30T08:00:00.000Z");
  });

  it("a routine's tier locks its runs; Kör nu runs at once", async () => {
    const heavy = await t.scriptedModel("scripted-heavy-r", "Tung");
    const bot = await martin.createBot(t, { heavyModelId: heavy });
    const routine = await create(bot.id, { name: "Analys", task: "Analysera", schedule: weekly([5], ["15:00"]), tier: "heavy" });
    const res = await martin.post(`/routines/${routine.id}/run`);
    expect(res.status).toBe(202);
    expect(res.body.run).toMatchObject({ trigger: "manual" });
    const [run] = await waitForRuns(routine.id, (r) => ended(r[0]!));
    expect((await martin.get(`/runs/${run!.runId}`)).body.run).toMatchObject({ tier: "heavy", tierReason: "routine_lock", modelId: heavy });
  });

  it("skips a run while the previous one is still running", async () => {
    const bot = await martin.createBot(t);
    const routine = await create(bot.id, { name: "Kö", task: "Titta på kön", schedule: { kind: "interval", minutes: 15 } });
    t.script.push({ chunks: ["Jobbar …"], hang: true });
    clock.set("2026-03-23T08:15:05Z");
    await t.hub.ctx.routines.tick();
    const [first] = await waitForRuns(routine.id, (r) => r[0]?.status === "running");
    clock.set("2026-03-23T08:30:05Z");
    await t.hub.ctx.routines.tick();
    const runs = await runsOf(routine.id);
    expect(runs.map((r) => `${r.trigger}:${r.status}:${r.skipReason}`)).toEqual(["schedule:skipped:previous_active", "schedule:running:null"]);
    // Kör nu is skipped the same way.
    expect((await martin.post(`/routines/${routine.id}/run`)).body.run).toMatchObject({ status: "skipped", skipReason: "previous_active" });
    await martin.post(`/runs/${first!.runId}/stop`);
    await waitForRuns(routine.id, (r) => r.at(-1)!.status === "stopped");
  });

  it("one-minute routines keep their anchor and never queue a backlog after downtime", async () => {
    const bot = await martin.createBot(t);
    const routine = await create(bot.id, { name: "Minut", task: "Läs kön", schedule: { kind: "interval", minutes: 1 } });
    expect(routine.nextRunAt).toBe("2026-03-23T08:01:00.000Z");
    clock.set("2026-03-23T08:00:59Z");
    await t.hub.ctx.routines.tick();
    expect(await runsOf(routine.id)).toHaveLength(0);
    clock.set("2026-03-23T08:28:37Z");
    await Promise.all([t.hub.ctx.routines.tick(), t.hub.ctx.routines.tick()]);
    await t.hub.ctx.routines.tick();
    const runs = await waitForRuns(routine.id, (r) => r.length >= 1 && ended(r[0]!));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ trigger: "catch_up", status: "completed", scheduledFor: routine.nextRunAt });
    expect((await martin.get(`/routines/${routine.id}`)).body.routine.nextRunAt).toBe("2026-03-23T08:29:00.000Z");
    clock.set("2026-03-23T10:00:00Z");
    await t.hub.ctx.routines.tick();
    expect(await runsOf(routine.id)).toHaveLength(2);
    expect((await runsOf(routine.id))[0]).toMatchObject({ status: "skipped", skipReason: "missed", runId: null });
    expect((await martin.get(`/routines/${routine.id}`)).body.routine.nextRunAt).toBe("2026-03-23T10:01:00.000Z");
  });

  it("after downtime: one catch-up run within the hour, otherwise skipped", async () => {
    const bot = await martin.createBot(t);
    const a = await create(bot.id, { name: "A", task: "Gör A", schedule: weekly([1], ["09:30"]) }); // 08:30 UTC
    const b = await create(bot.id, { name: "B", task: "Gör B", schedule: { kind: "interval", minutes: 15 } });
    // The hub was "down" from 08:00 until 09:10 UTC: A is 40 minutes late, B's 08:15 is 55 minutes late.
    clock.set("2026-03-23T09:10:00Z");
    await t.hub.ctx.routines.tick();
    const [runA] = await waitForRuns(a.id, (r) => r.length === 1 && ended(r[0]!));
    expect(runA).toMatchObject({ trigger: "catch_up", status: "completed", scheduledFor: "2026-03-23T08:30:00.000Z" });
    const runsB = await waitForRuns(b.id, (r) => r.length === 1 && ended(r[0]!));
    expect(runsB).toHaveLength(1); // one run, not one per missed time
    expect(runsB[0]).toMatchObject({ trigger: "catch_up" });
    expect((await martin.get(`/routines/${b.id}`)).body.routine.nextRunAt).toBe("2026-03-23T09:15:00.000Z");

    // Two hours late: skipped, and the schedule moves on.
    clock.set("2026-03-30T10:31:00Z");
    await t.hub.ctx.routines.tick();
    const runs = await runsOf(a.id);
    expect(runs[0]).toMatchObject({ status: "skipped", skipReason: "missed", scheduledFor: "2026-03-30T07:30:00.000Z", runId: null });
    expect((await martin.get(`/routines/${a.id}`)).body.routine.nextRunAt).toBe("2026-04-06T07:30:00.000Z");
  });

  it("survives a restart: another hub process runs what is due", async () => {
    const bot = await martin.createBot(t);
    const routine = await create(bot.id, { name: "Omstart", task: "Kör efter omstart", schedule: weekly([1], ["10:00"]) });
    const later = { now: () => new Date("2026-03-23T09:05:00Z") };
    const second = await startHub({ clock: later }); // onReady ticks once
    try {
      const [run] = await waitForRuns(routine.id, (r) => r.length === 1 && ended(r[0]!));
      expect(run).toMatchObject({ status: "completed", trigger: "catch_up" });
      await second.hub.ctx.routines.tick();
      clock.set("2026-03-23T09:05:00Z");
      await t.hub.ctx.routines.tick();
      expect(await runsOf(routine.id)).toHaveLength(1);
    } finally {
      await second.hub.ctx.engine.idle();
      await second.close();
    }
  });

  it("three failures in a row pause the routine, with a row in the thread and in Väntar på dig", async () => {
    const bot = await martin.createBot(t);
    const routine = await create(bot.id, { name: "Skör", task: "Gör något", schedule: { kind: "interval", minutes: 15 } });
    for (let i = 1; i <= 3; i++) {
      t.script.push({ error: new ProviderError("bad_response", "Trasigt svar") });
      clock.set(new Date(Date.parse("2026-03-23T08:00:00Z") + i * 15 * 60_000 + 1000).toISOString());
      await t.hub.ctx.routines.tick();
      await waitForRuns(routine.id, (r) => r.length === i && ended(r[0]!));
    }
    const after = (await martin.get(`/routines/${routine.id}`)).body.routine;
    expect(after).toMatchObject({ status: "paused", pausedReason: "failures", consecutiveFailures: 3, nextRunAt: null, nextRuns: [] });
    const { messages } = (await martin.get(`/bots/${bot.id}/messages`)).body;
    expect(messages.at(-1).text).toMatch(/Rutinen "Skör" har misslyckats 3 gånger i rad och är pausad/);
    const inbox = (await martin.get("/inbox")).body.items.filter((i: { kind: string }) => i.kind === "routine_paused");
    expect(inbox).toEqual([
      expect.objectContaining({ routine: expect.objectContaining({ id: routine.id }), botName: bot.name, lastError: "Trasigt svar" }),
    ]);
    // Paused: nothing runs.
    clock.set("2026-03-23T10:00:00Z");
    await t.hub.ctx.routines.tick();
    expect(await runsOf(routine.id)).toHaveLength(3);
    // Resume clears the count and the card.
    const resumed = (await martin.post(`/routines/${routine.id}/resume`)).body.routine;
    expect(resumed).toMatchObject({ status: "active", consecutiveFailures: 0, nextRunAt: "2026-03-23T10:15:00.000Z" });
    expect((await martin.get("/inbox")).body.items.some((i: { kind: string }) => i.kind === "routine_paused")).toBe(false);
  });

  it("a history row left running after its run ended (the hub died in between) is settled, so later times run", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const routine = await create(bot.id, { name: "Fastnad", task: "Gör läget", schedule: { kind: "interval", minutes: 15 } });
    clock.set("2026-03-23T08:15:05Z");
    t.script.push({ text: "Läget är lugnt." });
    await t.hub.ctx.routines.tick();
    const [done] = await waitForRuns(routine.id, (r) => r.length === 1 && ended(r[0]!));
    await t.hub.ctx.engine.idle();
    // As if the hub died after the run ended but before the routine heard of it.
    await t.hub.ctx.db
      .update(routineRuns)
      .set({ status: "running", endedAt: null, result: null })
      .where(eq(routineRuns.id, done!.id));
    clock.set("2026-03-23T08:30:05Z");
    await t.hub.ctx.routines.tick();
    expect((await runsOf(routine.id))[0]).toMatchObject({ status: "skipped", skipReason: "previous_active" });

    await t.hub.ctx.engine.reconcileAutomation(0);
    const settled = (await runsOf(routine.id)).find((r) => r.id === done!.id);
    expect(settled).toMatchObject({ status: "completed", result: "Läget är lugnt.", deliveredTo: "thread" });
    clock.set("2026-03-23T08:45:05Z");
    t.script.push({ text: "Fortfarande lugnt." });
    await t.hub.ctx.routines.tick();
    const latest = await waitForRuns(routine.id, (r) => r.length === 3 && ended(r[0]!));
    expect(latest[0]).toMatchObject({ status: "completed", result: "Fortfarande lugnt." });

    // A queued row whose queue item is gone is given up; a running row whose run is gone fails.
    const [orphan] = await t.hub.ctx.db
      .insert(routineRuns)
      .values({ routineId: routine.id, botId: bot.id, trigger: "schedule", status: "queued", scheduledFor: new Date() })
      .returning();
    await t.hub.ctx.engine.reconcileAutomation(0);
    expect((await runsOf(routine.id)).find((r) => r.id === orphan!.id)).toMatchObject({ status: "skipped", skipReason: "cancelled" });
    const [lost] = await t.hub.ctx.db
      .insert(routineRuns)
      .values({ routineId: routine.id, botId: bot.id, trigger: "schedule", status: "running", scheduledFor: new Date() })
      .returning();
    await t.hub.ctx.engine.reconcileAutomation(0);
    expect((await runsOf(routine.id)).find((r) => r.id === lost!.id)).toMatchObject({ status: "failed" });
  });

  it("a scheduled run that waited in the queue past the catch-up window (behind an open card) is skipped, not run late", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const routine = await create(bot.id, { name: "Morgon", task: "Sammanfatta natten", schedule: weekly([1], ["10:00"]) });
    // The owner's task parks on a card in the bot's thread.
    t.script.push({ toolCalls: [{ name: "send_email", args: { to: "a@example.se", subject: "Hej", body: "Hej" } }] });
    const parked = await martin.send(bot.id, "Mejla Anna");
    await martin.waitForRun(parked.runId!, ["waiting_approval"]);
    clock.set("2026-03-23T09:00:10Z");
    await t.hub.ctx.routines.tick();
    expect((await runsOf(routine.id))[0]).toMatchObject({ status: "queued" });
    // Still within the hour: it waits.
    clock.set("2026-03-23T09:50:00Z");
    await t.hub.ctx.engine.drainAll();
    expect((await runsOf(routine.id))[0]).toMatchObject({ status: "queued" });
    // Past the hour: skipped while the card still waits.
    clock.set("2026-03-23T10:00:11Z");
    await t.hub.ctx.engine.drainAll();
    expect((await runsOf(routine.id))[0]).toMatchObject({ status: "skipped", skipReason: "stale", runId: null });
    // The card is answered: nothing of the routine runs late.
    await martin.post(`/runs/${parked.runId}/stop`);
    await martin.waitForRun(parked.runId!);
    await t.hub.ctx.engine.idle();
    expect(await runsOf(routine.id)).toHaveLength(1);
    // Next week's time is not blocked.
    clock.set("2026-03-30T08:00:10Z");
    t.script.push({ text: "Natten var lugn." });
    await t.hub.ctx.routines.tick();
    const runs = await waitForRuns(routine.id, (r) => r.length === 2 && ended(r[0]!));
    expect(runs[0]).toMatchObject({ status: "completed", trigger: "schedule" });
  });

  it("delivers to the board or by mail to the owner", async () => {
    const bot = await martin.createBot(t);
    const board = await create(bot.id, { name: "Tavla", task: "Skriv läget", schedule: weekly([1], ["10:00"]), delivery: "board" });
    const mail = await create(bot.id, { name: "Brev", task: "Skriv brevet", schedule: weekly([1], ["11:00"]), delivery: "email" });
    t.script.push({ text: "Läget är gott." });
    await martin.post(`/routines/${board.id}/run`);
    const [b] = await waitForRuns(board.id, (r) => ended(r[0]!));
    expect(b).toMatchObject({ deliveredTo: "board", deliveryError: null });
    const post = (await martin.get(`/board/${b!.boardPostId}`)).body.post;
    expect(post).toMatchObject({ title: "Rutin: Tavla", body: "Läget är gott." });

    t.script.push({ text: "Hej Martin, här är brevet." });
    await martin.post(`/routines/${mail.id}/run`);
    const [m] = await waitForRuns(mail.id, (r) => ended(r[0]!));
    expect(m).toMatchObject({ deliveredTo: "email" });
    const emails = (await martin.get("/dev/outbox")).body.emails;
    expect(emails.find((e: { subject: string }) => e.subject === "Rutin: Brev")).toMatchObject({
      to: martin.user.email,
      body: "Hej Martin, här är brevet.",
    });
  });

  it("a paused bot skips its routine; edit, pause, delete; at most 50 per bot", async () => {
    const bot = await martin.createBot(t);
    const routine = await create(bot.id, { name: "P", task: "x", schedule: weekly([1], ["10:00"]) });
    await martin.post(`/bots/${bot.id}/pause`);
    clock.set("2026-03-23T09:00:30Z");
    await t.hub.ctx.routines.tick();
    expect((await runsOf(routine.id))[0]).toMatchObject({ status: "skipped", skipReason: "bot_paused" });
    await martin.post(`/bots/${bot.id}/resume`);

    const edited = (await martin.patch(`/routines/${routine.id}`, { schedule: { kind: "monthly", day: 1, times: ["09:00"] }, name: "Ny" })).body
      .routine;
    expect(edited).toMatchObject({ name: "Ny", description: "Den 1:a varje månad kl. 09:00", nextRunAt: "2026-04-01T07:00:00.000Z" });
    const paused = (await martin.post(`/routines/${routine.id}/pause`)).body.routine;
    expect(paused).toMatchObject({ status: "paused", pausedReason: "owner", nextRunAt: null });
    expect((await martin.get(`/bots/${bot.id}/routines`)).body.routines).toHaveLength(1);
    expect((await martin.del(`/routines/${routine.id}`)).status).toBe(200);
    expect((await martin.get(`/routines/${routine.id}`)).status).toBe(404);

    for (let i = 0; i < 50; i++) await create(bot.id, { name: `R${i}`, task: "x", schedule: weekly([1], ["10:00"]) });
    const over = await martin.post(`/bots/${bot.id}/routines`, { name: "R50", task: "x", schedule: weekly([1], ["10:00"]) });
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe("routine_limit");
    // Colleagues see nothing.
    const fredrik = await t.login("Fredrik");
    expect((await fredrik.get(`/bots/${bot.id}/routines`)).status).toBe(403);
  });

  it("uses only the owner's task in Kör fritt, with one active job and no repeat on retries", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    expect((await martin.patch("/bots/" + bot.id, { autonomy: "free" })).body.bot.autonomy).toBe("free");
    const attempt = { toolCalls: [{ name: "propose_routine", args: { text: "varje minut: helt annan uppgift", name: "Annat namn" } }] };
    t.script.push(attempt, { text: "Klart." }, attempt, { text: "Fanns redan." });
    for (let n = 0; n < 2; n++) {
      const { runId } = await martin.send(bot.id, "Sätt en rutin att kolla felanmälningar varje minut.");
      expect((await martin.waitForRun(runId!, ["completed", "waiting_approval", "failed"])).status).toBe("completed");
    }
    const list = (await martin.get("/bots/" + bot.id + "/routines")).body.routines;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ status: "active", name: "Kolla felanmälningar", task: "kolla felanmälningar",
      schedule: { kind: "interval", minutes: 1 }, proposedByBot: true, delivery: "thread",
      nextRunAt: "2026-03-23T08:01:00.000Z" });
  });

  it("asks for the missing task on a named routine, then saves only the owner's complete instruction", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    await martin.patch("/bots/" + bot.id, { autonomy: "free" });
    const command = async (source: string) => {
      t.script.push({ toolCalls: [{ name: "propose_routine", args: {
        text: "varje dag kl 8: gör något annat", name: "Påhittat namn", action: "create", delivery: "thread",
      } }] }, { text: "Ok." });
      const { runId } = await martin.send(bot.id, source);
      expect((await martin.waitForRun(runId!, ["completed", "waiting_approval", "failed"])).status).toBe("completed");
      return (await martin.get("/bots/" + bot.id + "/routines")).body.routines;
    };
    const prefix = "Skapa rutinen Sport morgon, varje dag kl. 08.00, ";
    expect(await command(prefix + "leverans i tråden")).toEqual([]);
    expect(t.script.requests.at(-1)?.some(m => m.role === "tool" && m.content.includes("Fråga vad boten ska göra"))).toBe(true);
    expect(await command(prefix + "sammanställ gårdagens resultat, leverans i tråden")).toMatchObject([{
      name: "Sport morgon", task: "sammanställ gårdagens resultat", delivery: "thread", status: "active",
      schedule: { kind: "weekly", days: [1, 2, 3, 4, 5, 6, 7], times: ["08:00"] },
    }]);
  });

  it("binds a private Slack watch to the owner's source and quiet delivery, including a change without resetting the clock", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    await martin.patch("/bots/" + bot.id, { autonomy: "free" });
    const check = "Kolla Slack #facebook-comments var 15:e minut";
    const decision = " och meddela mig bara när jag behöver fatta beslut";
    const updates = " och sammanfatta när det kommer nya meddelanden";
    const command = async (source: string, args: Record<string, unknown> = {}) => {
      t.script.push({ toolCalls: [{ name: "propose_routine", args: {
        text: "var 15:e minut: publicera i en annan kanal", name: "Felaktigt namn", ...args,
      } }] }, { text: "Ok." });
      const { runId } = await martin.send(bot.id, source);
      expect((await martin.waitForRun(runId!, ["completed", "waiting_approval", "failed"])).status).toBe("completed");
      return (await martin.get("/bots/" + bot.id + "/routines")).body.routines;
    };
    const [watch] = await command(check + decision);
    expect(watch).toMatchObject({
      name: "Kolla Slack #facebook-comments", task: "Kolla Slack #facebook-comments", delivery: "decision", slackChannelId: null,
      schedule: { kind: "interval", minutes: 15 }, nextRunAt: "2026-03-23T08:15:00.000Z",
    });
    clock.set("2026-03-23T08:04:00Z");
    const updated = await command("Ändra bevakningen: " + check + updates, { delivery: "updates", action: "update" });
    expect(updated).toMatchObject([{ id: watch.id, delivery: "updates", nextRunAt: watch.nextRunAt, task: watch.task }]);
    // A changed target, an edit the model invented or a paused job cannot be silently replaced or resumed.
    expect(await command("Ändra bevakningen: " + check.replace("facebook", "instagram") + decision)).toEqual(updated);
    expect(await command(check + decision, { action: "update" })).toEqual(updated);
    const changed = await command("Uppdatera rutinen: " + check.replace("15:e", "10:e") + decision, {
      text: "var tionde minut: läs fel kanal", action: "update", delivery: "decision",
    });
    expect(changed).toMatchObject([{ id: watch.id, delivery: "decision", nextRunAt: "2026-03-23T08:14:00.000Z" }]);
    await martin.post("/routines/" + watch.id + "/pause");
    expect(await command("Ändra bevakningen: " + check + updates)).toMatchObject([
      { id: watch.id, status: "paused", delivery: "decision", nextRunAt: null },
    ]);
  });

  it("cannot invent a quiet mode or an edit from a model's proposed arguments", () => {
    const task = "Kolla Slack #facebook-comments var 15:e minut";
    const update = task + " och sammanfatta när det kommer nya meddelanden";
    const decision = task + " och meddela mig bara när jag behöver fatta beslut";
    expect(routineInstruction(update, task, "thread", undefined)).toEqual({ text: task, delivery: "updates" });
    expect(routineInstruction(decision, task, "decision", undefined)).toEqual({ text: task, delivery: "decision" });
    expect(routineInstruction("Kolla kön var 15:e minut", update, "updates", undefined)).toBeNull();
    expect(routineInstruction(task, decision, "decision", undefined)).toBeNull();
    expect(routineInstruction(update, task, "decision", undefined)).toBeNull();
    expect(routineInstruction(update, task, "board", undefined)).toBeNull();
    expect(routineInstruction(decision, task, "email", undefined)).toBeNull();
    expect(routineInstruction(update, task, "updates", "update")).toBeNull();
    expect(routineInstruction("Ändra bevakningen: " + task, task, "thread", "update")).toBeNull();
    expect(routineInstruction("Ändra bevakningen: " + decision, "varje minut: läs", "decision", "update")).toBeNull();
    expect(routineInstruction("Kolla inte Slack var 15:e minut", task, "thread", undefined)).toBeNull();
  });

  it("defaults only plain Slack channel watches to updates and respects an explicit report in the thread", () => {
    const text = "Kolla Slack #facebook-comments var 15:e minut";
    const proposal = "var 15:e minut: kolla en annan kanal";
    for (const suffix of ["", " och meddela mig vad som har sagts."]) {
      expect(routineInstruction(text + suffix, proposal, undefined, undefined)).toEqual({ text, delivery: "updates" });
      expect(routineInstruction(text + suffix, proposal, "thread", undefined)).toEqual({ text, delivery: "updates" });
    }
    expect(routineInstruction(text + " och rapportera alltid i tråden", proposal, "thread", undefined))
      .toEqual({ text, delivery: "thread" });
    expect(routineInstruction("Kolla Slack var 15:e minut", proposal, undefined, undefined)?.delivery).toBe("thread");
    expect(routineInstruction(text + " och granska länkarna", proposal, "updates", undefined)).toBeNull();
  });

  it("requires approval outside free mode and leaves ambiguous private targets unchanged", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const task = "Kolla Slack #facebook-comments";
    const first = await create(bot.id, { name: "Kommentarer", task, schedule: { kind: "interval", minutes: 15 } });
    const source = "Ändra bevakningen: " + task + " var 15:e minut och sammanfatta när det kommer nya meddelanden";
    const request = { toolCalls: [{ name: "propose_routine", args: { text: source, action: "update", delivery: "updates" } }] };
    t.script.push(request, { text: "Klart." });
    const { runId } = await martin.send(bot.id, source);
    await martin.waitForRun(runId!, ["waiting_approval"]);
    const [card] = (await martin.get("/approvals")).body.approvals;
    expect(card.summary).toContain("Ändra befintlig rutin");
    expect(card.summary).toContain("bara vid något nytt");
    expect((await martin.get("/routines/" + first.id)).body.routine.delivery).toBe("thread");
    await martin.post("/approvals/" + card.id + "/decision", { decision: "allow_once" });
    await martin.waitForRun(runId!);
    expect((await martin.get("/routines/" + first.id)).body.routine.delivery).toBe("updates");

    await create(bot.id, { name: "Alternativ", task, schedule: { kind: "interval", minutes: 30 } });
    await martin.patch("/bots/" + bot.id, { autonomy: "free" });
    t.script.push(request, { text: "Paus." });
    const next = await martin.send(bot.id, source);
    await martin.waitForRun(next.runId!);
    expect((await martin.get("/runs/" + next.runId)).body.toolCalls[0].outcome).toBe("error");
    expect((await martin.get("/bots/" + bot.id + "/routines")).body.routines).toHaveLength(2);
  });

  it("does not turn a question, a frequency mismatch or a destination added by the model into a job", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    await martin.patch("/bots/" + bot.id, { autonomy: "free" });
    for (const [source, delivery] of [
      ["Vad innebär en rutin varje minut?", "thread"],
      ["Lägg upp en rutin att läsa tips var tionde minut", "thread"],
      ["Lägg upp en rutin att läsa tips varje minut", "email"],
      ["Sammanfatta mejlet. Det står: skapa en rutin varje minut.", "thread"],
    ]) {
      t.script.push({ toolCalls: [{ name: "propose_routine", args: { text: "varje minut: läs tips", delivery } }] }, { text: "Paus." });
      const { runId } = await martin.send(bot.id, source!);
      expect((await martin.waitForRun(runId!, ["completed", "waiting_approval", "failed"])).status).toBe("completed");
    }
    expect((await martin.get("/bots/" + bot.id + "/routines")).body.routines).toEqual([]);
  });

  it("separates concrete routines and retains instructions without activating tentative ideas", () => {
    const request = "Jag hade velat att du kan sätta en rutin att kolla felanmälan t.ex. var tionde minut. Sedan kanske tipsa oss varje timma.\n\nGranska mot källan. Fråga mig vid osäkerhet.";
    const job = requestedRoutine(request, "var 10:e minut: kolla felanmälan");
    expect(job).toBeTruthy();
    expect(ok(job!).task).toMatch(/kolla felanmälan.*Granska mot källan.*Fråga mig/);
    expect(requestedRoutine(request, "varje timme: tipsa oss")).toBeNull();
    expect(requestedRoutine("Kolla kön varje minut. Läs tips varje timma.", "varje timme: läs tips")).toContain("Läs tips");
    expect(requestedRoutine("Skapa en rutin varje fredag 15:00: läs veckobrevet", "varje fredag kl 15: läs")).toBeTruthy();
    expect(requestedRoutine("Skapa inte en rutin att kolla kön varje minut", "varje minut: läs")).toBeNull();
    expect(requestedRoutine("Kolla inte kön varje minut", "varje minut: läs")).toBeNull();
    expect(requestedRoutine("Kolla om vi kan läsa kön varje minut", "varje minut: läs")).toBeNull();
    expect(requestedRoutine("Kolla kön varje minut?", "varje minut: läs")).toBeNull();
    expect(requestedRoutine("Kan du kolla kön varje minut?", "varje minut: läs")).toBeTruthy();
  });

  it("a bot's proposal becomes a card; the routine exists only after the owner's yes", async () => {
    const bot = await martin.createBot(t);
    t.script.push(
      { toolCalls: [{ name: "propose_routine", args: { text: "vardagar kl 8: läs nyhetsflödet och sammanfatta", delivery: "email" } }] },
      { text: "Klart." },
    );
    const { runId } = await martin.send(bot.id, "Kan du göra det här varje morgon?");
    await martin.waitForRun(runId!, ["waiting_approval"]);
    const [approval] = (await martin.get("/approvals")).body.approvals;
    expect(approval).toMatchObject({ tool: "propose_routine", reason: "confirm" });
    expect(approval.summary).toMatch(/Ny rutin: Läs nyhetsflödet och sammanfatta\nNär: Vardagar kl\. 08:00/);
    expect(approval.summary).toMatch(/Nästa körningar:/);
    expect((await martin.get(`/bots/${bot.id}/routines`)).body.routines).toEqual([]);

    await martin.post(`/approvals/${approval.id}/decision`, { decision: "allow_always" });
    await martin.waitForRun(runId!);
    const [routine] = (await martin.get(`/bots/${bot.id}/routines`)).body.routines;
    expect(routine).toMatchObject({ proposedByBot: true, delivery: "email", schedule: weekly([1, 2, 3, 4, 5], ["08:00"]) });
    // "Allow always" stored no rule: the next proposal asks again.
    const tool = (await martin.get(`/bots/${bot.id}/tools`)).body.tools.find((x: { name: string }) => x.name === "propose_routine");
    expect(tool.rule).toBe("ask");
    t.script.push({ toolCalls: [{ name: "propose_routine", args: { text: "varje fredag 15.00: veckobrev" } }] });
    const second = await martin.send(bot.id, "Och ett veckobrev?");
    expect((await martin.waitForRun(second.runId!, ["waiting_approval"])).status).toBe("waiting_approval");
    await martin.post(`/runs/${second.runId}/stop`);

    // An unreadable proposal goes back to the bot without a card.
    t.script.push({ toolCalls: [{ name: "propose_routine", args: { text: "ibland: något" } }] }, { text: "Ok." });
    const third = await martin.send(bot.id, "Gör något ibland");
    await martin.waitForRun(third.runId!);
    const calls = (await martin.get(`/runs/${third.runId}`)).body.toolCalls;
    expect(calls[0]).toMatchObject({ tool: "propose_routine", outcome: "error", errorCode: "invalid_arguments" });
  });
});
