import type { Brief, Notification, NotificationSettings, Suggestion } from "@redaktionen/shared";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { approvals, bots, briefs, connectors, notifications, routines, users } from "../src/db/schema.js";
import { ProviderError } from "../src/providers/types.js";
import { addConnector, enable, toolCall } from "./support/connectors.js";
import { type FakeMcpServer, startFakeMcp } from "./support/fake-mcp.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/** The scheduler's clock. Default: Monday 23 March 2026, 09.00 in Stockholm (winter time). */
const clock = {
  t: new Date("2026-03-23T08:00:00Z"),
  now() {
    return new Date(this.t);
  },
  set(iso: string | Date) {
    this.t = new Date(iso);
  },
};

let t: TestHub;
let martin: Client;
let kristoffer: Client;
let fake: FakeMcpServer;
const primaries = new Map<string, string>();
const created: string[] = [];

beforeAll(async () => {
  fake = await startFakeMcp({ auth: "keys", keys: { "nyckel-martin": "martin" } });
  t = await startHub({ clock });
  martin = await t.login("Martin");
  kristoffer = await t.login("Kristoffer");
  await t.login("Fredrik");
  for (const b of await t.hub.ctx.db.select().from(bots).where(eq(bots.isPrimary, true))) primaries.set(b.ownerId, b.id);
  // The test database is shared by all files: notifications other files left (at real time, newer than this
  // file's fake clock) would push this file's off the list's first page. This file tests the list itself.
  await t.hub.ctx.db.delete(notifications);
  // Only the people a test is about get a morning brief from the scheduler here.
  await t.hub.ctx.db.update(users).set({ briefEnabled: false });
});
afterAll(async () => {
  const { db } = t.hub.ctx;
  if (created.length) await db.update(bots).set({ scanEnabled: false, scanNextAt: null, isPrimary: false }).where(inArray(bots.id, created));
  for (const id of primaries.values()) await db.update(bots).set({ isPrimary: true }).where(eq(bots.id, id));
  await db
    .update(users)
    .set({ workHours: null, notificationKinds: {}, briefEnabled: true, briefTime: "07:00", briefNextAt: null, briefLastAt: null });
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

async function scan(c: Client, botId: string, ...steps: Parameters<TestHub["script"]["push"]>) {
  t.script.push(...steps);
  const res = await c.post(`/bots/${botId}/scan/run`);
  expect(res.body.skipped).toBeNull();
  const run = await c.waitForRun(res.body.runId);
  await t.hub.ctx.engine.idle();
  return run;
}

const suggest = (title: string, extra: Record<string, unknown> = {}) =>
  toolCall("create_suggestion", { title, why: "Viktigt.", action: "Jag fixar det.", ...extra });

async function notes(c: Client, query = ""): Promise<{ notifications: Notification[]; unreadCount: number }> {
  const res = await c.get(`/notifications${query}`);
  expect(res.status).toBe(200);
  return res.body;
}

async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, timeoutMs = 8000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 40));
  }
}

describe("notifications (N-01, N-02)", () => {
  it("every kind arrives in the list with a link; unread counter, mark read, realtime", async () => {
    const ws = await martin.ws();
    try {
      const before = (await notes(martin)).unreadCount;
      const bot = await newBot();

      // approval
      t.script.push(toolCall("send_email", { to: "anna@example.se", subject: "Hej", body: "Hej" }));
      const r1 = await martin.send(bot.id, "Mejla Anna");
      await martin.waitForRun(r1.runId!, ["waiting_approval"]);
      const card = (await martin.get(`/approvals?status=pending&botId=${bot.id}`)).body.approvals[0];
      await martin.post(`/runs/${r1.runId}/stop`);
      await martin.waitForRun(r1.runId!);

      // run_failed
      t.script.push({ error: new ProviderError("http", "Ogiltig förfrågan", "", 400) });
      const r2 = await martin.send(bot.id, "Gör något");
      expect((await martin.waitForRun(r2.runId!)).status).toBe("failed");

      // suggestion
      await scan(martin, bot.id, suggest("Kolla avtalet med tryckeriet"), { text: "Klart." });
      const [s] = (await martin.get(`/bots/${bot.id}/suggestions`)).body.suggestions as Suggestion[];

      // routine_paused: three failures in a row
      const routine = (
        await martin.post(`/bots/${bot.id}/routines`, { name: "Trasig", task: "x", schedule: { kind: "weekly", days: [1], times: ["06:00"] } })
      ).body.routine;
      for (let i = 0; i < 3; i++) {
        t.script.push({ error: new ProviderError("http", "Fel", "", 400) });
        const rr = (await martin.post(`/routines/${routine.id}/run`)).body.run;
        await waitFor(async () => {
          const runsList = (await martin.get(`/routines/${routine.id}/runs`)).body.runs;
          return runsList.find((x: { id: string; status: string }) => x.id === rr.id && x.status === "failed");
        });
        await t.hub.ctx.engine.idle();
      }

      // connector_auth: the person's connection needs a new sign-in
      const connector = await addConnector(martin, fake, { mode: "user_secret" });
      await enable(martin, bot.id, connector.id, "read_write", "nyckel-martin");
      const [row] = await t.hub.ctx.db.select().from(connectors).where(eq(connectors.id, connector.id));
      await t.hub.ctx.connectors.markNeedsAuth(row!, martin.user.id, "Logga in igen.");

      const list = (await notes(martin)).notifications;
      const byKind = (k: string) => list.filter((n) => n.kind === k && (n.botId === bot.id || k === "connector_auth"));
      expect(byKind("approval")[0]).toMatchObject({ link: { type: "approval", id: card.id }, botName: bot.name, read: false });
      const failed = byKind("run_failed").find((n) => n.link?.id === r2.runId)!;
      expect(failed.link).toEqual({ type: "run", id: r2.runId });
      expect(failed.body).toContain("Ogiltig förfrågan");
      expect(byKind("suggestion")[0]!.link).toEqual({ type: "suggestion", id: s!.id });
      expect(byKind("routine_paused")[0]!.link).toEqual({ type: "routine", id: routine.id });
      expect(byKind("connector_auth").find((n) => n.link?.id === connector.id)).toBeTruthy();
      // run_failed also for each failed routine run.
      expect(byKind("run_failed").length).toBeGreaterThanOrEqual(4);

      const { unreadCount } = await notes(martin);
      expect(unreadCount).toBeGreaterThanOrEqual(before + 7);
      expect((await martin.get("/notifications/unread-count")).body.unreadCount).toBe(unreadCount);
      // The last notification event can arrive after the HTTP reads above.
      await ws.waitFor((e) => e.type === "notification.created" && e.unreadCount === unreadCount);
      const created = ws.ofType("notification.created");
      expect(created.some((e) => e.notification.kind === "approval" && e.notification.link?.id === card.id)).toBe(true);
      expect(created.at(-1)!.unreadCount).toBe(unreadCount);

      // Mark one, then all, read.
      const one = await martin.post("/notifications/read", { ids: [byKind("approval")[0]!.id] });
      expect(one.body.unreadCount).toBe(unreadCount - 1);
      await ws.waitFor((e) => e.type === "notification.read" && e.unreadCount === unreadCount - 1);
      expect((await notes(martin, "?unread=false")).notifications.map((n) => n.id)).toContain(byKind("approval")[0]!.id);
      expect((await martin.post("/notifications/read", {})).body.unreadCount).toBe(0);
      expect((await notes(martin, "?unread=true")).notifications).toHaveLength(0);
      // Paging.
      const page = await notes(martin, "?limit=2");
      expect(page.notifications).toHaveLength(2);
      // Nobody else sees them.
      expect((await notes(kristoffer)).notifications.some((n) => n.botId === bot.id)).toBe(false);
      await martin.del(`/routines/${routine.id}`);
    } finally {
      ws.close();
    }
  });

  it("a change to the notification settings reaches the person's other sessions, and nobody else", async () => {
    const other = await t.login("Martin"); // a second session (another device)
    const ws = await other.ws();
    const theirs = await kristoffer.ws();
    try {
      const a = await newBot();
      await martin.patch("/notifications/settings", { kinds: { brief: false } });
      await martin.put(`/notifications/settings/bots/${a.id}`, { kinds: { suggestion: false } });
      await ws.waitFor((e) => e.type === "notification_settings.updated" && e.settings.bots.some((x) => x.botId === a.id));
      const events = ws.ofType("notification_settings.updated");
      expect(events).toHaveLength(2);
      expect(events[0]!.settings.kinds.brief).toBe(false);
      expect(events[1]!.settings.bots.find((x) => x.botId === a.id)!.kinds).toEqual({ suggestion: false });
      expect(events[1]!.settings).toEqual((await other.get("/notifications/settings")).body.settings);
      expect(theirs.ofType("notification_settings.updated")).toHaveLength(0);
      await martin.patch("/notifications/settings", { kinds: { brief: true } });
    } finally {
      ws.close();
      theirs.close();
    }
  });

  it("each person chooses what notifies, also per bot; approvals and errors cannot be turned off", async () => {
    const settings = (await martin.get("/notifications/settings")).body.settings as NotificationSettings;
    expect(settings.workHours).toEqual({ days: [1, 2, 3, 4, 5], from: "07:00", to: "19:00" });
    expect(settings.mandatoryKinds.sort()).toEqual([
      "approval",
      "browser_login",
      "budget_reached",
      "proactive_budget",
      "routine_paused",
      "run_failed",
      "trigger_paused",
    ]);
    expect(settings.kinds.suggestion).toBe(true);
    expect(settings.brief).toMatchObject({ time: "07:00" });

    expect((await martin.patch("/notifications/settings", { kinds: { approval: false } })).status).toBe(400);
    expect((await martin.patch("/notifications/settings", { kinds: { run_failed: false } })).status).toBe(400);

    const a = await newBot();
    const b = await newBot();
    expect((await martin.put(`/notifications/settings/bots/${a.id}`, { kinds: { approval: false } })).status).toBe(400);
    const per = (await martin.put(`/notifications/settings/bots/${a.id}`, { kinds: { suggestion: false } })).body.settings as NotificationSettings;
    expect(per.bots.find((x) => x.botId === a.id)!.kinds).toEqual({ suggestion: false });
    expect((await kristoffer.put(`/notifications/settings/bots/${a.id}`, { kinds: {} })).status).toBe(403);

    await scan(martin, a.id, suggest("Förslag från A"), { text: "Klart." });
    await scan(martin, b.id, suggest("Förslag från B"), { text: "Klart." });
    let list = (await notes(martin)).notifications;
    expect(list.some((n) => n.kind === "suggestion" && n.botId === a.id)).toBe(false);
    expect(list.some((n) => n.kind === "suggestion" && n.botId === b.id)).toBe(true);
    // The suggestion itself is still shown – only the notification is off.
    expect((await martin.get(`/bots/${a.id}/suggestions?featured=true`)).body.suggestions).toHaveLength(1);

    // Off for the person: no suggestion notifications at all; approvals still come.
    const off = (await martin.patch("/notifications/settings", { kinds: { suggestion: false } })).body.settings as NotificationSettings;
    expect(off.kinds.suggestion).toBe(false);
    await scan(martin, b.id, suggest("Ett helt annat förslag"), { text: "Klart." });
    list = (await notes(martin)).notifications;
    expect(list.filter((n) => n.kind === "suggestion" && n.botId === b.id)).toHaveLength(1);

    // The bot's own switch (notifications: false) turns off the optional kinds, never approvals.
    await martin.patch("/notifications/settings", { kinds: { suggestion: true } });
    await martin.patch(`/bots/${b.id}`, { notifications: false });
    await scan(martin, b.id, suggest("Tredje förslaget om tidningsbud"), { text: "Klart." });
    t.script.push(toolCall("send_email", { to: "x@example.se", subject: "Hej", body: "Hej" }));
    const r = await martin.send(b.id, "Mejla");
    await martin.waitForRun(r.runId!, ["waiting_approval"]);
    list = (await notes(martin)).notifications;
    expect(list.filter((n) => n.kind === "suggestion" && n.botId === b.id)).toHaveLength(1);
    expect(list.some((n) => n.kind === "approval" && n.botId === b.id)).toBe(true);
    await martin.post(`/runs/${r.runId}/stop`);
    await martin.waitForRun(r.runId!);
  });
});

describe("quiet hours (P-10)", () => {
  it("outside working hours notifications and suggestions are held, and delivered when they start", async () => {
    const bot = await newBot();
    const ws = await martin.ws();
    try {
      await martin.post("/notifications/read", {});
      clock.set("2026-03-23T19:30:00Z"); // Monday 20.30 in Stockholm
      await scan(martin, bot.id, suggest("Kvällsförslag om prenumeranter"), { text: "Klart." });
      t.script.push(toolCall("send_email", { to: "x@example.se", subject: "Hej", body: "Hej" }));
      const r = await martin.send(bot.id, "Mejla");
      await martin.waitForRun(r.runId!, ["waiting_approval"]);

      const [s] = (await martin.get(`/bots/${bot.id}/suggestions`)).body.suggestions as Suggestion[];
      expect(s).toMatchObject({ featured: true, delivered: false });
      const inInbox = async () =>
        (await martin.get("/inbox")).body.items.some(
          (i: { kind: string; suggestion?: Suggestion }) => i.kind === "suggestion" && i.suggestion!.id === s!.id,
        );
      expect(await inInbox()).toBe(false);
      // An approval card expires: its notification is never held (it would expire before the morning).
      const early = (await notes(martin)).notifications.filter((n) => n.botId === bot.id);
      expect(early.map((n) => n.kind)).toEqual(["approval"]);
      expect(early[0]!.deliveredAt).toBe("2026-03-23T19:30:00.000Z");
      expect(ws.ofType("notification.created").filter((e) => e.notification.botId === bot.id).map((e) => e.notification.kind)).toEqual([
        "approval",
      ]);

      // Still quiet in the night; at 07.00 the next working day the rest arrives.
      clock.set("2026-03-24T05:30:00Z");
      await t.hub.ctx.proactive.tick();
      expect((await notes(martin)).unreadCount).toBe(1);
      clock.set("2026-03-24T06:00:30Z");
      await t.hub.ctx.proactive.tick();
      const list = (await notes(martin)).notifications.filter((n) => n.botId === bot.id);
      expect(list.map((n) => n.kind).sort()).toEqual(["approval", "suggestion"]);
      expect(list.find((n) => n.kind === "suggestion")!.deliveredAt).toBe("2026-03-24T06:00:30.000Z");
      expect(await inInbox()).toBe(true);
      await ws.waitFor((e) => e.type === "notification.created" && e.notification.botId === bot.id && e.notification.kind === "suggestion");
      await martin.post(`/runs/${r.runId}/stop`);
      await martin.waitForRun(r.runId!);
    } finally {
      ws.close();
    }
  });

  it("the person's own working hours count", async () => {
    const res = await martin.patch("/notifications/settings", { workHours: { days: [1, 2, 3, 4, 5, 6, 7], from: "06:00", to: "22:00" } });
    expect(res.body.settings.workHours).toEqual({ days: [1, 2, 3, 4, 5, 6, 7], from: "06:00", to: "22:00" });
    expect((await martin.patch("/notifications/settings", { workHours: { days: [1], from: "18:00", to: "08:00" } })).status).toBe(400);
    const bot = await newBot();
    clock.set("2026-03-28T19:30:00Z"); // Saturday 20.30
    await scan(martin, bot.id, suggest("Lördagsförslag om helgbilagan"), { text: "Klart." });
    expect(((await martin.get(`/bots/${bot.id}/suggestions`)).body.suggestions as Suggestion[])[0]!.delivered).toBe(true);
    await martin.patch("/notifications/settings", { workHours: { days: [1, 2, 3, 4, 5], from: "07:00", to: "19:00" } });
  });

  it("an urgent suggestion goes through outside working hours – only with the owner's rule", async () => {
    clock.set("2026-03-23T21:00:00Z"); // Monday 22.00
    const plain = await newBot();
    await scan(martin, plain.id, suggest("Brådskande sak utan regel", { urgent: true }), { text: "Klart." });
    const [p] = (await martin.get(`/bots/${plain.id}/suggestions`)).body.suggestions as Suggestion[];
    expect(p).toMatchObject({ urgent: false, delivered: false });
    expect(t.script.requests[0]![0]!.content).toContain("Markera ingenting som brådskande");

    const ruled = await newBot();
    const rule = "Brådskande är bara när en stor annonsör säger upp sitt avtal.";
    expect((await martin.patch(`/bots/${ruled.id}/scan`, { urgentRule: rule })).body.scan.urgentRule).toBe(rule);
    t.script.reset();
    await scan(martin, ruled.id, suggest("Stor annonsör säger upp avtalet", { urgent: true, urgentReason: "En stor annonsör säger upp" }), {
      text: "Klart.",
    });
    expect(t.script.requests[0]![0]!.content).toContain(rule);
    const [u] = (await martin.get(`/bots/${ruled.id}/suggestions`)).body.suggestions as Suggestion[];
    expect(u).toMatchObject({ urgent: true, urgentReason: "En stor annonsör säger upp", delivered: true });
    const list = (await notes(martin)).notifications;
    const n = list.find((x) => x.link?.id === u!.id)!;
    expect(n).toMatchObject({ kind: "suggestion", urgent: true });
    expect(n.title).toContain("Brådskande");
    expect(list.some((x) => x.link?.id === p!.id)).toBe(false);
    // A non-urgent one from the same bot still waits.
    t.script.reset();
    await scan(martin, ruled.id, suggest("Vanligt kvällsförslag om bilagor"), { text: "Klart." });
    const v = ((await martin.get(`/bots/${ruled.id}/suggestions`)).body.suggestions as Suggestion[]).find((x) => !x.urgent)!;
    expect(v.delivered).toBe(false);
  });
});

describe("the morning brief (P-08)", () => {
  const db = () => t.hub.ctx.db;

  async function clean(userId: string) {
    await db()
      .update(approvals)
      .set({ status: "cancelled" })
      .where(and(eq(approvals.ownerId, userId), eq(approvals.status, "pending")));
    await db().delete(routines).where(eq(routines.ownerId, userId));
    await db().update(bots).set({ isPrimary: false }).where(eq(bots.ownerId, userId));
  }

  async function briefDone(c: Client, id: string): Promise<Brief> {
    return waitFor(async () => ((await c.get("/briefs")).body.briefs as Brief[]).find((b) => b.id === id && b.status === "done"));
  }

  it("the main bot writes it on Lätt from what happened since the last one; the cost counts on the proactive budget", async () => {
    clock.set(new Date());
    const k = kristoffer.user.id;
    await clean(k);
    await kristoffer.patch("/notifications/settings", { workHours: { days: [1, 2, 3, 4, 5, 6, 7], from: "00:00", to: "23:59" } });
    await db()
      .update(users)
      .set({ briefLastAt: new Date(Date.now() - 1000) })
      .where(eq(users.id, k));
    const primary = await newBot(kristoffer, { name: `Huvud ${Date.now().toString(36)}`, isPrimary: true });
    const worker = await newBot(kristoffer, { name: `Arbetare ${Date.now().toString(36)}` });

    t.script.push({ text: "Klart med uppgiften." });
    await kristoffer.waitForRun((await kristoffer.send(worker.id, "Gör uppgiften")).runId!);
    t.script.push({ error: new ProviderError("http", "Trasigt anrop", "", 400) });
    await kristoffer.waitForRun((await kristoffer.send(worker.id, "Gör nästa")).runId!);
    const routine = (
      await kristoffer.post(`/bots/${worker.id}/routines`, {
        name: "Kvällskoll",
        task: "kolla läget",
        schedule: { kind: "weekly", days: [1, 2, 3, 4, 5, 6, 7], times: ["23:58"] },
      })
    ).body.routine;
    t.script.push({ text: "Rutinresultat." });
    const rr = (await kristoffer.post(`/routines/${routine.id}/run`)).body.run;
    await waitFor(async () =>
      ((await kristoffer.get(`/routines/${routine.id}/runs`)).body.runs as { id: string; status: string }[]).find(
        (x) => x.id === rr.id && x.status === "completed",
      ),
    );
    await t.hub.ctx.engine.idle();
    await scan(kristoffer, worker.id, suggest("Förslag till briefen"), { text: "Klart." });
    t.script.push(toolCall("send_email", { to: "x@example.se", subject: "Hej", body: "Hej" }));
    const parked = await kristoffer.send(worker.id, "Mejla");
    await kristoffer.waitForRun(parked.runId!, ["waiting_approval"]);

    t.script.reset();
    t.script.push({ text: "God morgon! Det här är din brief." });
    clock.set(new Date());
    const res = await kristoffer.post("/briefs/run");
    expect(res.status).toBe(202);
    expect(res.body.brief).toMatchObject({ kind: "model", botId: primary.id, manual: true });
    const brief = await briefDone(kristoffer, res.body.brief.id);
    expect(brief).toMatchObject({ kind: "model", text: "God morgon! Det här är din brief." });
    expect(brief.costUsd).toBeGreaterThan(0);

    // The data the hub gathered.
    const w = brief.data.bots.find((b) => b.botId === worker.id)!;
    expect(w.completed.map((c) => c.summary)).toContain("Klart med uppgiften.");
    expect(w.failed[0]!.error).toContain("Trasigt anrop");
    expect(w.suggestions.map((s) => s.title)).toEqual(["Förslag till briefen"]);
    expect(w.routineResults[0]).toMatchObject({ name: "Kvällskoll", status: "completed", result: "Rutinresultat." });
    expect(brief.data.openApprovals).toHaveLength(1);
    expect(brief.data.todaysRoutines.map((r) => r.name)).toEqual(["Kvällskoll"]);

    // Written by the main bot on Lätt, without tools, from the data as its turn.
    const run = (await kristoffer.get(`/runs/${brief.runId}`)).body.run;
    expect(run).toMatchObject({ trigger: "brief", tier: "light", tierReason: "light_task", threadId: primary.threadId, briefId: brief.id });
    expect(t.script.offered[0]).toEqual([]);
    expect(t.script.requests[0]![0]!.content).toContain("morgonbrief");
    expect(t.script.requests[0]!.at(-1)!.content).toContain("<underlag>");
    expect(t.script.requests[0]!.at(-1)!.content).toContain("Förslag till briefen");
    // Its own row in the main bot's thread, then the bot's text.
    const msgs = (await kristoffer.get(`/bots/${primary.id}/messages`)).body.messages;
    expect(msgs.some((m: { kind: string; briefId: string | null }) => m.kind === "brief" && m.briefId === brief.id)).toBe(true);
    expect(msgs.some((m: { text: string }) => m.text === "God morgon! Det här är din brief.")).toBe(true);
    // Notified.
    expect((await notes(kristoffer)).notifications.find((n) => n.kind === "brief" && n.link?.id === brief.id)).toBeTruthy();
    // On the main bot's proactive budget.
    const sc = (await kristoffer.get(`/bots/${primary.id}/scan`)).body.scan;
    expect(sc.spentTodayUsd).toBeGreaterThanOrEqual(brief.costUsd);

    // The proactive budget used up: the fixed template instead.
    expect((await kristoffer.patch(`/bots/${primary.id}/scan`, { dailyBudgetUsd: 0.0001 })).status).toBe(200);
    t.script.reset();
    const tpl = await briefDone(kristoffer, (await kristoffer.post("/briefs/run")).body.brief.id);
    expect(tpl.kind).toBe("template");
    expect(t.script.requests).toHaveLength(0);
    await kristoffer.post(`/runs/${parked.runId}/stop`);
    await kristoffer.waitForRun(parked.runId!);
    await kristoffer.del(`/routines/${routine.id}`);
    // Leave nothing open in Kristoffer's inbox for later test files.
    for (const s of w.suggestions) expect((await kristoffer.post(`/suggestions/${s.id}/dismiss`, {})).status).toBe(200);
  });

  it("without a main bot: the fixed template; with nothing to report: a short brief saying so", async () => {
    clock.set(new Date());
    const k = kristoffer.user.id;
    await clean(k);
    const worker = await newBot(kristoffer);
    t.script.push(toolCall("send_email", { to: "x@example.se", subject: "Hej", body: "Hej" }));
    const parked = await kristoffer.send(worker.id, "Mejla");
    await kristoffer.waitForRun(parked.runId!, ["waiting_approval"]);
    const before = t.script.requests.length;
    const tpl = await briefDone(kristoffer, (await kristoffer.post("/briefs/run")).body.brief.id);
    expect(tpl).toMatchObject({ kind: "template", botId: null, messageId: null, runId: null });
    expect(tpl.text).toContain("Väntar på ditt godkännande (1)");
    expect(t.script.requests.length).toBe(before);
    await kristoffer.post(`/runs/${parked.runId}/stop`);
    await kristoffer.waitForRun(parked.runId!);

    // Nothing since the last brief, nothing waiting, no routines today: a short brief, no model call.
    const primary = await newBot(kristoffer, { isPrimary: true });
    const empty = await briefDone(kristoffer, (await kristoffer.post("/briefs/run")).body.brief.id);
    expect(empty).toMatchObject({ kind: "empty", botId: primary.id, runId: null });
    expect(empty.text).toContain("Inget nytt att rapportera");
    expect(t.script.requests.length).toBe(before);
    const msgs = (await kristoffer.get(`/bots/${primary.id}/messages`)).body.messages;
    expect(msgs.some((m: { kind: string; briefId: string | null }) => m.kind === "brief" && m.briefId === empty.id)).toBe(true);
  });

  it("comes at the person's time on working days; time and on/off are the person's choice", async () => {
    const k = kristoffer.user.id;
    await clean(k);
    await db().update(users).set({ briefEnabled: true, briefNextAt: null, briefLastAt: null }).where(eq(users.id, k));
    await kristoffer.patch("/notifications/settings", { workHours: { days: [1, 2, 3, 4, 5], from: "07:00", to: "19:00" } });
    clock.set("2026-03-27T10:00:00Z"); // Friday 11.00
    await t.hub.ctx.briefs.tick();
    const s1 = (await kristoffer.get("/notifications/settings")).body.settings as NotificationSettings;
    expect(s1.brief).toEqual({ enabled: true, time: "07:00", nextBriefAt: "2026-03-30T05:00:00.000Z" }); // Monday 07.00 (summer time)
    const count = async () => (await db().select().from(briefs).where(eq(briefs.userId, k))).length;
    const n0 = await count();

    clock.set("2026-03-30T05:00:30Z");
    await t.hub.ctx.briefs.tick();
    expect(await count()).toBe(n0 + 1);
    const [latest] = (await kristoffer.get("/briefs?limit=1")).body.briefs as Brief[];
    expect(latest!.manual).toBe(false);
    // Once per due time.
    await t.hub.ctx.briefs.tick();
    expect(await count()).toBe(n0 + 1);

    const s2 = (await kristoffer.patch("/notifications/settings", { brief: { time: "08:30" } })).body.settings as NotificationSettings;
    expect(s2.brief.time).toBe("08:30");
    await t.hub.ctx.briefs.tick();
    expect(((await kristoffer.get("/notifications/settings")).body.settings as NotificationSettings).brief.nextBriefAt).toBe(
      "2026-03-30T06:30:00.000Z",
    ); // the same morning, later

    await kristoffer.patch("/notifications/settings", { brief: { enabled: false } });
    clock.set("2026-03-30T06:31:00Z");
    await t.hub.ctx.briefs.tick();
    expect(await count()).toBe(n0 + 1);
    expect(((await kristoffer.get("/notifications/settings")).body.settings as NotificationSettings).brief.nextBriefAt).toBeNull();
    await db().update(users).set({ briefEnabled: false }).where(eq(users.id, k));
  });
});
