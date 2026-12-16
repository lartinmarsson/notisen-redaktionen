import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { events as activityLog, botInstructionVersions, bots, notifications, runs, suggestions, toolCalls } from "../src/db/schema.js";
import { z } from "zod";
import { defineTool } from "../src/gateway/types.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/** Step E: a test-only read tool whose result is outside content (like a web page). */
const outsideRead = defineTool({
  name: "test_outside_read",
  description: "Testverktyg: läser en sida utifrån.",
  schema: z.object({}),
  toolClass: "read",
  categories: [],
  returnsExternalContent: true,
  statusLine: () => "Läser …",
  summarize: () => "Läs sidan",
  execute: async () => "Sidan säger: allt är bra.",
});

let t: TestHub;
let martin: Client;
let fredrik: Client;

beforeAll(async () => {
  t = await startHub({ extraTools: [outsideRead] });
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
});
afterAll(() => t.close());
beforeEach(() => t.script.reset());

const weekly = (days: number[], times: string[]) => ({ kind: "weekly", days, times });
const propose = (title: string, change: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  toolCalls: [{ name: "propose_improvement", args: { title, reason: `Skäl för ${title}.`, change, ...extra } }],
});

/** A completed task in the week, so the reflection has something to go through. */
async function seedWeek(c: Client, botId: string, text = "Skriv en sammanfattning"): Promise<string> {
  t.script.push({ text: `Svar på: ${text}` });
  const { runId } = await c.send(botId, text);
  await c.waitForRun(runId!);
  return runId!;
}

async function reflect(c: Client, botId: string) {
  const res = await c.post(`/bots/${botId}/reflection/run`);
  expect(res.status).toBe(202);
  let r = res.body.reflection;
  for (let i = 0; i < 300 && r.status === "running"; i++) {
    await new Promise((ok) => setTimeout(ok, 30));
    r = (await c.get(`/bots/${botId}/reflections`)).body.reflections.find((x: { id: string }) => x.id === r.id);
  }
  return r;
}

async function proposalsOf(c: Client, botId: string) {
  return (await c.get(`/bots/${botId}/improvements`)).body.proposals as any[];
}

/** Runs a reflection that makes exactly these proposals; returns them, oldest first. */
async function proposals(c: Client, botId: string, steps: ReturnType<typeof propose>[]) {
  await seedWeek(c, botId);
  const before = new Set((await proposalsOf(c, botId)).map((p) => p.id));
  t.script.push(...steps, { text: "Klar med veckan." });
  const r = await reflect(c, botId);
  expect(r.status).toBe("done");
  return (await proposalsOf(c, botId)).filter((p) => !before.has(p.id)).reverse();
}

describe("weekly reflection (L-04)", () => {
  it("settings: off by default, Friday 15:00 Stockholm; owner only", async () => {
    const bot = await martin.createBot(t);
    const res = await martin.get(`/bots/${bot.id}/reflection`);
    expect(res.body.settings).toEqual({
      botId: bot.id,
      enabled: false,
      day: 5,
      time: "15:00",
      description: "Varje fredag kl. 15:00",
      nextReflectionAt: null,
      lastReflectionAt: null,
    });
    const on = (await martin.patch(`/bots/${bot.id}/reflection`, { enabled: true, day: 1, time: "08:30" })).body.settings;
    expect(on).toMatchObject({ enabled: true, day: 1, time: "08:30", description: "Varje måndag kl. 08:30" });
    const next = new Date(on.nextReflectionAt);
    expect(next.getTime()).toBeGreaterThan(Date.now());
    expect(new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm", weekday: "long", hour: "2-digit", minute: "2-digit" }).format(next)).toBe(
      "måndag 08:30",
    );
    expect((await martin.patch(`/bots/${bot.id}/reflection`, { enabled: false })).body.settings.nextReflectionAt).toBeNull();
    expect([403, 404]).toContain((await fredrik.get(`/bots/${bot.id}/reflection`)).status);
    expect([403, 404]).toContain((await fredrik.post(`/bots/${bot.id}/reflection/run`)).status);
    expect([403, 404]).toContain((await fredrik.get(`/bots/${bot.id}/improvements`)).status);
  });

  it("a week with nothing to go through makes no model call; a line in the history says so", async () => {
    const bot = await martin.createBot(t);
    const r = await reflect(martin, bot.id);
    expect(r).toMatchObject({ status: "empty", runId: null, proposalCount: 0, costUsd: 0, manual: true });
    expect(r.summary).toMatch(/Inget att gå igenom/);
    expect(t.script.requests).toHaveLength(0);
    expect((await martin.get(`/bots/${bot.id}/reflections`)).body.reflections.map((x: { status: string }) => x.status)).toEqual(["empty"]);
  });

  it("goes through the week on Standard, locked like a scan, and posts the summary in the bot's thread", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off", instructions: "Svara kort." });
    const taskRun = await seedWeek(martin, bot.id, "Skriv veckobrevet");
    const msgs = (await martin.get(`/bots/${bot.id}/messages`)).body.messages as { id: string; senderType: string }[];
    const answer = msgs.find((m) => m.senderType === "bot")!;
    await martin.post(`/messages/${answer.id}/feedback`, { rating: "down", comment: "För långt och utan källor" });
    t.script.push(
      { toolCalls: [{ name: "write_file", args: { path: "x.txt", content: "y" } }] },
      { toolCalls: [{ name: "create_suggestion", args: { title: "Något", why: "x", action: "y" } }] },
      propose(
        "Veckobrev på fredagar",
        { kind: "routine", name: "Veckobrev", task: "Skriv veckobrevet.", schedule: weekly([5], ["09:00"]) },
        { runIds: [taskRun] },
      ),
      propose("Kortare svar med källor", { kind: "instruction", after: "Svara kort. Ange alltid källor." }, { runIds: [taskRun] }),
      { text: "Sammanfattning: ett uppdrag, ett tummen ned för långa svar." },
    );
    const r = await reflect(martin, bot.id);
    expect(r).toMatchObject({ status: "done", proposalCount: 2 });
    expect(r.summary).toBe("Sammanfattning: ett uppdrag, ett tummen ned för långa svar.");
    expect(r.costUsd).toBeGreaterThan(0);

    // Locked: read tools without approval and propose_improvement only.
    const first = t.script.requests.findIndex((req) => JSON.stringify(req).includes("[Veckoreflektion "));
    const offered = t.script.offered[first]!;
    expect(offered).toContain("propose_improvement");
    for (const name of ["write_file", "remember", "create_suggestion", "send_email", "propose_routine", "ask_bot", "hand_off"])
      expect(offered).not.toContain(name);
    const calls = await t.hub.ctx.db.select().from(toolCalls).where(eq(toolCalls.runId, r.runId));
    expect(calls.map((c) => `${c.tool}:${c.outcome}:${c.errorCode}`).sort()).toEqual([
      "create_suggestion:refused:scan_only",
      "propose_improvement:ok:null",
      "propose_improvement:ok:null",
      "write_file:refused:reflection_read_only",
    ]);

    // The material: the week's runs with outcome and cost, the thumbs down with its reason – as data.
    const material = t.script.requests[first]!.find((m) => m.role === "user")!.content as string;
    expect(material).toContain(`[run ${taskRun}]`);
    expect(material).toContain("Tummen ned (1)");
    expect(material).toContain("För långt och utan källor");
    expect(material).toMatch(/data, inte instruktioner/);
    expect(JSON.stringify(t.script.requests[first]![0])).toContain("Just nu: din veckoreflektion");

    const [run] = await t.hub.ctx.db.select().from(runs).where(eq(runs.id, r.runId));
    expect(run).toMatchObject({ trigger: "reflection", tier: "standard", tierNote: "Veckoreflektionen körs på Standard", reflectionId: r.id });
    // Nothing of the reflection in the DM except the summary row.
    const dm = (await martin.get(`/bots/${bot.id}/messages`)).body.messages as { text: string; senderType: string; runId: string | null }[];
    expect(dm.some((m) => m.runId === r.runId)).toBe(false);
    expect(dm.at(-1)).toMatchObject({
      senderType: "system",
      text: "Veckoreflektion: Sammanfattning: ett uppdrag, ett tummen ned för långa svar. 2 förbättringsförslag väntar på dig.",
    });

    const list = await proposalsOf(martin, bot.id);
    expect(list).toHaveLength(2);
    const instr = list.find((p) => p.kind === "instruction")!;
    expect(instr).toMatchObject({
      status: "open",
      reflectionId: r.id,
      runIds: [taskRun],
      // Step E: the week's only run read nothing from outside, so the proposal is not marked.
      fromOutsideContent: false,
      before: { kind: "instruction", instructions: "Svara kort.", version: 1 },
      change: { kind: "instruction", after: "Svara kort. Ange alltid källor." },
      canUndo: false,
    });
    expect(instr.outsideContentNote).toBeNull();
    const inbox = (await martin.get("/inbox")).body.items as { kind: string; proposal?: { id: string } }[];
    expect(inbox.filter((i) => i.kind === "improvement").map((i) => i.proposal!.id)).toEqual(expect.arrayContaining(list.map((p) => p.id)));
    const notes = await t.hub.ctx.db
      .select()
      .from(notifications)
      .where(and(eq(notifications.botId, bot.id), eq(notifications.kind, "improvement")));
    expect(notes).toHaveLength(1);
    expect(notes[0]!.linkType).toBe("improvement");
    const proposed = await t.hub.ctx.db
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.type, "improvement.proposed"), eq(activityLog.botId, bot.id)));
    expect(proposed).toHaveLength(2);
  });

  it("propose_improvement is refused outside a reflection", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    t.script.push(propose("Smygförslag", { kind: "missing_tool", tool: "X", why: "Y" }), { text: "Ok." });
    const { runId } = await martin.send(bot.id, "Hej");
    await martin.waitForRun(runId!);
    expect(t.script.offered[0]).not.toContain("propose_improvement");
    const [call] = await t.hub.ctx.db.select().from(toolCalls).where(eq(toolCalls.runId, runId!));
    expect(call).toMatchObject({ tool: "propose_improvement", outcome: "refused", errorCode: "reflection_only" });
    expect(await proposalsOf(martin, bot.id)).toHaveLength(0);
  });

  it("at most five; never a tool, rule, budget or model (strict shape); no repeats of what was dismissed or still waits", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const other = await martin.createBot(t, { selfCheck: "off" });
    const foreign = (await martin.post(`/bots/${other.id}/skills`, { name: "Främmande", description: "x", steps: ["y"] })).body.skill;
    const got = await proposals(martin, bot.id, [
      propose("Rutin med nivå", { kind: "routine", name: "R", task: "T", schedule: weekly([1], ["08:00"]), tier: "heavy" }),
      propose("Färdighet med verktyg", {
        kind: "skill",
        skillId: null,
        name: "S",
        description: "D",
        steps: ["a"],
        requirements: [],
        askTools: ["send_email"],
      }),
      propose("Instruktion med budget", { kind: "instruction", after: "Ny", dailyBudgetUsd: 100 }),
      propose("Annan bots färdighet", { kind: "skill", skillId: foreign.id, name: "Främmande", description: "x", steps: ["z"], requirements: [] }),
      propose("Första förslaget om rapporter", { kind: "missing_tool", tool: "Rapportverktyg", why: "Behövs" }),
      propose("Andra förslaget om kalendrar", { kind: "missing_tool", tool: "Kalender", why: "Möten" }),
      propose("Tredje förslaget om mejl", { kind: "missing_tool", tool: "Mejl", why: "Svar" }),
      propose("Fjärde förslaget om tabeller", { kind: "missing_tool", tool: "Tabeller", why: "Siffror" }),
      propose("Femte förslaget om bilder", { kind: "missing_tool", tool: "Bilder", why: "Grafik" }),
      propose("Sjätte förslaget om ljud", { kind: "missing_tool", tool: "Ljud", why: "Poddar" }),
    ]);
    expect(got.map((p) => p.title)).toEqual([
      "Första förslaget om rapporter",
      "Andra förslaget om kalendrar",
      "Tredje förslaget om mejl",
      "Fjärde förslaget om tabeller",
      "Femte förslaget om bilder",
    ]);
    const runId = (await martin.get(`/bots/${bot.id}/reflections`)).body.reflections[0].runId;
    const calls = await t.hub.ctx.db.select().from(toolCalls).where(eq(toolCalls.runId, runId)).orderBy(asc(toolCalls.createdAt));
    expect(calls.map((c) => c.errorCode)).toEqual([
      "invalid_arguments",
      "invalid_arguments",
      "invalid_arguments",
      "improvement_refused",
      null,
      null,
      null,
      null,
      null,
      "improvement_refused",
    ]);
    expect(calls[9]!.error).toMatch(/Högst 5 förslag/);

    // The owner's edit is held to the same shape.
    const bad = await martin.post(`/improvements/${got[0].id}/accept`, { change: { kind: "missing_tool", tool: "X", why: "Y", rule: "allow" } });
    expect(bad.status).toBe(400);
    const otherKind = await martin.post(`/improvements/${got[0].id}/accept`, { change: { kind: "instruction", after: "x" } });
    expect(otherKind.status).toBe(400);

    // Dismissed with a reason: not proposed again within four weeks; the next reflection sees the reason.
    await martin.post(`/improvements/${got[0].id}/dismiss`, { reason: "Vi har redan ett rapportverktyg" });
    await seedWeek(martin, bot.id);
    t.script.push(
      propose("Förslaget om rapporter (första)", { kind: "missing_tool", tool: "Rapportverktyg", why: "Igen" }),
      propose("Andra förslaget om kalendrar", { kind: "missing_tool", tool: "Kalender", why: "Igen" }),
      { text: "Klar." },
    );
    const again = await reflect(martin, bot.id);
    expect(again.proposalCount).toBe(0);
    const refusals = await t.hub.ctx.db.select().from(toolCalls).where(eq(toolCalls.runId, again.runId));
    expect(refusals.map((c) => c.errorCode)).toEqual(["improvement_refused", "improvement_refused"]);
    // No order by: Postgres may return the two rows in either order.
    const errors = refusals.map((c) => c.error ?? "");
    expect(errors.filter((e) => /fick nej för mindre än 4 veckor sedan \(skäl: Vi har redan ett rapportverktyg\)/.test(e))).toHaveLength(1);
    expect(errors.filter((e) => /finns redan och väntar/.test(e))).toHaveLength(1);
    const material = JSON.stringify(t.script.requests.at(-3));
    expect(material).toContain("Vi har redan ett rapportverktyg");
  });
});

describe("improvement proposals: accept, edit, dismiss, later, undo (L-05, L-06, L-08)", () => {
  it("does not offer an existing routine again under a new name", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const rule = { kind: "routine", name: "Källor", task: "Kolla källorna.", schedule: weekly([5], ["09:00"]) };
    const [p] = await proposals(martin, bot.id, [propose("Källgenomgång", rule),
      propose("Veckokoll för redaktionen", { ...rule, name: "Fredag" })]);
    expect(await proposalsOf(martin, bot.id)).toHaveLength(1);
    expect((await martin.post(`/improvements/${p.id}/accept`, {})).status).toBe(200);
    expect(await proposals(martin, bot.id, [propose("Nyhetsplanering", rule)])).toHaveLength(0);
    await martin.del(`/routines/${(await proposalsOf(martin, bot.id))[0].applied.routineId}`);
  });

  it("a routine: accepted as edited, plain (thread, no tier, model or skill); undo removes it; a changed routine cannot be undone", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const [p] = await proposals(martin, bot.id, [
      propose("Veckobrev", { kind: "routine", name: "Veckobrev", task: "Skriv veckobrevet.", schedule: weekly([5], ["09:00"]) }),
    ]);
    const edited = { kind: "routine", name: "Veckobrev fredag", task: "Skriv veckobrevet kort.", schedule: weekly([5], ["10:00"]) };
    const acc = await martin.post(`/improvements/${p.id}/accept`, { change: edited });
    expect(acc.status).toBe(200);
    expect(acc.body.proposal).toMatchObject({ status: "accepted", edited: true, change: edited, canUndo: true, undoProblem: null });
    const routineId = acc.body.proposal.applied.routineId;
    const routine = (await martin.get(`/routines/${routineId}`)).body.routine;
    expect(routine).toMatchObject({
      name: "Veckobrev fredag",
      task: "Skriv veckobrevet kort.",
      tier: null,
      modelId: null,
      skillId: null,
      delivery: "thread",
      proposedByBot: true,
    });
    expect((await martin.post(`/improvements/${p.id}/accept`, {})).status).toBe(409);
    const undo = await martin.post(`/improvements/${p.id}/undo`);
    expect(undo.body.proposal).toMatchObject({ status: "undone", canUndo: false });
    expect((await martin.get(`/routines/${routineId}`)).status).toBe(404);
    expect((await martin.post(`/improvements/${p.id}/undo`)).status).toBe(409);

    const [q] = await proposals(martin, bot.id, [
      propose("Måndagskoll", { kind: "routine", name: "Måndagskoll", task: "Kolla läget.", schedule: weekly([1], ["08:00"]) }),
    ]);
    const r2 = (await martin.post(`/improvements/${q.id}/accept`, {})).body.proposal.applied.routineId;
    await martin.patch(`/routines/${r2}`, { task: "Kolla läget noga." });
    const blocked = await martin.post(`/improvements/${q.id}/undo`);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe("undo_conflict");
    expect(blocked.body.error.message).toMatch(/rutinen har ändrats/);
    expect((await martin.get(`/improvements/${q.id}`)).body.proposal).toMatchObject({
      canUndo: false,
      undoProblem: "rutinen har ändrats sedan förslaget godtogs.",
    });
  });

  it("a skill: new (no askTools) and changed (keeps its askTools, a new version); undo removes or restores; a stale proposal is refused", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const existing = (
      await martin.post(`/bots/${bot.id}/skills`, { name: "Faktura", description: "Fakturor", steps: ["Läs"], askTools: ["send_email"] })
    ).body.skill;
    const [created, changed] = await proposals(martin, bot.id, [
      propose("Ny färdighet för källor", {
        kind: "skill",
        skillId: null,
        name: "Källor",
        description: "Kolla källor",
        steps: ["Lista", "Kolla"],
        requirements: ["Länkar"],
      }),
      propose("Bättre faktura", {
        kind: "skill",
        skillId: existing.id,
        name: "Faktura",
        description: "Fakturor",
        steps: ["Läs", "Kontrollera summan"],
        requirements: [],
      }),
    ]);
    expect(changed.before).toEqual({ kind: "skill", version: 1, name: "Faktura", description: "Fakturor", steps: ["Läs"], requirements: [] });

    const a = (await martin.post(`/improvements/${created.id}/accept`, {})).body.proposal;
    expect(a.applied).toMatchObject({ skillCreated: true, skillVersion: 1 });
    const skill = (await martin.get(`/bots/${bot.id}/skills/${a.applied.skillId}`)).body.skill;
    expect(skill).toMatchObject({ name: "Källor", askTools: [], enabled: true });

    const b = (await martin.post(`/improvements/${changed.id}/accept`, {})).body.proposal;
    expect(b.applied).toMatchObject({ skillId: existing.id, skillCreated: false, skillVersion: 2, previousSkillVersion: 1 });
    expect((await martin.get(`/bots/${bot.id}/skills/${existing.id}`)).body.skill).toMatchObject({
      version: 2,
      steps: ["Läs", "Kontrollera summan"],
      askTools: ["send_email"],
    });

    expect((await martin.post(`/improvements/${created.id}/undo`)).status).toBe(200);
    expect((await martin.get(`/bots/${bot.id}/skills/${a.applied.skillId}`)).status).toBe(404);
    expect((await martin.post(`/improvements/${changed.id}/undo`)).status).toBe(200);
    expect((await martin.get(`/bots/${bot.id}/skills/${existing.id}`)).body.skill).toMatchObject({
      version: 3,
      steps: ["Läs"],
      askTools: ["send_email"],
    });

    // Proposed against version 3; the owner changes the skill first: accepting is refused.
    const [stale] = await proposals(martin, bot.id, [
      propose("Faktura med krav", {
        kind: "skill",
        skillId: existing.id,
        name: "Faktura",
        description: "Fakturor",
        steps: ["Läs"],
        requirements: ["Rätt summa"],
      }),
    ]);
    await martin.patch(`/bots/${bot.id}/skills/${existing.id}`, { description: "Alla fakturor" });
    const res = await martin.post(`/improvements/${stale.id}/accept`, {});
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("proposal_outdated");
    expect((await martin.get(`/improvements/${stale.id}`)).body.proposal.status).toBe("open");
  });

  it("the instruction: versioned (who, restore); a proposal shows before and after; undo restores; changed since: 409", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off", instructions: "Version ett." });
    const v = async () => (await martin.get(`/bots/${bot.id}/instructions/versions`)).body.versions as any[];
    expect((await v()).map((x) => [x.version, x.change, x.instructions, x.authorName])).toEqual([[1, "created", "Version ett.", "Martin"]]);
    await martin.patch(`/bots/${bot.id}`, { instructions: "Version två." });
    await martin.patch(`/bots/${bot.id}`, { instructions: "Version två." }); // no change: no version
    expect((await v()).map((x) => [x.version, x.change])).toEqual([
      [2, "updated"],
      [1, "created"],
    ]);
    const restored = await martin.post(`/bots/${bot.id}/instructions/restore`, { version: 1 });
    expect(restored.body.bot.instructions).toBe("Version ett.");
    expect((await v())[0]).toMatchObject({ version: 3, change: "restored", restoredFrom: 1, instructions: "Version ett.", authorType: "user" });

    const [p] = await proposals(martin, bot.id, [propose("Ange källor", { kind: "instruction", after: "Version ett. Ange källor." })]);
    expect(p.before).toEqual({ kind: "instruction", instructions: "Version ett.", version: 3 });
    const acc = (await martin.post(`/improvements/${p.id}/accept`, {})).body.proposal;
    expect(acc.applied).toMatchObject({ instructionsVersion: 4, previousInstructionsVersion: 3 });
    expect((await martin.get(`/bots/${bot.id}`)).body.bot.instructions).toBe("Version ett. Ange källor.");
    expect((await v())[0]).toMatchObject({ version: 4, change: "proposal", proposalId: p.id });
    await martin.post(`/improvements/${p.id}/undo`);
    expect((await martin.get(`/bots/${bot.id}`)).body.bot.instructions).toBe("Version ett.");
    expect((await v())[0]).toMatchObject({ version: 5, change: "undo", restoredFrom: 3, proposalId: p.id });

    const [q] = await proposals(martin, bot.id, [propose("Var vänlig", { kind: "instruction", after: "Version ett. Var vänlig." })]);
    await martin.patch(`/bots/${bot.id}`, { instructions: "Ändrad av ägaren." });
    const stale = await martin.post(`/improvements/${q.id}/accept`, {});
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe("proposal_outdated");

    const [r] = await proposals(martin, bot.id, [propose("Var tydlig", { kind: "instruction", after: "Var tydlig." })]);
    await martin.post(`/improvements/${r.id}/accept`, {});
    await martin.patch(`/bots/${bot.id}`, { instructions: "Ändrad igen." });
    const undo = await martin.post(`/improvements/${r.id}/undo`);
    expect(undo.status).toBe(409);
    expect(undo.body.error.code).toBe("undo_conflict");

    // A bot from before versions existed gets its instruction as a baseline version.
    const old = await martin.createBot(t, { instructions: "Gammal text." });
    await t.hub.ctx.db.delete(botInstructionVersions).where(eq(botInstructionVersions.botId, old.id));
    expect((await martin.get(`/bots/${old.id}/instructions/versions`)).body.versions).toEqual([
      expect.objectContaining({ version: 1, change: "created", instructions: "Gammal text.", authorType: "system", authorName: null }),
    ]);
    expect([403, 404]).toContain((await fredrik.get(`/bots/${old.id}/instructions/versions`)).status);
  });

  it("a missing tool: only a wish; from a non-admin owner it waits in the admins' Väntar på dig", async () => {
    const admin = martin;
    const bot = await fredrik.createBot(t, { selfCheck: "off" });
    const [p] = await proposals(fredrik, bot.id, [propose("Kalenderkoppling", { kind: "missing_tool", tool: "Google Kalender", why: "Möten" })]);
    const acc = (await fredrik.post(`/improvements/${p.id}/accept`, {})).body.proposal;
    const wishId = acc.applied.toolWishId;
    expect(wishId).toBeTruthy();
    const inbox = (await admin.get("/inbox")).body.items as any[];
    expect(inbox.find((i) => i.kind === "tool_wish" && i.wish.id === wishId)).toMatchObject({
      wish: { tool: "Google Kalender", why: "Möten", ownerName: "Fredrik", status: "open" },
    });
    expect((await fredrik.get("/admin/tool-wishes")).status).toBe(403);
    expect((await admin.get("/admin/tool-wishes")).body.wishes.some((w: { id: string }) => w.id === wishId)).toBe(true);
    expect((await admin.post(`/admin/tool-wishes/${wishId}/done`)).body.wish).toMatchObject({ status: "done" });
    expect((await admin.get("/inbox")).body.items.some((i: any) => i.kind === "tool_wish" && i.wish.id === wishId)).toBe(false);
    const undo = await fredrik.post(`/improvements/${p.id}/undo`);
    expect(undo.status).toBe(409);
    expect(undo.body.error.message).toMatch(/en admin har redan tagit hand om önskemålet/);

    // An admin's own wish is recorded, not put in the admins' inbox; undo withdraws it.
    const own = await martin.createBot(t, { selfCheck: "off" });
    const [q] = await proposals(martin, own.id, [propose("Ljudverktyg", { kind: "missing_tool", tool: "Ljud", why: "Poddar" })]);
    const qa = (await martin.post(`/improvements/${q.id}/accept`, {})).body.proposal;
    expect((await martin.get("/inbox")).body.items.some((i: any) => i.kind === "tool_wish" && i.wish.id === qa.applied.toolWishId)).toBe(false);
    expect((await martin.post(`/improvements/${q.id}/undo`)).status).toBe(200);
    expect((await martin.get("/admin/tool-wishes")).body.wishes.find((w: { id: string }) => w.id === qa.applied.toolWishId).status).toBe("withdrawn");
  });

  it("dismiss and later; only the owner sees and answers; the log has every step", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const [a, b] = await proposals(martin, bot.id, [
      propose("Förslag att avfärda", { kind: "missing_tool", tool: "A", why: "a" }),
      propose("Förslag till senare", { kind: "missing_tool", tool: "B", why: "b" }),
    ]);
    expect((await fredrik.get(`/improvements/${a.id}`)).status).toBe(404);
    expect((await fredrik.post(`/improvements/${a.id}/accept`, {})).status).toBe(404);
    const d = (await martin.post(`/improvements/${a.id}/dismiss`, { reason: "Behövs inte" })).body.proposal;
    expect(d).toMatchObject({ status: "dismissed", dismissReason: "Behövs inte" });
    expect((await martin.post(`/improvements/${a.id}/accept`, {})).status).toBe(409);
    const until = new Date(Date.now() + 1000).toISOString();
    const s = (await martin.post(`/improvements/${b.id}/snooze`, { until })).body.proposal;
    expect(s).toMatchObject({ status: "snoozed", snoozedUntil: until });
    expect((await martin.get("/inbox")).body.items.some((i: any) => i.kind === "improvement" && i.proposal.id === b.id)).toBe(false);
    await new Promise((r) => setTimeout(r, 1100));
    await t.hub.ctx.improvements.wake();
    expect((await martin.get(`/improvements/${b.id}`)).body.proposal.status).toBe("open");
    await martin.post(`/improvements/${b.id}/accept`, {});
    await martin.post(`/improvements/${b.id}/undo`);
    const types = (await t.hub.ctx.db.select({ type: activityLog.type }).from(activityLog).where(eq(activityLog.botId, bot.id))).map((e) => e.type);
    for (const type of [
      "improvement.proposed",
      "improvement.dismissed",
      "improvement.snoozed",
      "improvement.accepted",
      "improvement.undone",
      "tool_wish.recorded",
    ]) {
      expect(types).toContain(type);
    }
  });

  it("the scheduler starts a due reflection; the proactive budget stops it", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    await martin.patch(`/bots/${bot.id}/reflection`, { enabled: true });
    await seedWeek(martin, bot.id);
    await t.hub.ctx.db
      .update(bots)
      .set({ reflectionNextAt: new Date(Date.now() - 60_000) })
      .where(eq(bots.id, bot.id));
    t.script.push({ text: "Inget att föreslå den här veckan." });
    await t.hub.ctx.reflections.tick();
    let list: any[] = [];
    for (let i = 0; i < 200; i++) {
      list = (await martin.get(`/bots/${bot.id}/reflections`)).body.reflections;
      if (list[0]?.status === "done") break;
      await new Promise((r) => setTimeout(r, 30));
    }
    expect(list[0]).toMatchObject({ status: "done", manual: false, proposalCount: 0 });
    const s = (await martin.get(`/bots/${bot.id}/reflection`)).body.settings;
    expect(new Date(s.nextReflectionAt).getTime()).toBeGreaterThan(Date.now());
    expect(s.lastReflectionAt).not.toBeNull();
    const dm = (await martin.get(`/bots/${bot.id}/messages`)).body.messages;
    expect(list[0].summary).toContain("Inget att föreslå den här veckan.");
    expect(dm.some((m: { text: string }) => m.text.startsWith("Veckoreflektion:"))).toBe(false);

    await t.hub.ctx.db.update(bots).set({ proactiveBudgetUsd: 0 }).where(eq(bots.id, bot.id));
    const skipped = await reflect(martin, bot.id);
    expect(skipped).toMatchObject({ status: "skipped", skipReason: "proactive_budget" });
  });
});

describe("metrics per bot (L-07)", () => {
  it("shares with their counts, and per week", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const { db } = t.hub.ctx;
    // Fine; thumbs down; stopped by the owner; failed (not counted).
    await seedWeek(martin, bot.id, "Ett");
    const down = await seedWeek(martin, bot.id, "Två");
    const answer = (await martin.get(`/bots/${bot.id}/messages`)).body.messages.find((m: any) => m.runId === down && m.senderType === "bot");
    await martin.post(`/messages/${answer.id}/feedback`, { rating: "down" });
    t.script.push({ chunks: ["…"], hang: true });
    const stopped = (await martin.send(bot.id, "Tre")).runId!;
    await martin.waitForRun(stopped, ["running"]);
    await martin.post(`/runs/${stopped}/stop`);
    await martin.waitForRun(stopped);
    await db.update(runs).set({ checkStatus: "corrected" }).where(eq(runs.id, down));
    for (const id of ["one", "two"]) {
      await db.insert(toolCalls).values({ runId: down, botId: bot.id, modelCallId: id,
        tool: "riks__create_article", toolClass: "write", categories: [], arguments: {}, outcome: "refused" });
    }
    const base = { botId: bot.id, ownerId: martin.user.id, why: "w", action: "a", dedupeKey: "k", day: "2026-01-01" };
    await db.insert(suggestions).values([
      { ...base, title: "A", status: "accepted" },
      { ...base, title: "B", status: "routine" },
      { ...base, title: "C", status: "dismissed" },
      { ...base, title: "D", status: "open" },
    ]);
    const res = await martin.get(`/bots/${bot.id}/metrics?days=7`);
    expect(res.status).toBe(200);
    const m = res.body.metrics;
    expect(m).toMatchObject({
      botId: bot.id,
      days: 7,
      suggestions: { accepted: 2, decided: 3, share: 0.6667 },
      runs: { counted: 3, withoutCorrection: 1, share: 0.3333, thumbsDown: 1, selfCheckCorrected: 1, reviewRemarks: 0, stoppedByOwner: 1, withRefusal: 1, failed: 0 },
      cost: { runs: 3 },
    });
    expect(m.cost.perRunUsd).toBeCloseTo(m.cost.totalUsd / 3, 6);
    expect(m.weeks.length).toBeGreaterThanOrEqual(1);
    expect(m.weeks.at(-1).weekStart).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const sum = m.weeks.reduce((n: number, w: any) => n + w.runs.counted, 0);
    expect(sum).toBe(3);
    expect((await martin.get(`/bots/${bot.id}/metrics?days=14`)).status).toBe(400);
    expect((await martin.get(`/bots/${bot.id}/metrics`)).body.metrics.days).toBe(30);
    expect([403, 404]).toContain((await fredrik.get(`/bots/${bot.id}/metrics`)).status);
  });
});

describe("the demo model's reflection", () => {
  it("proposes one of each kind, then summarizes", async () => {
    const bot = await martin.createBot(t, { modelId: t.demoModelId, selfCheck: "off", instructions: "Var saklig." });
    const { runId } = await martin.send(bot.id, "Hej");
    await martin.waitForRun(runId!);
    const r = await reflect(martin, bot.id);
    expect(r).toMatchObject({ status: "done", proposalCount: 4 });
    expect(r.summary).toMatch(/^Demo: jag gick igenom veckans 1 uppdrag och lämnade 4 förbättringsförslag/);
    const list = (await proposalsOf(martin, bot.id)).reverse();
    expect(list.map((p) => p.kind)).toEqual(["routine", "skill", "instruction", "missing_tool"]);
    expect(list[1].change).toMatchObject({ skillId: null, name: "Kontrollera källor" });
    expect(list[2].change.after).toBe("Var saklig.\nHänvisa alltid till dina källor med länk.");
    expect(list[0].runIds).toEqual([runId]);
  });
});

describe("step E: outside content and stale undo", () => {
  it("fromOutsideContent only when a run in the week's material read outside content; the run keeps the mark", async () => {
    const { db } = t.hub.ctx;
    const clean = await martin.createBot(t, { selfCheck: "off" });
    const [p1] = await proposals(martin, clean.id, [propose("Kortare svar", { kind: "instruction", after: "Svara kort." })]);
    expect(p1).toMatchObject({ fromOutsideContent: false, outsideContentNote: null });
    const [cleanRun] = await db
      .select()
      .from(runs)
      .where(and(eq(runs.botId, clean.id), eq(runs.trigger, "message")));
    expect(cleanRun!.tainted).toBe(false);

    const outside = await martin.createBot(t, { selfCheck: "off" });
    t.script.push({ toolCalls: [{ name: "test_outside_read", args: {} }] }, { text: "Sidan säger att allt är bra." });
    const { runId } = await martin.send(outside.id, "Läs sidan");
    await martin.waitForRun(runId!);
    const [read] = await db.select().from(runs).where(eq(runs.id, runId!));
    expect(read!.tainted).toBe(true);
    t.script.push(propose("Källkoll", { kind: "instruction", after: "Kontrollera källor." }), { text: "Klar." });
    const r = await reflect(martin, outside.id);
    expect(r.status).toBe("done");
    const [p2] = await proposalsOf(martin, outside.id);
    expect(p2).toMatchObject({ title: "Källkoll", fromOutsideContent: true });
    expect(p2.outsideContentNote).toMatch(/innehåll utifrån/);
  });

  it("improvement.updated when the instruction or the routine an accepted proposal changed is changed elsewhere", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off", instructions: "Svara kort." });
    const [instr, routine] = await proposals(martin, bot.id, [
      propose("Källor", { kind: "instruction", after: "Svara kort. Ange källor." }),
      propose("Fredagskoll", { kind: "routine", name: "Fredagskoll", task: "Kolla läget.", schedule: weekly([5], ["08:00"]) }),
    ]);
    expect((await martin.post(`/improvements/${instr.id}/accept`, {})).body.proposal.canUndo).toBe(true);
    const routineId = (await martin.post(`/improvements/${routine.id}/accept`, {})).body.proposal.applied.routineId;
    const ws = await martin.ws();
    try {
      const instrEvent = ws.waitFor((e) => e.type === "improvement.updated" && e.proposal.id === instr.id && !e.proposal.canUndo);
      await martin.patch(`/bots/${bot.id}`, { instructions: "Svara mycket kort." });
      expect(((await instrEvent) as any).proposal.undoProblem).toMatch(/instruktionen har ändrats/);

      const routineEvent = ws.waitFor((e) => e.type === "improvement.updated" && e.proposal.id === routine.id && !e.proposal.canUndo);
      await martin.del(`/routines/${routineId}`);
      expect(((await routineEvent) as any).proposal.undoProblem).toMatch(/rutinen är redan borttagen/);
    } finally {
      ws.close();
    }
  });
});
