import type { Notification, Run, ScanSettings, Suggestion } from "@redaktionen/shared";
import { createServer } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bots, notifications, runs, users } from "../src/db/schema.js";
import { WebReads } from "../src/gateway/web-reads.js";
import { candidateWatch, discoveryBrief, previousTopics, publicSource } from "../src/proactive/source-discovery.js";
import { loadBot } from "../src/services/bots.js";
import type { ChatMessage } from "../src/providers/types.js";
import { addConnector, enable, review, toolCall } from "./support/connectors.js";
import { type FakeMcpServer, startFakeMcp } from "./support/fake-mcp.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/** The scheduler's clock: Monday 23 March 2026, 09.00 in Stockholm (winter time). */
const clock = {
  t: new Date("2026-03-23T08:00:00Z"),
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
let fake: FakeMcpServer;
let redaktorenId: string | null = null;
const created: string[] = [];

beforeAll(async () => {
  fake = await startFakeMcp({ auth: "keys", keys: { "nyckel-martin": "martin" } });
  t = await startHub({ clock });
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
  // This file runs on a clock in March 2026: earlier files' notifications (delivered later) would push this file's off the newest-first list.
  await t.hub.ctx.db.delete(notifications).where(inArray(notifications.userId, [martin.user.id, fredrik.user.id]));
  const [primary] = await t.hub.ctx.db
    .select()
    .from(bots)
    .where(and(eq(bots.ownerId, martin.user.id), eq(bots.isPrimary, true)));
  redaktorenId = primary?.id ?? null;
});
afterAll(async () => {
  const { db } = t.hub.ctx;
  // Leave the shared users and their main bot as they were for later test files.
  if (created.length) await db.update(bots).set({ scanEnabled: false, scanNextAt: null, isPrimary: false }).where(inArray(bots.id, created));
  if (redaktorenId) await db.update(bots).set({ isPrimary: true }).where(eq(bots.id, redaktorenId));
  await db.update(users).set({ workHours: null, notificationKinds: {}, briefNextAt: null });
  await t.close();
  await fake.stop();
});
beforeEach(() => {
  t.script.reset();
  clock.set("2026-03-23T08:00:00Z");
});
afterEach(async () => {
  await t.hub.ctx.engine.idle();
});

async function newBot(c: Client = martin, overrides: Record<string, unknown> = {}) {
  const bot = await c.createBot(t, { selfCheck: "off", ...overrides });
  created.push(bot.id);
  return bot;
}

async function scan(botId: string, ...steps: Parameters<TestHub["script"]["push"]>): Promise<Run> {
  t.script.push(...steps);
  const res = await martin.post(`/bots/${botId}/scan/run`);
  expect(res.status).toBe(202);
  expect(res.body.skipped).toBeNull();
  const run = await martin.waitForRun(res.body.runId);
  // The scan's end (ranking, showing, the budget check) runs right after the run's own end.
  await t.hub.ctx.engine.idle();
  return run;
}

const suggest = (title: string, extra: Record<string, unknown> = {}) =>
  toolCall("create_suggestion", {
    title,
    why: `Därför: ${title}`,
    action: `Jag tar hand om ${title}`,
    sources: [{ title: "Källa", url: "https://example.se/a" }],
    ...extra,
  });

async function suggestionsOf(botId: string, query = ""): Promise<Suggestion[]> {
  const res = await martin.get(`/bots/${botId}/suggestions${query}`);
  expect(res.status).toBe(200);
  return res.body.suggestions;
}

const lastToolResult = (msgs: ChatMessage[]) =>
  [...msgs].reverse().find((m): m is Extract<ChatMessage, { role: "tool" }> => m.role === "tool")!.content;

describe("the scan (P-01, P-02, P-03)", () => {
  it("is off by default; on, it follows the default schedule (weekdays 07–19, every fourth hour) or the bot's own", async () => {
    const bot = await newBot();
    const off = (await martin.get(`/bots/${bot.id}/scan`)).body.scan as ScanSettings;
    expect(off).toMatchObject({ enabled: false, nextScanAt: null, dailyBudgetUsd: 1, urgentRule: null });
    expect(off.schedule).toEqual({ kind: "weekly", days: [1, 2, 3, 4, 5], times: ["07:00", "11:00", "15:00", "19:00"] });
    expect(off.description).toContain("07:00");

    const on = (await martin.patch(`/bots/${bot.id}/scan`, { enabled: true })).body.scan as ScanSettings;
    expect(on.enabled).toBe(true);
    expect(on.nextScanAt).toBe("2026-03-23T10:00:00.000Z"); // 11.00 in Stockholm
    expect((await martin.get(`/bots/${bot.id}`)).body.bot.scanEnabled).toBe(true);

    // Not due yet: nothing starts.
    await t.hub.ctx.scans.tick();
    expect((await martin.get(`/bots/${bot.id}/scans`)).body.scans).toHaveLength(0);

    t.script.push({ text: "Inget att föreslå." });
    clock.set("2026-03-23T10:00:20Z");
    await t.hub.ctx.scans.tick();
    await t.hub.ctx.engine.idle();
    const scans = (await martin.get(`/bots/${bot.id}/scans`)).body.scans;
    expect(scans).toHaveLength(1);
    expect(scans[0]).toMatchObject({ status: "completed", manual: false, suggestions: 0 });
    const after = (await martin.get(`/bots/${bot.id}/scan`)).body.scan as ScanSettings;
    expect(after.nextScanAt).toBe("2026-03-23T14:00:00.000Z");
    expect(after.lastScanAt).not.toBeNull();

    // The owner's own schedule.
    const own = (await martin.patch(`/bots/${bot.id}/scan`, { schedule: { kind: "weekly", days: [2], times: ["08:30"] } })).body.scan;
    expect(own.nextScanAt).toBe("2026-03-24T07:30:00.000Z");
    // Off: no next scan.
    expect((await martin.patch(`/bots/${bot.id}/scan`, { enabled: false })).body.scan.nextScanAt).toBeNull();
    // Only the owner.
    expect((await fredrik.get(`/bots/${bot.id}/scan`)).status).toBe(403);
  });

  it("offers only read tools and create_suggestion; the gateway refuses writes, also unreviewed connector tools", async () => {
    const connector = await addConnector(martin, fake, { mode: "user_secret" });
    const bot = await newBot();
    await enable(martin, bot.id, connector.id, "read_write", "nyckel-martin");
    await review(martin, connector.id, "read_inbox", { toolClass: "read", categories: [] });
    const readTool = `${connector.slug}__read_inbox`;
    const unreviewed = `${connector.slug}__send_message`;

    const run = await scan(
      bot.id,
      {
        toolCalls: [
          { name: "write_file", args: { path: "a.txt", content: "x" } },
          { name: unreviewed, args: { to: "Anna", text: "Hej" } },
          { name: "send_email", args: { to: "a@example.se", subject: "Hej", body: "Hej" } },
          { name: "remember", args: { text: "Ägaren gillar kaffe", scope: "user" } },
          { name: readTool, args: {} },
        ],
      },
      { text: "Inget att föreslå." },
    );
    expect(run).toMatchObject({ trigger: "scan", status: "completed", tier: "light", tierReason: "light_task", manual: true });

    const offered = t.script.offered[0]!;
    expect(offered).toContain("create_suggestion");
    expect(offered).toContain(readTool);
    expect(offered).toContain("board_read");
    for (const name of [
      "write_file",
      "send_email",
      "remember",
      "forget",
      "hand_off",
      "ask_bot",
      "board_post",
      "propose_routine",
      unreviewed,
      "team_overview",
    ]) {
      expect(offered).not.toContain(name);
    }

    const detail = (await martin.get(`/runs/${run.id}`)).body;
    const codes = Object.fromEntries(
      detail.toolCalls.map((c: { tool: string; errorCode: string | null; outcome: string }) => [c.tool, [c.outcome, c.errorCode]]),
    );
    expect(codes.write_file).toEqual(["refused", "scan_read_only"]);
    expect(codes[unreviewed]).toEqual(["refused", "scan_read_only"]);
    expect(codes.send_email).toEqual(["refused", "scan_read_only"]);
    // Memory is closed in a scan before the read-only lock is reached.
    expect(codes.remember![0]).toBe("refused");
    expect(codes[readTool]![0]).toBe("ok");
    expect(fake.calls.filter((c) => c.tool === "send_message")).toHaveLength(0);
    expect(fake.calls.filter((c) => c.tool === "read_inbox").length).toBeGreaterThan(0);
    // No approval card was made.
    expect((await martin.get(`/approvals?status=pending&botId=${bot.id}`)).body.approvals).toHaveLength(0);

    // create_suggestion outside a scan: not offered, and refused if called anyway.
    t.script.reset();
    t.script.push(suggest("Något"), { text: "Ok." });
    const normal = await martin.send(bot.id, "Hej");
    await martin.waitForRun(normal.runId!);
    expect(t.script.offered[0]).not.toContain("create_suggestion");
    const nd = (await martin.get(`/runs/${normal.runId}`)).body;
    expect(nd.toolCalls[0]).toMatchObject({ tool: "create_suggestion", outcome: "refused", errorCode: "scan_only" });
  });

  it("runs in a hidden thread of its own: nothing in the DM, no message or tool events, its run marked as a scan; always tainted", async () => {
    const bot = await newBot();
    const ws = await martin.ws();
    try {
      const run = await scan(bot.id, { toolCalls: [{ name: "board_read", args: {} }] }, { text: "Inget att föreslå." });
      expect(run.threadId).not.toBe(bot.threadId);
      // The scan's system text and turn.
      const system = t.script.requests[0]![0]!.content as string;
      expect(system).toContain("Just nu: en genomsökning");
      expect(system).toContain("Markera ingenting som brådskande");
      // After the line with the run's start (stamps.ts).
      expect((t.script.requests[0]![1]!.content as string).split("\n")[1]!.startsWith("[Genomsökning ")).toBe(true);
      // The DM has no messages from it.
      const dm = (await martin.get(`/bots/${bot.id}/messages`)).body.messages;
      expect(dm.filter((m: { runId: string | null }) => m.runId === run.id)).toHaveLength(0);
      // Not one DM-shaped event about the scan's thread or run.
      await new Promise((r) => setTimeout(r, 100));
      for (const e of ws.events) {
        if (e.type === "message.created" || e.type === "message.completed") expect(e.message.threadId).not.toBe(run.threadId);
        if (e.type === "message.delta") expect(e.threadId).not.toBe(run.threadId);
        if (e.type === "tool_call.started" || e.type === "tool_call.finished") expect(e.toolCall.runId).not.toBe(run.id);
      }
      // Its run IS sent (M5 step C), marked by trigger "scan" and the scan's own thread.
      await ws.waitFor((e) => e.type === "run.updated" && e.run.id === run.id && e.run.status === "completed");
      await ws.waitFor((e) => e.type === "scan.updated" && e.botId === bot.id);
      const scanRunEvents = ws.ofType("run.updated").filter((e) => e.run.id === run.id);
      expect(scanRunEvents.length).toBeGreaterThan(0);
      for (const e of scanRunEvents) expect(e.run).toMatchObject({ trigger: "scan", threadId: run.threadId });
      expect(scanRunEvents.at(-1)!.run.status).toBe("completed");
      expect(ws.ofType("scan.updated").some((e) => e.botId === bot.id)).toBe(true);
      // The bot's list of runs in the DM does not show the scan either: it is listed under /scans.
      expect((await martin.get(`/bots/${bot.id}/scans`)).body.scans[0].runId).toBe(run.id);
      // Tainted, so memory tools are not offered either.
      expect(t.script.offered[0]).not.toContain("remember");
      const [row] = await t.hub.ctx.db.select().from(runs).where(eq(runs.id, run.id));
      expect(row!.trigger).toBe("scan");
    } finally {
      ws.close();
    }
  });

  it("the proactive budget stops a scan, pauses scanning until the next day and tells the owner", async () => {
    const bot = await newBot();
    await martin.patch(`/bots/${bot.id}/scan`, { enabled: true, dailyBudgetUsd: 0.0001 });
    // One model call costs 0.00014 USD (100 in / 20 out): the second step is stopped.
    const run = await scan(bot.id, { toolCalls: [{ name: "board_read", args: {} }] }, { text: "Ska inte nås." });
    expect(run.status).toBe("stopped");
    expect(run.statusLine).toBe("Stoppad – den proaktiva budgeten är nådd");
    expect(t.script.requests).toHaveLength(1);

    const s = (await martin.get(`/bots/${bot.id}/scan`)).body.scan as ScanSettings;
    expect(s.pausedUntil).toBe("2026-03-23T23:00:00.000Z"); // midnight in Stockholm
    expect(s.spentTodayUsd).toBeGreaterThanOrEqual(0.0001);
    const notes = (await martin.get("/notifications")).body.notifications as Notification[];
    const budget = notes.filter((n) => n.kind === "proactive_budget" && n.botId === bot.id);
    expect(budget).toHaveLength(1);
    expect(budget[0]!.link).toEqual({ type: "bot", id: bot.id });

    // "Kör nu" and the schedule both skip while paused; the owner is told only once.
    const again = await martin.post(`/bots/${bot.id}/scan/run`);
    expect(again.body).toEqual({ runId: null, skipped: "proactive_budget" });
    clock.set("2026-03-23T10:00:30Z");
    await t.hub.ctx.scans.tick();
    expect((await martin.get(`/bots/${bot.id}/scans`)).body.scans).toHaveLength(1);
    const notes2 = (await martin.get("/notifications")).body.notifications as Notification[];
    expect(notes2.filter((n) => n.kind === "proactive_budget" && n.botId === bot.id)).toHaveLength(1);

    // Raising the cap lifts the pause.
    const raised = (await martin.patch(`/bots/${bot.id}/scan`, { dailyBudgetUsd: 5 })).body.scan as ScanSettings;
    expect(raised.pausedUntil).toBeNull();
    t.script.push({ text: "Inget att föreslå." });
    const ok = await martin.post(`/bots/${bot.id}/scan/run`);
    expect(ok.body.skipped).toBeNull();
    await martin.waitForRun(ok.body.runId);
  });
});

describe("suggestions (P-04–P-07)", () => {
  it("are stored by the scan with sources and shown in the inbox; duplicates are refused", async () => {
    const bot = await newBot();
    const ws = await martin.ws();
    try {
      await scan(bot.id, suggest("Jaga obetalda fakturor från mars"), { text: "Klart." });
      expect(lastToolResult(t.script.requests[1]!)).toContain("Förslaget är sparat");
      const [s] = await suggestionsOf(bot.id);
      expect(s).toMatchObject({
        title: "Jaga obetalda fakturor från mars",
        why: "Därför: Jaga obetalda fakturor från mars",
        sources: [{ title: "Källa", url: "https://example.se/a" }],
        status: "open",
        featured: true,
        delivered: true,
        urgent: false,
        botName: bot.name,
      });
      const inbox = (await martin.get("/inbox")).body.items;
      expect(inbox.some((i: { kind: string; suggestion?: Suggestion }) => i.kind === "suggestion" && i.suggestion!.id === s!.id)).toBe(true);
      await ws.waitFor((e) => e.type === "suggestion.updated" && e.suggestion.id === s!.id);
      await ws.waitFor((e) => e.type === "notification.created" && e.notification.kind === "suggestion" && e.notification.link?.id === s!.id);

      // The same thing again (slightly different wording): refused.
      t.script.reset();
      await scan(bot.id, suggest("Jaga obetalda fakturor från mars!"), { text: "Klart." });
      expect(lastToolResult(t.script.requests[1]!)).toContain("Sparades inte: det finns redan ett liknande förslag");
      expect(await suggestionsOf(bot.id)).toHaveLength(1);

      // The scan's system text lists recent suggestions.
      expect(t.script.requests[0]![0]!.content).toContain("Jaga obetalda fakturor från mars");

      // Recently dismissed counts too.
      await martin.post(`/suggestions/${s!.id}/dismiss`, {});
      t.script.reset();
      await scan(bot.id, suggest("jaga obetalda fakturor från mars"), { text: "Klart." });
      expect(lastToolResult(t.script.requests[1]!)).toContain("Sparades inte");
      expect(await suggestionsOf(bot.id)).toHaveLength(1);
    } finally {
      ws.close();
    }
  });

  it("at most five a day per bot are shown; the rest are in the list", async () => {
    const bot = await newBot();
    const titles = [
      "Annonsintäkter sjunker",
      "Prenumeranter säger upp",
      "Pressmeddelande saknar svar",
      "Kalendern krockar torsdag",
      "Leverantör vill förhandla",
      "Tipset om kommunen",
      "Rättelse behövs i artikel",
    ];
    await scan(
      bot.id,
      { toolCalls: titles.map((title, i) => ({ name: "create_suggestion", args: { title, why: "x", action: "y", importance: i === 6 ? 3 : 2 } })) },
      { text: "Klart." },
    );
    const all = await suggestionsOf(bot.id);
    expect(all).toHaveLength(7);
    const shown = await suggestionsOf(bot.id, "?featured=true");
    expect(shown).toHaveLength(5);
    // Ranking: the most important first.
    expect(shown.map((s) => s.title)).toContain("Rättelse behövs i artikel");
    expect(await suggestionsOf(bot.id, "?featured=false")).toHaveLength(2);
    const inbox = (await martin.get("/inbox")).body.items.filter(
      (i: { kind: string; suggestion?: Suggestion }) => i.kind === "suggestion" && i.suggestion!.botId === bot.id,
    );
    expect(inbox).toHaveLength(5);

    // A later scan the same day: no more room, so it goes to the list only.
    t.script.reset();
    await scan(bot.id, suggest("Nytt avtal med tryckeriet"), { text: "Klart." });
    expect(await suggestionsOf(bot.id, "?featured=true")).toHaveLength(5);
    const latest = (await suggestionsOf(bot.id)).find((s) => s.title === "Nytt avtal med tryckeriet")!;
    expect(latest.featured).toBe(false);
    expect((await martin.get(`/bots/${bot.id}/scans`)).body.scans[0].suggestions).toBe(1);
  });

  it("Godta: a normal tainted run in the bot's thread on the owner's tier, with approvals as usual", async () => {
    const bot = await newBot();
    await scan(bot.id, suggest("Skicka påminnelse till Anna"), { text: "Klart." });
    const [s] = await suggestionsOf(bot.id);
    t.script.reset();
    t.script.push(toolCall("send_email", { to: "anna@example.se", subject: "Påminnelse", body: "Hej Anna" }), { text: "Skickat." });
    const res = await martin.post(`/suggestions/${s!.id}/accept`, { tier: "heavy" });
    expect(res.status).toBe(200);
    expect(res.body.suggestion.status).toBe("accepted");
    // Not twice.
    expect((await martin.post(`/suggestions/${s!.id}/accept`, {})).status).toBe(409);

    const runId = await waitFor(async () => (await martin.get(`/suggestions/${s!.id}`)).body.suggestion.runId as string | null);
    const parked = await martin.waitForRun(runId, ["waiting_approval"]);
    expect(parked).toMatchObject({ trigger: "suggestion", threadId: bot.threadId, tier: "heavy", tierReason: "owner_choice", suggestionId: s!.id });
    const [row] = await t.hub.ctx.db.select().from(runs).where(eq(runs.id, runId));
    expect(row!.state?.tainted).toBe(true);
    expect(t.script.offered[0]).not.toContain("remember");
    expect(t.script.offered[0]).not.toContain("create_suggestion");
    // After the line with the run's start (stamps.ts).
    expect((t.script.requests[0]!.at(-1)!.content as string).split("\n")[1]!.startsWith(`[${martin.user.name} godtog ditt förslag`)).toBe(true);
    // The suggestion is its own row in the thread.
    const dm = (await martin.get(`/bots/${bot.id}/messages`)).body.messages;
    expect(dm.some((m: { kind: string; suggestionId: string | null }) => m.kind === "suggestion" && m.suggestionId === s!.id)).toBe(true);
    // The approval card, and its notification.
    const cards = (await martin.get(`/approvals?status=pending&botId=${bot.id}`)).body.approvals;
    expect(cards).toHaveLength(1);
    const notes = (await martin.get("/notifications")).body.notifications as Notification[];
    expect(notes.some((n) => n.kind === "approval" && n.link?.id === cards[0].id)).toBe(true);
    await martin.post(`/approvals/${cards[0].id}/decision`, { decision: "allow_once" });
    expect((await martin.waitForRun(runId)).status).toBe("completed");
  });

  it("Avfärda with 'never again': a rule the next scan sees; rules can be listed, edited and deleted", async () => {
    const bot = await newBot();
    await scan(bot.id, suggest("Bevaka konkurrentens kampanjer"), { text: "Klart." });
    const [s] = await suggestionsOf(bot.id);
    const res = await martin.post(`/suggestions/${s!.id}/dismiss`, { neverAgain: true, rule: "Föreslå aldrig bevakning av konkurrenter" });
    expect(res.status).toBe(200);
    expect(res.body.suggestion.status).toBe("dismissed");
    expect(res.body.rule).toMatchObject({ text: "Föreslå aldrig bevakning av konkurrenter", suggestionId: s!.id });
    const ruleId = res.body.rule.id;

    t.script.reset();
    await scan(bot.id, { text: "Inget att föreslå." });
    expect(t.script.requests[0]![0]!.content).toContain("Föreslå aldrig bevakning av konkurrenter");

    const rules = (await martin.get(`/bots/${bot.id}/suggestion-rules`)).body.rules;
    expect(rules.map((r: { id: string }) => r.id)).toEqual([ruleId]);
    expect((await martin.patch(`/suggestion-rules/${ruleId}`, { text: "Inga konkurrentbevakningar" })).body.rule.text).toBe(
      "Inga konkurrentbevakningar",
    );
    expect((await fredrik.del(`/suggestion-rules/${ruleId}`)).status).toBe(404);
    expect((await martin.del(`/suggestion-rules/${ruleId}`)).status).toBe(200);
    expect((await martin.get(`/bots/${bot.id}/suggestion-rules`)).body.rules).toHaveLength(0);

    t.script.reset();
    await scan(bot.id, { text: "Inget att föreslå." });
    expect(t.script.requests[0]![0]!.content).not.toContain("Inga konkurrentbevakningar");

    // A rule written directly, and "never again" without own wording.
    expect((await martin.post(`/bots/${bot.id}/suggestion-rules`, { text: "Inget om väder" })).status).toBe(201);
    t.script.reset();
    await scan(bot.id, suggest("Uppdatera prislistan"), { text: "Klart." });
    const p = (await suggestionsOf(bot.id)).find((x) => x.title === "Uppdatera prislistan")!;
    const r2 = await martin.post(`/suggestions/${p.id}/dismiss`, { neverAgain: true });
    expect(r2.body.rule.text).toContain("Uppdatera prislistan");
    // A plain dismissal makes no rule.
    t.script.reset();
    await scan(bot.id, suggest("Rensa gamla utkast"), { text: "Klart." });
    const q = (await suggestionsOf(bot.id)).find((x) => x.title === "Rensa gamla utkast")!;
    expect((await martin.post(`/suggestions/${q.id}/dismiss`, {})).body.rule).toBeNull();
    expect((await martin.get(`/bots/${bot.id}/suggestion-rules`)).body.rules).toHaveLength(2);
  });

  it("Senare: snoozed until the next working morning by default, back on time", async () => {
    const bot = await newBot();
    await scan(bot.id, suggest("Ring tillbaka till annonsören"), { text: "Klart." });
    const [s] = await suggestionsOf(bot.id);
    const res = await martin.post(`/suggestions/${s!.id}/snooze`, {});
    expect(res.body.suggestion).toMatchObject({ status: "snoozed", snoozedUntil: "2026-03-24T06:00:00.000Z", delivered: true });
    // The snooze keeps when it was delivered (M5 step C).
    expect(res.body.suggestion.deliveredAt).toBe(s!.deliveredAt);
    expect(res.body.suggestion.deliveredAt).not.toBeNull();
    const inInbox = async () =>
      (await martin.get("/inbox")).body.items.some(
        (i: { kind: string; suggestion?: Suggestion }) => i.kind === "suggestion" && i.suggestion!.id === s!.id,
      );
    expect(await inInbox()).toBe(false);
    expect((await martin.post(`/suggestions/${s!.id}/snooze`, { until: "2026-03-20T10:00:00Z" })).status).toBe(400);

    clock.set("2026-03-24T05:59:00Z");
    await t.hub.ctx.suggestions.wake();
    expect((await martin.get(`/suggestions/${s!.id}`)).body.suggestion.status).toBe("snoozed");
    clock.set("2026-03-24T06:00:30Z");
    await t.hub.ctx.suggestions.wake();
    const back = (await martin.get(`/suggestions/${s!.id}`)).body.suggestion as Suggestion;
    expect(back).toMatchObject({ status: "open", delivered: true, snoozedUntil: null });
    expect(back.deliveredAt).toBe("2026-03-24T06:00:30.000Z");
    expect(await inInbox()).toBe(true);
    const notes = (await martin.get("/notifications")).body.notifications as Notification[];
    expect(notes.find((n) => n.link?.id === s!.id && n.title.startsWith("Påminnelse"))).toBeTruthy();

    // An explicit time.
    const later = await martin.post(`/suggestions/${s!.id}/snooze`, { until: "2026-03-25T12:00:00Z" });
    expect(later.body.suggestion.snoozedUntil).toBe("2026-03-25T12:00:00.000Z");
  });

  it("Gör till rutin: a routine proposal from the action, confirmed by the owner as usual", async () => {
    const bot = await newBot();
    await scan(bot.id, suggest("Veckorapport om annonser", { action: "varje fredag 15.00: sammanställ veckans annonsintäkter" }), { text: "Klart." });
    const [s] = await suggestionsOf(bot.id);
    const res = await martin.post(`/suggestions/${s!.id}/routine`);
    expect(res.status).toBe(200);
    expect(res.body.proposal).toMatchObject({
      task: "sammanställ veckans annonsintäkter",
      schedule: { kind: "weekly", days: [5], times: ["15:00"] },
    });
    // Still open until the owner confirms.
    expect(res.body.suggestion.status).toBe("open");
    const created = await martin.post(`/bots/${bot.id}/routines`, {
      name: res.body.proposal.name,
      task: res.body.proposal.task,
      schedule: res.body.proposal.schedule,
      suggestionId: s!.id,
    });
    expect(created.status).toBe(201);
    const done = (await martin.get(`/suggestions/${s!.id}`)).body.suggestion as Suggestion;
    expect(done).toMatchObject({ status: "routine", routineId: created.body.routine.id });
    // A decided suggestion cannot become a routine again.
    expect(
      (await martin.post(`/bots/${bot.id}/routines`, { name: "x", task: "y", schedule: res.body.proposal.schedule, suggestionId: s!.id })).status,
    ).toBe(409);
    await martin.del(`/routines/${created.body.routine.id}`);
  });

  it("Gör till rutin on an action that says nothing about when: its own error code", async () => {
    const bot = await newBot();
    await scan(bot.id, suggest("Följ upp fakturorna"), { text: "Klart." });
    const [s] = await suggestionsOf(bot.id);
    t.script.push({ text: "Jag vet inte när." }); // the Lätt model finds no time either
    const res = await martin.post(`/suggestions/${s!.id}/routine`);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("suggestion_no_schedule");
    expect(res.body.error.message).toMatch(/säger inte när/);
    expect((await martin.get(`/suggestions/${s!.id}`)).body.suggestion.status).toBe("open");
  });

  it("only the owner sees and decides", async () => {
    const bot = await newBot();
    await scan(bot.id, suggest("Hemligt förslag"), { text: "Klart." });
    const [s] = await suggestionsOf(bot.id);
    expect((await fredrik.get(`/suggestions/${s!.id}`)).status).toBe(404);
    expect((await fredrik.post(`/suggestions/${s!.id}/accept`, {})).status).toBe(404);
    expect((await fredrik.get(`/bots/${bot.id}/suggestions`)).status).toBe(403);
    expect((await fredrik.get("/suggestions")).body.suggestions.some((x: Suggestion) => x.id === s!.id)).toBe(false);
    expect((await martin.get("/suggestions")).body.suggestions.some((x: Suggestion) => x.id === s!.id)).toBe(true);
  });
});

describe("the main bot's overview (B-17)", () => {
  it("only the main bot has team_overview, and it shows only the owner's own bots", async () => {
    const helper = await newBot(martin, { name: `Hjälpreda ${Date.now().toString(36)}` });
    const colleague = await newBot(fredrik, { name: `Kollega ${Date.now().toString(36)}` });
    const primary = await newBot(martin, { name: `Chefen ${Date.now().toString(36)}`, isPrimary: true });

    t.script.push(toolCall("team_overview"), { text: "Här är läget." });
    const r = await martin.send(primary.id, "Hur går det för teamet?");
    await martin.waitForRun(r.runId!);
    expect(t.script.offered[0]).toContain("team_overview");
    expect(t.script.offered[0]).toContain("hand_off");
    const system = t.script.requests[0]![0]!.content as string;
    expect(system).toContain("huvudbot");
    expect(system).toContain("hand_off");
    expect(system).toContain("ask_bot");
    const result = lastToolResult(t.script.requests[1]!);
    expect(result).toContain(helper.name);
    expect(result).toContain(`${primary.name} (du)`);
    expect(result).not.toContain(colleague.name);
    expect(result).toContain("Öppna godkännanden: 0");

    await t.hub.ctx.db.update(bots).set({ paused: true }).where(eq(bots.id, helper.id));
    t.script.reset();
    t.script.push(toolCall("team_overview", { fokus: "avvikelser" }), { text: "Kontroll." });
    const short = await martin.send(primary.id, "Visa bara hinder");
    await martin.waitForRun(short.runId!);
    const problems = lastToolResult(t.script.requests[1]!);
    expect(problems).toContain(helper.name);
    expect(problems).toContain("pausad");
    expect(problems).not.toContain(colleague.name);
    expect(problems).not.toContain("Modell:");
    await t.hub.ctx.db.update(bots).set({ paused: false }).where(eq(bots.id, helper.id));

    // Another bot: not offered, and refused if called anyway.
    t.script.reset();
    t.script.push(toolCall("team_overview"), { text: "Ok." });
    const r2 = await martin.send(helper.id, "Överblick?");
    await martin.waitForRun(r2.runId!);
    expect(t.script.offered[0]).not.toContain("team_overview");
    expect((await martin.get(`/runs/${r2.runId}`)).body.toolCalls[0]).toMatchObject({
      tool: "team_overview",
      outcome: "refused",
      errorCode: "primary_only",
    });
    expect(t.script.requests[0]![0]!.content).not.toContain("huvudbot");
  });
});

async function waitFor<T>(fn: () => Promise<T | null>, timeoutMs = 8000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 40));
  }
}

describe("optional source discovery for a news monitor", () => {
  const watch = { role: "monitor" as const, discoverSources: true, sources: ["https://first.example/news"], changesOnly: false };
  const sources = ["second", "third", "fourth"].map((host) => ({ title: host, url: `https://${host}.example/news` }));
  const read = (url: string) => ({ url, text: "Nyheter", title: null, truncated: false, description: null, contact: null, menuLinks: null });
  const proposal = { proposeSources: true, title: "Test", why: "De publicerar också kommunala beslut.", action: "Test",
    urgent: true, urgentReason: "Test", importance: 3, boardPostId: null, sources };

  it("uses only known topics and public final URLs of readable pages from this exact run", () => {
    expect(previousTopics(["Hitta fler källor med pressmeddelanden från kommuner i Sverige"])).toEqual(["kommuner", "pressmeddelanden", "Sverige"]);
    expect(previousTopics(["Sluta bevaka polisen", "Hitta källor om polisen"])).toEqual([]);
    expect(previousTopics(["Bevaka EU-rådets RSS för världsnyheter"])).toEqual(["världsnyheter", "EU-rådet", "RSS"]);
    expect(previousTopics(["Sluta med världsnyheterna", "Bevaka EU-rådets RSS för världsnyheter"])).toEqual([]);
    for (const text of ["Leta inte efter myndighetskällor", "Tips via mejl, hitta fler kommunala källor", "Kolla källor från polisen på https://privat.example"]) {
      expect(previousTopics([text])).toEqual([]);
    }
    for (const url of ["https://localhost/a", "https://127.0.0.1/", "http://news.example/", "https://user@news.example/",
      "https://news.example/?token=x", "https://news.example/#a", "https://news.example/file.pdf"]) expect(publicSource(url)).toBeNull();
    const reads = new WebReads();
    reads.noteWatchable({ ...read(sources[0]!.url), truncated: true });
    expect(candidateWatch(watch, sources.slice(0, 1), reads)).toBeNull();
    for (const s of sources) reads.noteWatchable(read(s.url));
    expect(candidateWatch(watch, sources, new WebReads())).toBeNull();
    expect(candidateWatch(watch, sources, reads)?.sources).toHaveLength(4);
    expect(candidateWatch(watch, [sources[0]!, sources[0]!], reads)).toBeNull();
    expect(candidateWatch({ ...watch, sources: ["https://www.second.example/news/"] }, sources, reads)).toBeNull();
  });

  it("learns bounded topic hints only from completed private owner work and waits until the next scan day", async () => {
    const bot = await newBot();
    const url = `/bots/${bot.id}/scan`;
    const monitor = { ...watch, sources: [] };
    expect((await martin.patch(url, { enabled: true, watch: { ...monitor, role: "editor" } })).status).toBe(400);
    await martin.patch(url, { enabled: true, watch: monitor });
    const brief = async () => discoveryBrief(t.hub.ctx.db, await loadBot(t.hub.ctx.db, bot.id), clock.now());
    expect(await brief()).toBeNull();
    t.script.push({ text: "Klart." });
    await martin.waitForRun((await martin.send(bot.id, "Hitta källor med pressmeddelanden från myndigheter för Projekt X")).runId!);
    await t.hub.ctx.engine.idle();
    await scan(bot.id, { text: "Inget att föreslå." });
    expect(await brief()).toBeNull();
    clock.set("2026-03-24T08:30:00Z");
    const next = await brief();
    expect(next).toContain("myndigheter, pressmeddelanden");
    expect(next).not.toContain("Projekt X");
    await martin.patch(url, { enabled: false });
    expect(await brief()).toBeNull();
  });

  it("holds the one private question until work hours, appends the three checked URLs only on yes, and never starts a task", async () => {
    const bot = await newBot();
    const { suggestions: service } = t.hub.ctx;
    const url = `/bots/${bot.id}/scan`;
    clock.set("2026-03-23T21:00:00Z");
    await martin.patch(url, { enabled: true, watch });
    const runId = crypto.randomUUID();
    const evidence = new WebReads();
    expect(await service.createFromScan(bot.id, runId, proposal, evidence)).toContain("Sparades inte");
    for (const s of sources) evidence.noteWatchable(read(s.url));
    expect(await service.createFromScan(bot.id, runId, proposal, evidence)).toContain("är sparat");
    expect(await service.createFromScan(bot.id, runId, proposal, evidence)).toContain("Sparades inte");
    await service.afterScan(runId, await loadBot(t.hub.ctx.db, bot.id));
    const [s] = await suggestionsOf(bot.id);
    expect(s).toMatchObject({ delivered: false, urgent: false, sourceProposal: true });
    const messages = async () => (await martin.get(`/bots/${bot.id}/messages`)).body.messages;
    expect(await messages()).toHaveLength(0);
    clock.set("2026-03-24T08:00:00Z");
    await service.wake();
    await service.wake();
    expect(await messages()).toMatchObject([{ kind: "suggestion", senderType: "bot", suggestionId: s!.id }]);
    expect((await martin.get(url)).body.scan.watch.sources).toEqual(watch.sources);
    expect((await fredrik.post(`/suggestions/${s!.id}/accept`, {})).status).toBe(404);
    const accepted = await martin.post(`/suggestions/${s!.id}/accept`, {});
    expect(accepted.body.suggestion).toMatchObject({ status: "accepted", runId: null });
    expect((await martin.get(url)).body.scan.watch.sources).toEqual([...watch.sources, ...sources.map((x) => x.url)]);
    expect((await martin.post(`/suggestions/${s!.id}/accept`, {})).status).toBe(409);
    expect(await messages()).toHaveLength(1);
    expect(t.script.requests).toHaveLength(0);
    await martin.patch(url, { enabled: false });
  });

  it("rejects a stale yes after watch edits and preserves the owner's current settings", async () => {
    const bot = await newBot();
    const url = `/bots/${bot.id}/scan`;
    await martin.patch(url, { enabled: true, watch });
    const evidence = new WebReads();
    for (const s of sources) evidence.noteWatchable(read(s.url));
    await t.hub.ctx.suggestions.createFromScan(bot.id, crypto.randomUUID(), proposal, evidence);
    const [s] = await suggestionsOf(bot.id);
    const edited = { ...watch, sourceCriteria: "Trafik" };
    await martin.patch(url, { watch: edited });
    expect((await martin.post(`/suggestions/${s!.id}/accept`, {})).status).toBe(409);
    expect((await martin.get(url)).body.scan.watch).toEqual(edited);
    await martin.patch(url, { enabled: false });
  });
});

describe("bot competencies", () => {
  it("keeps no-op checks out of the inbox and only asks about a new decision", async () => {
    const bot = await newBot(martin, { competencies: ["editor"] });
    await scan(bot.id, suggest("Inget nytt."), suggest("Stängd skola", { action: "Ingen åtgärd behövs." }),
      suggest("Fler källor", { action: "Lägg till ett RSS-flöde i min bevakning" }),
      suggest("Inget svar från kommunen", { action: "Följ upp försenade besked om skolstängningen" }),
      { text: "Klar." });
    expect((await suggestionsOf(bot.id)).map(s => s.title)).toEqual(["Inget svar från kommunen"]);
    const prompt = JSON.stringify(t.script.requests[0]);
    expect(prompt).toContain("rubrik, bild och person");
    expect(prompt).not.toContain("redan bevakade källor");
  });

  it("uses the chosen competencies in chat and in a manual scan, with no schedule or role escalation", async () => {
    const instructions = "Föreslå vinklar för Luleå.";
    const bot = await newBot(martin, { instructions, competencies: ["operations", "inbox", "monitor"] });
    const path = `/bots/${bot.id}/scan`;
    expect(bot.competencies).toEqual(["operations", "inbox", "monitor"]);
    const colleague = await fredrik.get(`/bots/${bot.id}`);
    expect(colleague.body.publicBot).toMatchObject({ id: bot.id });
    expect(colleague.body.publicBot).not.toHaveProperty("competencies");
    expect(bot).toMatchObject({ isPrimary: false, browserEnabled: false, scanEnabled: false, instructions });
    expect((await martin.get(path)).body.scan).toMatchObject({
      enabled: false, nextScanAt: null, watch: { role: "operations", additionalRoles: ["inbox", "monitor"], sources: [], changesOnly: false },
    });
    t.script.push({ text: "Redo." });
    await martin.waitForRun((await martin.send(bot.id, "Vilket uppdrag har du?")).runId!);
    const prompt = t.script.requests[0]![0]!.content;
    expect(prompt).toContain(instructions);
    expect(prompt).toContain("Som operativ chef");
    expect(prompt).toContain("Som tipsredaktör");
    expect(prompt).toContain("Som nyhetsbevakare");
    expect(prompt).not.toContain("Som grävande reporter");
    t.script.reset();
    const run = await scan(bot.id, suggest("Utan belägg", { sources: [] }), { text: "Avstår." });
    const scanPrompt = JSON.stringify(t.script.requests[0]);
    expect(scanPrompt.match(/Som tipsredaktör/g)).toHaveLength(1);
    expect(scanPrompt).toContain("Som nyhetsbevakare");
    expect(lastToolResult(t.script.requests[1]!)).toContain("Ange minst en källa");
    expect(run.status).toBe("completed");
    expect((await martin.get(path)).body.scan.enabled).toBe(false);
    expect((await martin.patch(path, { watch: null })).body.scan.watch).toBeNull();
    t.script.reset();
    t.script.push({ text: "Redo." });
    await martin.waitForRun((await martin.send(bot.id, "Vilket område bevakar du?")).runId!);
    expect(t.script.requests[0]![0]!.content).not.toContain("Som tipsredaktör");
    expect(t.script.requests[0]![0]!.content).toContain(instructions);
  });

  it("rejects unknown and repeated roles and keeps legacy single-role watches usable", async () => {
    for (const competencies of [["admin"], ["inbox", "inbox"], ["general"]]) {
      expect((await martin.post("/bots", { name: "Felaktiga kompetenser", competencies })).status).toBe(400);
    }
    const bot = await newBot();
    const path = `/bots/${bot.id}/scan`;
    expect((await martin.get(path)).body.scan.watch).toBeNull();
    const watch = { role: "reporter", sources: [], changesOnly: false };
    expect((await martin.patch(path, { watch })).body.scan.watch).toEqual(watch);
    expect((await martin.patch(path, { watch: { ...watch, additionalRoles: ["reporter"] } })).status).toBe(400);
    expect((await martin.patch(path, { watch: { ...watch, role: "general", additionalRoles: ["inbox"] } })).status).toBe(400);
    expect((await martin.get(path)).body.scan.watch).toEqual(watch);
  });
});

describe("source monitoring", () => {
  it("only starts AI for changes, the first check and explicit runs, preserving state through outages", async () => {
    let news = "Kommunen beslutar om biblioteket.";
    let count = 0;
    const site = createServer((_req, res) => {
      count++;
      res.writeHead(news ? 200 : 503, { "content-type": "text/html; charset=utf-8" });
      res.end(`<article><p>${news}</p></article>`);
    });
    site.listen(0, "127.0.0.1");
    await once(site, "listening");
    try {
      const url = `http://127.0.0.1:${(site.address() as AddressInfo).port}/aktuellt`;
      const bot = await newBot();
      const watch = { role: "editor", sources: [url, url], changesOnly: true };
      const path = `/bots/${bot.id}/scan`;
      expect((await martin.patch(path, { watch: { ...watch, sources: [] } })).status).toBe(400);
      expect((await martin.patch(path, { watch: { ...watch, sources: ["file:///tmp"] } })).status).toBe(400);
      expect((await martin.patch(path, { watch })).body.scan.watch.sources).toEqual([url]);
      const run = async () => {
        const [row] = await t.hub.ctx.db.select().from(bots).where(eq(bots.id, bot.id));
        const r = await t.hub.ctx.scans.start(row!, { manual: false });
        const finished = await martin.waitForRun(r.runId!);
        await t.hub.ctx.engine.idle();
        expect(finished.status).toBe("completed");
        return (await martin.get(path)).body.scan.lastCheck;
      };
      t.script.push({ text: "Inget att föreslå." }, { text: "Ny uppgift." });
      expect(await run()).toEqual({ changed: 1, failed: 0, skippedModel: false });
      expect(JSON.stringify(t.script.requests[0])).toContain("biblioteket");
      expect(JSON.stringify(t.script.requests[0])).toContain("nyhetsredaktör");
      expect(await run()).toEqual({ changed: 0, failed: 0, skippedModel: true });
      const first = news;
      news = "";
      expect(await run()).toEqual({ changed: 0, failed: 1, skippedModel: true });
      news = first;
      expect((await run()).skippedModel).toBe(true);
      news = "Ny skola i kommunen";
      expect((await run()).changed).toBe(1);
      expect(t.script.requests).toHaveLength(2);
      await scan(bot.id, { text: "Manuell kontroll." });
      expect(t.script.requests).toHaveLength(3);
      expect(count).toBe(6);

      // The first page of a long bulletin stays exactly the same.
      t.script.push({ text: "Långt protokoll." }, { text: "Nytt beslut." }, { text: "Kortare protokoll." });
      const preamble = "Inledning. " + "Tidigare beslut. ".repeat(600);
      news = preamble + "Allmänna frågor.";
      expect((await run()).changed).toBe(1);
      news = preamble + "Idrottshallen öppnar på måndag.";
      expect((await run()).changed).toBe(1);
      const updated = JSON.stringify(t.script.requests.at(-1));
      expect(updated).toContain("Del 2 av 2");
      expect(updated).toContain("Idrottshallen öppnar på måndag.");
      expect(updated).not.toContain("Inledning.");
      news = preamble.slice(0, 7999).trim();
      expect((await run()).changed).toBe(1);
      expect(JSON.stringify(t.script.requests.at(-1))).toContain("1 färre delar");
      expect((await run()).skippedModel).toBe(true);
      expect(count).toBe(10);
      expect(t.script.requests).toHaveLength(6);
      const [stored] = await t.hub.ctx.db.select().from(bots).where(eq(bots.id, bot.id));
      expect(stored?.scanCheck?.partHashes?.[0]).toHaveLength(1);
      expect(JSON.stringify(stored?.scanCheck)).not.toContain("Tidigare beslut");
    } finally { site.close(); }
  });
});
