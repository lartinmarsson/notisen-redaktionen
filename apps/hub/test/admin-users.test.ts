import { randomBytes } from "node:crypto";
import { type Bot, SLACK_STRANGER_LINE, type ToolCall, type User } from "@redaktionen/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { botBlockReason } from "../src/services/bots.js";
import {
  approvals,
  bots,
  events,
  exchanges,
  routines as routinesTable,
  runs,
  sessions,
  slackConnections,
  slackRequests,
  users,
} from "../src/db/schema.js";
import { type FakeSlack, startFakeSlack } from "../src/slack/fake/server.js";
import { Client, startHub, type TestHub } from "./support/harness.js";

/**
 * M7: admins add, deactivate and reactivate people (/admin/users), and what deactivation does at once.
 */

let t: TestHub;
let fake: FakeSlack;
let martin: Client;
let fredrik: Client;

const uniq = () => randomBytes(4).toString("hex");

async function loginAs(user: { id: string }): Promise<Client> {
  const res = await fetch(`${t.baseUrl}/auth/dev-login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ userId: user.id }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { user: User };
  return new Client(t.baseUrl, res.headers.get("set-cookie")!.split(";")[0]!, body.user);
}

async function newPerson(role: "admin" | "member" = "member") {
  const res = await martin.post("/admin/users", { email: `Person-${uniq()}@Exempel.se`, name: `Person ${uniq()}`, role });
  expect(res.status).toBe(201);
  return res.body.user as { id: string; email: string; name: string; role: string; active: boolean };
}

async function until<T>(fn: () => Promise<T | null | undefined | false>, ms = 8000, what = "condition"): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 30));
  }
}

beforeAll(async () => {
  fake = await startFakeSlack();
  t = await startHub({
    config: {
      slack: { apiBase: fake.apiBase, reconnectBaseMs: 50, reconnectMaxMs: 200, requestTtlMs: 3_600_000, maxRetries: 3, maxRetryAfterMs: 50 },
    } as never,
  });
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
});

afterAll(async () => {
  await t?.close();
  await fake?.close();
});

beforeEach(() => t.script.reset());

describe("/admin/users (M7)", () => {
  it("only admins list and add people; e-mail is unique regardless of case", async () => {
    expect((await fredrik.get("/admin/users")).status).toBe(403);
    expect((await fredrik.post("/admin/users", { email: "x@exempel.se", name: "X" })).status).toBe(403);
    const p = await newPerson();
    expect(p.email).toBe(p.email.toLowerCase());
    expect(p).toMatchObject({ role: "member", active: true });
    const list = (await martin.get("/admin/users")).body.users as { id: string; active: boolean; googleLinked: boolean; botCount: number }[];
    expect(list.find((u) => u.id === p.id)).toMatchObject({ active: true, googleLinked: false, botCount: 0 });
    const dup = await martin.post("/admin/users", { email: p.email.toUpperCase(), name: "Dubblett" });
    expect(dup.status).toBe(409);
    expect((await martin.post("/admin/users", { email: "inte-en-adress", name: "X" })).status).toBe(400);
    const ev = await t.hub.ctx.db
      .select()
      .from(events)
      .where(and(eq(events.type, "user.created"), eq(events.objectId, p.id)));
    expect(ev[0]).toMatchObject({ actorId: martin.user.id, payload: { role: "member", via: "admin" } });
  });

  it("edits name, role and e-mail; a new e-mail unlinks Google", async () => {
    const p = await newPerson();
    await t.hub.ctx.db
      .update(users)
      .set({ googleSub: `sub-${uniq()}` })
      .where(eq(users.id, p.id));
    const res = await martin.patch(`/admin/users/${p.id}`, { name: "Nytt Namn", role: "admin", email: `ny-${uniq()}@exempel.se` });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ name: "Nytt Namn", role: "admin", googleLinked: false });
    expect((await martin.patch(`/admin/users/${p.id}`, { email: martin.user.email })).status).toBe(409);
    expect((await martin.patch(`/admin/users/00000000-0000-0000-0000-000000000000`, { name: "X" })).status).toBe(404);
  });

  it("an admin cannot deactivate or demote themselves, and the last active admin stays", async () => {
    const self = await martin.patch(`/admin/users/${martin.user.id}`, { active: false });
    expect(self.status).toBe(409);
    expect(self.body.error.message).toBe("Du kan inte stänga av dig själv.");
    expect((await martin.patch(`/admin/users/${martin.user.id}`, { role: "member" })).status).toBe(409);
    // Another admin may not remove the last other active admin either.
    const other = await newPerson("admin");
    const otherClient = await loginAs(other);
    const admins = await t.hub.ctx.db.select().from(users).where(eq(users.role, "admin"));
    // Make Martin the only other active admin, then try to deactivate him from the second admin.
    const extra = admins.filter((a) => a.id !== martin.user.id && a.id !== other.id && !a.deactivatedAt);
    for (const a of extra) await t.hub.ctx.db.update(users).set({ role: "member" }).where(eq(users.id, a.id));
    try {
      expect((await otherClient.patch(`/admin/users/${martin.user.id}`, { active: false })).status).toBe(200);
      // Now `other` is the only active admin: Martin is gone, so nobody can deactivate or demote `other`.
      expect((await otherClient.patch(`/admin/users/${other.id}`, { active: false })).status).toBe(409);
    } finally {
      await t.hub.ctx.db.update(users).set({ deactivatedAt: null }).where(eq(users.id, martin.user.id));
      for (const a of extra) await t.hub.ctx.db.update(users).set({ role: "admin" }).where(eq(users.id, a.id));
      await t.hub.ctx.db.update(users).set({ role: "member" }).where(eq(users.id, other.id));
      martin = await t.login("Martin");
    }
  });

  it("deactivation ends sessions and sockets at once, stops running and parked tasks, and the bots take no new work", async () => {
    const p = await newPerson();
    const pc = await loginAs(p);
    const ws = await pc.ws();
    const closed = new Promise<number>((resolve) => ws.socket.once("close", (code) => resolve(code)));
    const busy = await pc.createBot(t, { name: `Upptagen-${uniq()}` });
    const parked = await pc.createBot(t, { name: `Parkerad-${uniq()}` });
    // One task waiting for the owner's approval, one still running.
    t.script.push({ toolCalls: [{ name: "send_email", args: { to: "a@example.com", subject: "Hej", body: "Hej" } }] });
    const parkedRun = (await pc.send(parked.id, "Mejla a@example.com")).runId!;
    await pc.waitForRun(parkedRun, ["waiting_approval"]);
    t.script.push({ chunks: ["Jag tänker"], hang: true });
    const busyRun = (await pc.send(busy.id, "Tänk länge")).runId!;
    await pc.waitForRun(busyRun, ["running"]);

    const res = await martin.patch(`/admin/users/${p.id}`, { active: false });
    expect(res.status).toBe(200);
    // Two bots and the default bot from the first sign-in.
    expect(res.body.user).toMatchObject({ active: false, botCount: 3 });
    expect(res.body.user.deactivatedAt).not.toBeNull();

    // Signed out everywhere.
    expect((await pc.get("/auth/me")).status).toBe(401);
    expect(await closed).toBe(4401);
    expect(await t.hub.ctx.db.select().from(sessions).where(eq(sessions.userId, p.id))).toHaveLength(0);
    // Cannot sign in again, and is not offered by the dev login.
    const devUsers = (await (await fetch(`${t.baseUrl}/auth/dev-users`)).json()) as { users: User[] };
    expect(devUsers.users.map((u) => u.id)).not.toContain(p.id);
    expect(
      (
        await fetch(`${t.baseUrl}/auth/dev-login`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ userId: p.id }),
        })
      ).status,
    ).toBe(404);

    // Both tasks stopped, with the reason.
    for (const id of [parkedRun, busyRun]) {
      const [run] = await t.hub.ctx.db.select().from(runs).where(eq(runs.id, id));
      expect(run).toMatchObject({ status: "stopped", stopKind: "owner_deactivated", statusLine: "Stoppad – ägaren stängdes av" });
    }
    const [bot] = await t.hub.ctx.db.select().from(bots).where(eq(bots.id, busy.id));
    expect(await botBlockReason(t.hub.ctx.db, bot!)).toBe("owner_inactive");

    // Another person's bot asking one of them gets a clear refusal.
    const asker = await martin.createBot(t, { name: `Frågare-${uniq()}` });
    t.script.push({ toolCalls: [{ name: "ask_bot", args: { recipient: busy.name, question: "Hinner du?" } }] }, { text: "Ok." });
    const { runId } = await martin.send(asker.id, "Fråga");
    await martin.waitForRun(runId!);
    const calls = (await martin.get(`/runs/${runId}`)).body.toolCalls as ToolCall[];
    expect(calls.map((c) => c.errorCode)).toEqual(["ask_bot_owner_inactive"]);

    // A routine is kept but skipped with the reason (here run by hand; the schedule does the same).
    await t.hub.ctx.db.update(users).set({ deactivatedAt: null }).where(eq(users.id, p.id));
    const pc2 = await loginAs(p);
    const created = await pc2.post(`/bots/${busy.id}/routines`, {
      name: "Varje dag",
      task: "Gör något",
      schedule: { kind: "weekly", days: [1], times: ["08:00"] },
    });
    expect(created.status).toBe(201);
    await t.hub.ctx.db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, p.id));
    const [routineRow] = await t.hub.ctx.db.select().from(routinesTable).where(eq(routinesTable.id, created.body.routine.id));
    const skipped = await t.hub.ctx.routines.runNow(routineRow!);
    expect(skipped).toMatchObject({ status: "skipped", skipReason: "owner_inactive" });

    const logged = await t.hub.ctx.db
      .select()
      .from(events)
      .where(and(eq(events.type, "user.deactivated"), eq(events.objectId, p.id)));
    expect(logged[0]!.payload).toMatchObject({ sessionsEnded: 1, socketsClosed: 1, bots: 3 });
    expect(logged[0]!.actorId).toBe(martin.user.id);
  });

  it("reactivation lets the person sign in again; their bots work again", async () => {
    const p = await newPerson();
    const pc = await loginAs(p);
    const bot = await pc.createBot(t);
    await martin.patch(`/admin/users/${p.id}`, { active: false });
    expect((await martin.patch(`/admin/users/${p.id}`, { active: true })).body.user).toMatchObject({ active: true, deactivatedAt: null });
    const again = await loginAs(p);
    t.script.push({ text: "Hej igen." });
    const { runId } = await again.send(bot.id, "Hej");
    expect((await again.waitForRun(runId!)).status).toBe("completed");
    const types = (await t.hub.ctx.db.select({ type: events.type }).from(events).where(eq(events.objectId, p.id))).map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(["user.created", "user.deactivated", "user.reactivated"]));
  });

  it("questions and hand-overs waiting for a deactivated person's permission close at once; the asking bot gets a clear result", async () => {
    const p = await newPerson();
    const pc = await loginAs(p);
    const target = await pc.createBot(t, { name: `Mottagaren-${uniq()}` });
    // A hand-over waiting for the same person's permission.
    const sender = await martin.createBot(t, { name: `Lämnaren-${uniq()}` });
    t.script.push({ toolCalls: [{ name: "hand_off", args: { recipient: target.id, summary: "Ta över det här." } }] }, { text: "Lämnat." });
    const handRun = await martin.waitForRun((await martin.send(sender.id, "Lämna över")).runId!);
    const [hand] = await t.hub.ctx.db.select().from(exchanges).where(eq(exchanges.askerBotId, sender.id));
    expect(handRun.status).toBe("completed");
    expect(hand!.status).toBe("awaiting_permission");
    const asker = await martin.createBot(t, { name: `Frågaren-${uniq()}` });
    t.script.push({ toolCalls: [{ name: "ask_bot", args: { recipient: target.id, question: "Hinner du?" } }] }, { text: "Ok, då vet jag." });
    const { runId } = await martin.send(asker.id, "Fråga");
    await martin.waitForRun(runId!, ["waiting_approval"]);
    const [ex] = await t.hub.ctx.db.select().from(exchanges).where(eq(exchanges.askerRunId, runId!));
    expect(ex!.status).toBe("awaiting_permission");

    expect((await martin.patch(`/admin/users/${p.id}`, { active: false })).status).toBe(200);
    // Closed now, not at the deadline, with the reason; the asker's run continued with that result.
    for (const id of [ex!.id, hand!.id]) {
      const view = (await martin.get(`/exchanges/${id}`)).body.exchange;
      expect(view).toMatchObject({
        status: "cancelled",
        errorCode: "ask_bot_owner_inactive",
        statusMessage: "Ägaren är avstängd och kan inte svara.",
      });
    }
    expect((await martin.waitForRun(runId!)).status).toBe("completed");
    const calls = (await martin.get(`/runs/${runId}`)).body.toolCalls as ToolCall[];
    expect(calls[0]).toMatchObject({ tool: "ask_bot", errorCode: "ask_bot_owner_inactive" });
    expect(calls[0]!.error).toContain("Ägaren är avstängd och kan inte svara.");
    const [logged] = await t.hub.ctx.db
      .select()
      .from(events)
      .where(and(eq(events.type, "user.deactivated"), eq(events.objectId, p.id)));
    expect(logged!.payload).toMatchObject({ permissionsClosed: 2 });
  });

  it("an approval card of the person that is still open closes as cancelled with the reason", async () => {
    const p = await newPerson();
    const pc = await loginAs(p);
    const bot = await pc.createBot(t, { name: `Kortet-${uniq()}` });
    t.script.push({ toolCalls: [{ name: "send_email", args: { to: "a@example.com", subject: "Hej", body: "Hej" } }] });
    const runId = (await pc.send(bot.id, "Mejla")).runId!;
    await pc.waitForRun(runId, ["waiting_approval"]);
    const [card] = await t.hub.ctx.db.select().from(approvals).where(eq(approvals.runId, runId));
    expect(card!.status).toBe("pending");
    // A stray open card whose run has already ended (it should not exist, but must not outlive the person either).
    const other = await pc.createBot(t, { name: `Annan-${uniq()}` });
    t.script.push({ text: "Klart." });
    const done = await pc.waitForRun((await pc.send(other.id, "Hej")).runId!);
    expect((await t.hub.ctx.db.select().from(approvals).where(eq(approvals.id, card!.id)))[0]!.status).toBe("pending");
    const [stray] = await t.hub.ctx.db
      .insert(approvals)
      .values({
        runId: done.id,
        botId: other.id,
        ownerId: p.id,
        threadId: done.threadId,
        toolCallId: card!.toolCallId,
        tool: "send_email",
        categories: [],
        summary: "x",
        arguments: {},
        expiresAt: new Date(Date.now() + 3_600_000),
      })
      .returning();
    await martin.patch(`/admin/users/${p.id}`, { active: false });
    const [strayAfter] = await t.hub.ctx.db.select().from(approvals).where(eq(approvals.id, stray!.id));
    expect(strayAfter).toMatchObject({ status: "cancelled", resolutionNote: "Stängdes utan beslut eftersom ägaren är avstängd." });
    const [after] = await t.hub.ctx.db.select().from(approvals).where(eq(approvals.id, card!.id));
    // Closed by the stop of the run (the stop closes its cards), never left pending.
    expect(after).toMatchObject({ status: "cancelled", resolutionNote: "Uppdraget avslutades innan beslut." });
    expect(
      await t.hub.ctx.db
        .select()
        .from(approvals)
        .where(and(eq(approvals.ownerId, p.id), eq(approvals.status, "pending"))),
    ).toHaveLength(0);
  });

  it("a deactivated person is hidden from the people list, colleagues' bots, the team directory and ask-access lists; history keeps the name", async () => {
    const p = await newPerson();
    const pc = await loginAs(p);
    const theirs = await pc.createBot(t, { name: `Doldis-${uniq()}` });
    const mine = await martin.createBot(t, { name: `Listan-${uniq()}` });
    const entry = await martin.post(`/bots/${mine.id}/ask-access/entries`, { subject: { type: "user", userId: p.id }, rule: "allow" });
    expect(entry.status).toBe(201);
    const botEntry = await martin.post(`/bots/${mine.id}/ask-access/entries`, { subject: { type: "bot", botId: theirs.id }, rule: "allow" });
    expect(botEntry.status).toBe(201);
    const [mineRow] = await t.hub.ctx.db.select().from(bots).where(eq(bots.id, mine.id));

    await martin.patch(`/admin/users/${p.id}`, { active: false });
    expect(((await fredrik.get("/users")).body.users as User[]).map((u) => u.id)).not.toContain(p.id);
    expect(((await fredrik.get("/bots/colleagues")).body.bots as { id: string }[]).map((b) => b.id)).not.toContain(theirs.id);
    expect(await t.hub.ctx.exchanges.directoryText(mineRow!)).not.toContain(theirs.name);
    const access = (await martin.get(`/bots/${mine.id}/ask-access`)).body.access as { entries: { subjectName: string }[] };
    expect(access.entries.map((e) => e.subjectName)).not.toContain(p.name);
    expect(access.entries.map((e) => e.subjectName)).not.toContain(theirs.name);
    const refused = await martin.post(`/bots/${mine.id}/ask-access/entries`, { subject: { type: "user", userId: p.id }, rule: "allow" });
    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toContain("avstängd");
    // Admins still see the person; their bot's public profile (history links) still has the owner's name.
    expect(((await martin.get("/admin/users")).body.users as { id: string; active: boolean }[]).find((u) => u.id === p.id)).toMatchObject({
      active: false,
    });
    expect((await fredrik.get(`/bots/${theirs.id}`)).body.publicBot).toMatchObject({ name: theirs.name, ownerName: p.name });

    // Back again: everything shows as before (the entries were kept).
    await martin.patch(`/admin/users/${p.id}`, { active: true });
    expect(((await fredrik.get("/users")).body.users as User[]).map((u) => u.id)).toContain(p.id);
    expect(((await fredrik.get("/bots/colleagues")).body.bots as { id: string }[]).map((b) => b.id)).toContain(theirs.id);
    expect(((await martin.get(`/bots/${mine.id}/ask-access`)).body.access.entries as unknown[]).length).toBe(2);
  });

  it("a deactivated person's Slack connections stop and show off; reactivation starts them again", async () => {
    const p = await newPerson();
    const pc = await loginAs(p);
    const bot: Bot = await pc.createBot(t, { name: `Slackbot-${uniq()}` });
    const app = (await (
      await fetch(`${fake.url}/_fake/apps`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "S" }) })
    ).json()) as { appToken: string; botToken: string };
    expect((await pc.put(`/bots/${bot.id}/slack`, { appToken: app.appToken, botToken: app.botToken })).status).toBe(200);
    await until(async () => (await pc.get(`/bots/${bot.id}/slack`)).body.connection?.status === "connected", 8000, "connected");

    await martin.patch(`/admin/users/${p.id}`, { active: false });
    const [off] = await t.hub.ctx.db.select().from(slackConnections).where(eq(slackConnections.botId, bot.id));
    expect(off).toMatchObject({ enabled: true, status: "off", statusReason: "Ägaren är avstängd i Redaktionen." });
    // It stays off (no reconnect from a running transport).
    await new Promise((r) => setTimeout(r, 300));
    expect((await t.hub.ctx.db.select().from(slackConnections).where(eq(slackConnections.botId, bot.id)))[0]!.status).toBe("off");

    await martin.patch(`/admin/users/${p.id}`, { active: true });
    await until(
      async () => (await t.hub.ctx.db.select().from(slackConnections).where(eq(slackConnections.botId, bot.id)))[0]!.status === "connected",
      8000,
      "reconnected",
    );
    expect((await (await loginAs(p)).del(`/bots/${bot.id}/slack`)).status).toBe(204);
  });

  it("colleagues' Slack questions waiting for a deactivated person close at once; a deactivated colleague is a stranger in Slack", async () => {
    const ctl = async <T = any>(method: string, path: string, body?: unknown): Promise<T> =>
      (await (
        await fetch(`${fake.url}${path}`, {
          method,
          headers: body !== undefined ? { "content-type": "application/json" } : {},
          body: body !== undefined ? JSON.stringify(body) : undefined,
        })
      ).json()) as T;
    const p = await newPerson();
    const pc = await loginAs(p);
    const bot: Bot = await pc.createBot(t, { name: `Frågbar-${uniq()}` });
    const app = await ctl<{ appToken: string; botToken: string; botUserId: string }>("POST", "/_fake/apps", { name: "Frågbar" });
    expect((await pc.put(`/bots/${bot.id}/slack`, { appToken: app.appToken, botToken: app.botToken })).status).toBe(200);
    await until(async () => (await pc.get(`/bots/${bot.id}/slack`)).body.connection?.status === "connected", 8000, "connected");
    // A colleague, known to the hub by their Slack member id.
    const q = await newPerson();
    const qSlack = (await ctl<{ id: string }>("POST", "/_fake/users", { name: "Kollega", email: `k-${uniq()}@example.invalid` })).id;
    await t.hub.ctx.db.update(users).set({ slackMemberId: qSlack }).where(eq(users.id, q.id));
    const channel = (await ctl<{ id: string }>("POST", "/_fake/channels", { name: `kanal-${uniq()}`, members: [qSlack, app.botUserId] })).id;
    const say = async (text: string, threadTs?: string) => {
      const r = await ctl<{ ts: string }>("POST", "/_fake/messages", { user: qSlack, channel, text, threadTs });
      await new Promise((res) => setTimeout(res, 80));
      await t.hub.ctx.slack.idle();
      return r.ts;
    };
    const ts = await say(`<@${app.botUserId}> får jag fråga en sak?`);
    const [req] = await until(async () => {
      const rows = await t.hub.ctx.db.select().from(slackRequests).where(eq(slackRequests.botId, bot.id));
      return rows.length ? rows : null;
    });
    expect(req!.status).toBe("pending");

    await martin.patch(`/admin/users/${p.id}`, { active: false });
    const [closed] = await t.hub.ctx.db.select().from(slackRequests).where(eq(slackRequests.id, req!.id));
    expect(closed!.status).toBe("cancelled");
    const thread = (await ctl<{ messages: { text: string; user: string }[] }>("GET", `/_fake/messages?channel=${channel}&threadTs=${ts}`)).messages;
    expect(thread.some((m) => m.user === app.botUserId && m.text.includes("är avstängd i Redaktionen och kan inte svara"))).toBe(true);

    // Back, and now the colleague is deactivated: in Slack they are no longer a person in Redaktionen.
    await martin.patch(`/admin/users/${p.id}`, { active: true });
    await until(
      async () => (await t.hub.ctx.db.select().from(slackConnections).where(eq(slackConnections.botId, bot.id)))[0]!.status === "connected",
    );
    await martin.patch(`/admin/users/${q.id}`, { active: false });
    const ts2 = await say(`<@${app.botUserId}> hallå?`);
    const replies = (await ctl<{ messages: { text: string; user: string }[] }>("GET", `/_fake/messages?channel=${channel}&threadTs=${ts2}`)).messages;
    expect(replies.filter((m) => m.user === app.botUserId).map((m) => m.text)).toEqual([SLACK_STRANGER_LINE]);
    expect((await (await loginAs(p)).del(`/bots/${bot.id}/slack`)).status).toBe(204);
  });
});
