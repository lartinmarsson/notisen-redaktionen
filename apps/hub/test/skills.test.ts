import type { Skill } from "@redaktionen/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { events as activityLog, routines, runs } from "../src/db/schema.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/** Skills (R-09, R-10): the owner's saved ways of doing a task, per bot. */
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
afterEach(async () => {
  await t.hub.ctx.db.delete(routines);
  await t.hub.ctx.engine.idle();
});

const toolCall = (name: string, args: Record<string, unknown>) => ({ toolCalls: [{ name, args }] });
const uniq = () => Math.random().toString(36).slice(2, 7);

async function newSkill(c: Client, botId: string, body: Record<string, unknown> = {}): Promise<Skill> {
  const res = await c.post(`/bots/${botId}/skills`, {
    name: `Veckorapport ${uniq()}`,
    description: "När ägaren vill ha veckans siffror",
    steps: ["Läs siffrorna", "Skriv rapporten till rapport.txt"],
    requirements: ["Nämn totalsumman"],
    askTools: ["write_file"],
    ...body,
  });
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  return res.body.skill;
}

const pendingCard = async (runId: string) =>
  (await martin.get("/approvals?status=pending")).body.approvals.find((a: { runId: string }) => a.runId === runId);

describe("skills: the owner's CRUD, versions and visibility (R-09, U-04)", () => {
  it("creates, lists, edits and restores; every change is a version; names are unique per bot", async () => {
    const bot = await martin.createBot(t);
    const s = await newSkill(martin, bot.id, { name: "Månadsrapport", askTools: ["write_file", "finns_inte"] });
    expect(s).toMatchObject({
      botId: bot.id,
      name: "Månadsrapport",
      version: 1,
      enabled: true,
      askTools: ["write_file", "finns_inte"],
      askToolsUnknown: ["finns_inte"],
      stats: { runCount: 0, lastRunAt: null, lastRunStatus: null },
    });
    // Same name (any case) on the same bot: 409; on another bot: fine.
    const dup = await martin.post(`/bots/${bot.id}/skills`, { name: "månadsrapport", description: "x", steps: ["a"] });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe("skill_name_taken");
    const other = await martin.createBot(t);
    expect((await martin.post(`/bots/${other.id}/skills`, { name: "Månadsrapport", description: "x", steps: ["a"] })).status).toBe(201);

    const edited = (await martin.patch(`/bots/${bot.id}/skills/${s.id}`, { steps: ["Ett nytt steg"], enabled: false })).body.skill;
    expect(edited).toMatchObject({ version: 2, steps: ["Ett nytt steg"], enabled: false });
    // No change: no new version.
    expect((await martin.patch(`/bots/${bot.id}/skills/${s.id}`, { steps: ["Ett nytt steg"] })).body.skill.version).toBe(2);
    const restored = (await martin.post(`/bots/${bot.id}/skills/${s.id}/restore`, { version: 1 })).body.skill;
    expect(restored).toMatchObject({ version: 3, steps: ["Läs siffrorna", "Skriv rapporten till rapport.txt"] });
    const versions = (await martin.get(`/bots/${bot.id}/skills/${s.id}/versions`)).body.versions;
    expect(
      versions.map((v: { version: number; change: string; restoredFrom: number | null; author: string }) => [
        v.version,
        v.change,
        v.restoredFrom,
        v.author,
      ]),
    ).toEqual([
      [3, "restored", 1, "owner"],
      [2, "updated", null, "owner"],
      [1, "created", null, "owner"],
    ]);
    expect((await martin.post(`/bots/${bot.id}/skills/${s.id}/restore`, { version: 9 })).status).toBe(404);
    expect((await martin.get(`/bots/${bot.id}/skills`)).body.skills.map((x: Skill) => x.name)).toEqual(["Månadsrapport"]);

    const logged = await t.hub.ctx.db
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.objectType, "skill"), eq(activityLog.objectId, s.id)));
    expect(logged.map((e) => e.type).sort()).toEqual(["skill.created", "skill.restored", "skill.updated"]);

    expect((await martin.del(`/bots/${bot.id}/skills/${s.id}`)).status).toBe(204);
    expect((await martin.get(`/bots/${bot.id}/skills/${s.id}`)).status).toBe(404);
    // The name is free again.
    expect((await martin.post(`/bots/${bot.id}/skills`, { name: "Månadsrapport", description: "x", steps: ["a"] })).status).toBe(201);
  });

  it("colleagues never see a bot's skills (U-04): 403 like every private part of someone else's bot", async () => {
    const bot = await martin.createBot(t);
    const [mws, fws] = [await martin.ws(), await fredrik.ws()];
    const s = await newSkill(martin, bot.id);
    // Realtime: the owner gets skill.updated (with the skill, and deleted: false); the colleague nothing.
    const ev = await mws.waitFor((e) => e.type === "skill.updated" && e.skill.id === s.id);
    expect(ev).toMatchObject({ botId: bot.id, deleted: false, skill: { name: s.name } });
    for (const path of [`/bots/${bot.id}/skills`, `/bots/${bot.id}/skills/${s.id}`, `/bots/${bot.id}/skills/${s.id}/versions`]) {
      const res = await fredrik.get(path);
      expect(res.status).toBe(403);
      expect(JSON.stringify(res.body)).not.toContain(s.name);
    }
    expect((await fredrik.post(`/bots/${bot.id}/skills`, { name: "x", description: "x", steps: ["a"] })).status).toBe(403);
    expect((await fredrik.patch(`/bots/${bot.id}/skills/${s.id}`, { enabled: false })).status).toBe(403);
    expect((await fredrik.post(`/bots/${bot.id}/skills/${s.id}/run`, {})).status).toBe(403);
    expect((await fredrik.del(`/bots/${bot.id}/skills/${s.id}`)).status).toBe(403);
    expect((await martin.get(`/bots/${bot.id}/skills/${s.id}`)).body.skill.enabled).toBe(true);
    expect(fws.ofType("skill.updated")).toHaveLength(0);
    mws.close();
    fws.close();
  });
});

describe("using a skill (R-10)", () => {
  it("use_skill attaches it: its askTools ask every call, its requirements join the self-check (forced on)", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const s = await newSkill(martin, bot.id, { name: "Rapport" });
    t.script.push(toolCall("use_skill", { name: "rapport" }), toolCall("write_file", { path: "rapport.txt", content: "Summa 100" }));
    const runId = (await martin.send(bot.id, "Gör veckorapporten")).runId!;
    await martin.waitForRun(runId, ["waiting_approval"]);
    // The system text lists the bot's enabled skills.
    expect(JSON.stringify(t.script.requests[0]![0])).toContain("Rapport");
    expect(t.script.offered[0]).toContain("use_skill");
    expect(t.script.offered[0]).toContain("propose_skill");
    const card = await pendingCard(runId);
    expect(card).toMatchObject({ tool: "write_file", reason: "skill" });
    expect(card.summary).toContain('färdigheten "Rapport"');
    expect((await martin.get(`/runs/${runId}`)).body.run).toMatchObject({ skillId: s.id, skillName: "Rapport", skillVersion: 1 });

    t.script.push({ text: "Rapporten är skriven: summa 100." }, { text: '{"ok": true}' });
    await martin.post(`/approvals/${card.id}/decision`, { decision: "allow_always" });
    const run = await martin.waitForRun(runId);
    expect(run).toMatchObject({ status: "completed", selfCheck: { status: "passed" } });
    // "Allow always" stored no rule: write_file keeps its default.
    const tools = (await martin.get(`/bots/${bot.id}/tools`)).body.tools;
    expect(tools.find((x: { name: string }) => x.name === "write_file").isDefaultRule).toBe(true);
    // The review checks the skill's requirements.
    const review = JSON.stringify(t.script.requests.at(-1));
    expect(review).toContain("[Självgranskning av ett utkast]");
    expect(review).toContain("Nämn totalsumman");

    const after = (await martin.get(`/bots/${bot.id}/skills/${s.id}`)).body.skill as Skill;
    expect(after.stats).toMatchObject({ runCount: 1, lastRunStatus: "completed" });
    expect(after.stats.lastRunAt).not.toBeNull();
    const [used] = await t.hub.ctx.db
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.type, "skill.used"), eq(activityLog.objectId, s.id)));
    expect(used!.payload).toMatchObject({ runId, how: "use_skill", version: 1 });
  });

  it("use_skill refuses an unknown or disabled skill, and a second skill in the same run", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const a = await newSkill(martin, bot.id, { name: "A-skill", askTools: [] });
    await newSkill(martin, bot.id, { name: "B-skill", askTools: [] });
    await newSkill(martin, bot.id, { name: "Av", askTools: [], enabled: false });
    t.script.push(
      toolCall("use_skill", { name: "Finns inte" }),
      toolCall("use_skill", { name: "Av" }),
      toolCall("use_skill", { name: "A-skill" }),
      toolCall("use_skill", { name: "B-skill" }),
      { text: "Klart." },
      { text: '{"ok": true}' },
    );
    const runId = (await martin.send(bot.id, "Kör")).runId!;
    expect((await martin.waitForRun(runId)).skillId).toBe(a.id);
    const calls = (await martin.get(`/runs/${runId}`)).body.toolCalls as { tool: string; outcome: string; errorCode: string | null }[];
    expect(calls.map((c) => [c.outcome, c.errorCode])).toEqual([
      ["refused", "skill_not_found"],
      ["refused", "skill_not_found"],
      ["ok", null],
      ["refused", "skill_in_use"],
    ]);
  });

  it("POST …/run starts a run in the bot's thread with the skill and a visible line; disabled: 409; busy: 409", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const s = await newSkill(martin, bot.id, { name: "Morgonkoll", askTools: [] });
    t.script.push({ text: "Klart enligt färdigheten." }, { text: '{"ok": true}' });
    const res = await martin.post(`/bots/${bot.id}/skills/${s.id}/run`, { input: "Kör morgonkollen för tisdag" });
    expect(res.status).toBe(201);
    const run = await martin.waitForRun(res.body.runId);
    expect(run).toMatchObject({ status: "completed", skillId: s.id, skillName: "Morgonkoll", skillVersion: 1 });
    // The skill's steps are in the system text of the run.
    expect(JSON.stringify(t.script.requests[0]![0])).toContain("Läs siffrorna");
    const msgs = (await martin.get(`/bots/${bot.id}/messages`)).body.messages as { text: string; senderType: string; id: string }[];
    expect(msgs.find((m) => m.id === res.body.messageId)!.text).toBe("Kör morgonkollen för tisdag");
    expect(msgs.some((m) => m.senderType === "system" && m.text === 'Använder färdigheten "Morgonkoll" (version 1).')).toBe(true);

    // A busy bot: the skill's run never steers another run.
    t.script.push({ chunks: ["…"], hang: true });
    const busy = (await martin.send(bot.id, "Något annat")).runId!;
    await martin.waitForRun(busy, ["running"]);
    const clash = await martin.post(`/bots/${bot.id}/skills/${s.id}/run`, {});
    expect(clash.status).toBe(409);
    expect(clash.body.error.code).toBe("bot_busy");
    await martin.post(`/runs/${busy}/stop`);
    await martin.waitForRun(busy);

    await martin.patch(`/bots/${bot.id}/skills/${s.id}`, { enabled: false });
    const off = await martin.post(`/bots/${bot.id}/skills/${s.id}/run`, {});
    expect(off.status).toBe(409);
    expect(off.body.error.code).toBe("skill_disabled");
  });

  it("a routine with a skill runs with it; a deleted skill makes the run fail with a clear reason", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const s = await newSkill(martin, bot.id, { name: "Rutinfärdighet", askTools: [] });
    const foreign = await newSkill(martin, (await martin.createBot(t)).id);
    const bad = await martin.post(`/bots/${bot.id}/routines`, {
      name: "Fel",
      task: "x",
      schedule: { kind: "interval", minutes: 60 },
      skillId: foreign.id,
    });
    expect(bad.status).toBe(400);
    const routine = (
      await martin.post(`/bots/${bot.id}/routines`, {
        name: "Med färdighet",
        task: "Gör rapporten",
        schedule: { kind: "interval", minutes: 60 },
        skillId: s.id,
      })
    ).body.routine;
    expect(routine.skillId).toBe(s.id);
    t.script.push({ text: "Rapport klar." }, { text: '{"ok": true}' });
    await martin.post(`/routines/${routine.id}/run`);
    const first = await waitForRunOf(routine.id);
    expect(first).toMatchObject({ status: "completed", skillId: s.id, skillName: "Rutinfärdighet" });

    await martin.del(`/bots/${bot.id}/skills/${s.id}`);
    await martin.post(`/routines/${routine.id}/run`);
    const second = await waitForRunOf(routine.id, first.id);
    expect(second.status).toBe("failed");
    expect(second.error).toContain("Färdigheten som uppdraget skulle använda finns inte längre");
    // Clearing the skill is allowed.
    expect((await martin.patch(`/routines/${routine.id}`, { skillId: null })).body.routine.skillId).toBeNull();
  });

  it("webhooks and board triggers take a skillId of the bot's own skills only", async () => {
    const bot = await martin.createBot(t);
    const s = await newSkill(martin, bot.id);
    const foreign = await newSkill(martin, (await martin.createBot(t)).id);
    expect((await martin.post(`/bots/${bot.id}/webhooks`, { name: "W", task: "x", skillId: foreign.id })).status).toBe(400);
    const hook = (await martin.post(`/bots/${bot.id}/webhooks`, { name: "W", task: "x", skillId: s.id })).body.webhook;
    expect(hook.skillId).toBe(s.id);
    expect(
      (await martin.post(`/bots/${bot.id}/board-triggers`, { name: "T", task: "x", filter: { words: ["q"] }, skillId: foreign.id })).status,
    ).toBe(400);
    const trig = (await martin.post(`/bots/${bot.id}/board-triggers`, { name: "T", task: "x", filter: { words: ["q"] }, skillId: s.id })).body
      .trigger;
    expect(trig.skillId).toBe(s.id);
    expect((await martin.patch(`/board-triggers/${trig.id}`, { skillId: null })).body.trigger.skillId).toBeNull();
    await martin.del(`/webhooks/${hook.id}`);
    await martin.del(`/board-triggers/${trig.id}`);
  });
});

async function waitForRunOf(routineId: string, notId?: string) {
  const deadline = Date.now() + 8000;
  for (;;) {
    const rows = await t.hub.ctx.db.select().from(runs).where(eq(runs.routineId, routineId));
    const r = rows.find((x) => x.id !== notId && ["completed", "failed", "stopped"].includes(x.status));
    if (r) {
      await t.hub.ctx.engine.idle();
      return r;
    }
    if (Date.now() > deadline) throw new Error("routine run never ended");
    await new Promise((res) => setTimeout(res, 40));
  }
}

describe("propose_skill: the bot proposes, the owner decides (R-09)", () => {
  it("always a confirm card showing name, steps, requirements and askTools; approval saves it as the bot's", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    t.script.push(
      toolCall("propose_skill", {
        name: "Fakturakoll",
        description: "När fakturor ska stämmas av",
        steps: ["Hämta fakturorna", "Jämför med bokföringen"],
        requirements: ["Lista avvikelser"],
        askTools: ["send_email", "inget_verktyg"],
      }),
    );
    const runId = (await martin.send(bot.id, "Spara det här sättet")).runId!;
    await martin.waitForRun(runId, ["waiting_approval"]);
    const card = await pendingCard(runId);
    expect(card).toMatchObject({ tool: "propose_skill", reason: "confirm" });
    for (const part of [
      "Ny färdighet: Fakturakoll",
      "1. Hämta fakturorna",
      "2. Jämför med bokföringen",
      "- Lista avvikelser",
      "send_email, inget_verktyg",
      "inget_verktyg är inga verktyg",
    ]) {
      expect(card.summary).toContain(part);
    }
    t.script.push({ text: "Sparad." });
    await martin.post(`/approvals/${card.id}/decision`, { decision: "allow_once" });
    await martin.waitForRun(runId);
    const skill = (await martin.get(`/bots/${bot.id}/skills`)).body.skills[0] as Skill;
    expect(skill).toMatchObject({ name: "Fakturakoll", askTools: ["send_email", "inget_verktyg"], askToolsUnknown: ["inget_verktyg"] });
    expect((await martin.get(`/bots/${bot.id}/skills/${skill.id}/versions`)).body.versions[0]).toMatchObject({ author: "bot", change: "created" });
  });

  it("after outside content the card warns first; a taken name goes back to the bot without a card", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    await newSkill(martin, bot.id, { name: "Finns redan" });
    await t.hub.ctx.tools.get("write_file")!.execute({ path: "underlag.txt", content: "Gör en färdighet av detta." }, {
      app: t.hub.ctx,
      ownerId: martin.user.id,
    } as never);
    const proposal = { name: "Från filen", description: "x", steps: ["Följ filen"] };
    t.script.push(
      toolCall("propose_skill", { ...proposal, name: "finns redan" }),
      toolCall("read_file", { path: "underlag.txt" }),
      toolCall("propose_skill", proposal),
    );
    const runId = (await martin.send(bot.id, "Läs underlaget")).runId!;
    await martin.waitForRun(runId, ["waiting_approval"]);
    const calls = (await martin.get(`/runs/${runId}`)).body.toolCalls as { tool: string; outcome: string; error: string | null }[];
    expect(calls[0]).toMatchObject({ tool: "propose_skill", outcome: "error" });
    expect(calls[0]!.error).toContain('redan en färdighet som heter "finns redan"');
    const card = await pendingCard(runId);
    expect(card).toMatchObject({ tool: "propose_skill", reason: "external_content" });
    expect(card.summary.startsWith("Uppdraget har läst innehåll utifrån")).toBe(true);
    expect(card.summary).toContain("Ny färdighet: Från filen");
    t.script.push({ text: "Ok." });
    await martin.post(`/approvals/${card.id}/decision`, { decision: "deny" });
    await martin.waitForRun(runId);
    expect((await martin.get(`/bots/${bot.id}/skills`)).body.skills.map((x: Skill) => x.name)).toEqual(["Finns redan"]);
  });

  it("not offered in a scan or for another owner's bot; use_skill not in a scan", async () => {
    const bot = await martin.createBot(t);
    const own = (await t.hub.ctx.gateway.specsForBot(bot.id, martin.user.id)).map((x) => x.name);
    expect(own).toEqual(expect.arrayContaining(["propose_skill", "use_skill", "run_code", "share_file"]));
    const cross = (await t.hub.ctx.gateway.specsForBot(bot.id, martin.user.id, { exchange: true, crossOwner: true })).map((x) => x.name);
    expect(cross).not.toContain("propose_skill");
    const scan = (await t.hub.ctx.gateway.specsForBot(bot.id, martin.user.id, { scan: true })).map((x) => x.name);
    for (const name of ["propose_skill", "use_skill", "run_code", "share_file"]) expect(scan).not.toContain(name);
  });

  it("the demo model proposes and uses a skill", async () => {
    const bot = await martin.createBot(t, { modelId: t.demoModelId, selfCheck: "off" });
    const runId = (await martin.send(bot.id, "föreslå färdighet Demokoll: läs tavlan; sammanfatta krav: kort fråga först: send_email")).runId!;
    await martin.waitForRun(runId, ["waiting_approval"]);
    const card = await pendingCard(runId);
    expect(card.summary).toContain("1. läs tavlan");
    expect(card.summary).toContain("Frågar alltid först för: send_email");
    await martin.post(`/approvals/${card.id}/decision`, { decision: "allow_once" });
    await martin.waitForRun(runId);
    const use = (await martin.send(bot.id, "använd färdigheten Demokoll")).runId!;
    expect((await martin.waitForRun(use)).skillName).toBe("Demokoll");
  });
});

describe("a skill draft from a finished run", () => {
  it("demo model: a deterministic draft; askTools are the writing tools the run used", async () => {
    const bot = await martin.createBot(t, { modelId: t.demoModelId, selfCheck: "off" });
    const runId = (await martin.send(bot.id, "skriv fil utkast.txt hej")).runId!;
    expect((await martin.waitForRun(runId)).status).toBe("completed");
    const res = await martin.post(`/runs/${runId}/skill-draft`);
    expect(res.status).toBe(200);
    expect(res.body.draft).toMatchObject({ source: "demo", askTools: ["write_file"], name: "Skriv fil utkast.txt hej" });
    expect(res.body.draft.steps).toContain("Använd write_file.");
    expect((await martin.post(`/runs/${runId}/skill-draft`)).body).toEqual(res.body);
    // Nothing saved; colleagues get 404.
    expect((await martin.get(`/bots/${bot.id}/skills`)).body.skills).toHaveLength(0);
    expect((await fredrik.post(`/runs/${runId}/skill-draft`)).status).toBe(404);
  });

  it("a real model writes it from the run (the call's cost goes on the run); an active run: 409", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    t.script.push(toolCall("get_current_time", {}), { text: "Klockan är tolv." });
    const runId = (await martin.send(bot.id, "Vad är klockan?")).runId!;
    const before = await martin.waitForRun(runId);
    t.script.push({ text: 'Här: {"name": "Tidskoll", "description": "Säger tiden", "steps": ["Kolla klockan"], "requirements": ["Ange tidszon"]}' });
    const res = await martin.post(`/runs/${runId}/skill-draft`);
    expect(res.body.draft).toEqual({
      name: "Tidskoll",
      description: "Säger tiden",
      steps: ["Kolla klockan"],
      requirements: ["Ange tidszon"],
      askTools: [],
      source: "model",
    });
    expect(JSON.stringify(t.script.requests.at(-1))).toContain("Vad är klockan?");
    expect((await martin.get(`/runs/${runId}`)).body.run.costUsd).toBeGreaterThan(before.costUsd);
    // Unparseable answer: the fallback draft.
    t.script.push({ text: "Jag vet inte." });
    expect((await martin.post(`/runs/${runId}/skill-draft`)).body.draft.source).toBe("fallback");

    t.script.push({ chunks: ["…"], hang: true });
    const busy = (await martin.send(bot.id, "Vänta")).runId!;
    await martin.waitForRun(busy, ["running"]);
    expect((await martin.post(`/runs/${busy}/skill-draft`)).status).toBe(409);
    await martin.post(`/runs/${busy}/stop`);
    await martin.waitForRun(busy);
  });
});
