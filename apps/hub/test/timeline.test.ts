import {
  ActivityResponseSchema,
  MessagesResponseSchema,
  RunSchema,
  SettingsResponseSchema,
} from "@redaktionen/shared";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { events, messages } from "../src/db/schema.js";
import { privateThreadId } from "../src/services/bots.js";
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

type Page = ReturnType<typeof MessagesResponseSchema.parse>;
const page = async (c: Client, botId: string, query = ""): Promise<Page> => {
  const res = await c.get(`/bots/${botId}/messages${query}`);
  expect(res.status).toBe(200);
  return MessagesResponseSchema.parse(res.body);
};

/** Inserts n user messages that all share one timestamp (with microseconds, like now()). */
async function messagesOnOneTimestamp(botId: string, n: number, at = "2026-01-01 08:00:00.123456+00"): Promise<string[]> {
  const threadId = await privateThreadId(t.hub.ctx.db, botId);
  const texts = Array.from({ length: n }, (_, i) => `m${String(i).padStart(3, "0")}`);
  const rows = await t.hub.ctx.db
    .insert(messages)
    .values(texts.map((text) => ({ threadId, senderType: "user" as const, text, createdAt: sql`${at}::timestamptz` as unknown as Date })))
    .returning({ id: messages.id });
  return rows.map((r) => r.id);
}

/** Thread order (createdAt, id) as the database sees it. */
async function threadOrder(botId: string): Promise<string[]> {
  const threadId = await privateThreadId(t.hub.ctx.db, botId);
  const rows = await t.hub.ctx.db.execute<{ id: string }>(
    sql`select id from messages where thread_id = ${threadId} order by created_at, id`,
  );
  return rows.rows.map((r) => r.id);
}

describe("message history timeline", () => {
  it("a page carries the runs, tool calls and approval cards of its messages", async () => {
    const bot = await martin.createBot(t);
    // Run 1: a tool call, then an answer. Run 2: parks on an approval card.
    t.script.push({ toolCalls: [{ name: "get_current_time", args: {} }] }, { text: "Klockan är mycket." });
    const first = await martin.send(bot.id, "Vad är klockan?");
    await martin.waitForRun(first.runId!);
    t.script.push({ toolCalls: [{ name: "send_email", args: { to: "a@example.com", subject: "Hej", body: "Hej!" } }] });
    const second = await martin.send(bot.id, "Mejla a@example.com");
    await martin.waitForRun(second.runId!, ["waiting_approval"]);

    const p = await page(martin, bot.id);
    expect(p.runs.map((r) => r.id)).toEqual([first.runId, second.runId]);
    expect(p.toolCalls.map((c) => `${c.runId === first.runId ? 1 : 2}:${c.tool}:${c.outcome}`)).toEqual([
      "1:get_current_time:ok",
      "2:send_email:pending_approval",
    ]);
    expect(p.approvals).toHaveLength(1);
    expect(p.approvals[0]).toMatchObject({ runId: second.runId, tool: "send_email", status: "pending" });
    // Same data as the per-run endpoint.
    const detail = (await martin.get(`/runs/${first.runId}`)).body;
    expect(p.toolCalls.filter((c) => c.runId === first.runId)).toEqual(detail.toolCalls);
    expect(p.runs[0]).toEqual(detail.run);

    // Only runs referenced on the page: an older page without run messages carries none.
    const old = await page(martin, bot.id, `?limit=1&before=${first.messageId}`);
    expect(old.messages).toHaveLength(0);
    expect(old).toMatchObject({ runs: [], toolCalls: [], approvals: [], nextBefore: null });

    await martin.post(`/runs/${second.runId}/stop`);
    // Colleagues still cannot read the thread.
    expect((await fredrik.get(`/bots/${bot.id}/messages`)).status).toBe(403);
  });
});

describe("steered messages", () => {
  it("a message handed to an active run is stored as steered and shows so on reload", async () => {
    const bot = await martin.createBot(t);
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const inFirstCall = new Promise<void>((r) => (entered = r));
    t.script.push({ text: "Första." }, { text: "Andra." });
    const orig = t.script.streamTurn.bind(t.script);
    let calls = 0;
    t.script.streamTurn = async (req) => {
      calls += 1;
      if (calls === 1) {
        entered();
        await gate;
      }
      return orig(req);
    };
    const ws = await martin.ws();
    const first = await martin.send(bot.id, "Börja");
    await inFirstCall;
    const second = await martin.send(bot.id, "Och en sak till");
    expect(second.steered).toBe(true);
    const created = await ws.waitFor((e) => e.type === "message.created" && e.message.id === second.messageId);
    expect(created.type === "message.created" && created.message.steered).toBe(true);
    release();
    await martin.waitForRun(first.runId!);
    t.script.streamTurn = orig;
    ws.close();

    const p = await page(martin, bot.id);
    const byId = new Map(p.messages.map((m) => [m.id, m]));
    expect(byId.get(first.messageId)!.steered).toBe(false);
    expect(byId.get(second.messageId)!.steered).toBe(true);
    expect(p.messages.filter((m) => m.senderType === "bot").every((m) => !m.steered)).toBe(true);
  });
});

describe("run updatedAt", () => {
  it("moves forward on every change, in GET /runs/:id and in run.updated", async () => {
    const bot = await martin.createBot(t);
    const ws = await martin.ws();
    t.script.push({ toolCalls: [{ name: "get_current_time", args: {} }] }, { text: "Klart." });
    const { runId } = await martin.send(bot.id, "Hej");
    const run = RunSchema.parse(await martin.waitForRun(runId!));
    expect(Date.parse(run.updatedAt)).toBeGreaterThanOrEqual(Date.parse(run.createdAt));
    await ws.waitFor((e) => e.type === "run.updated" && e.run.id === runId && e.run.status === "completed");
    const updates = ws.ofType("run.updated").filter((e) => e.run.id === runId).map((e) => Date.parse(e.run.updatedAt));
    expect(updates.length).toBeGreaterThan(1);
    // Strictly increasing, even for changes within the same millisecond.
    for (let i = 1; i < updates.length; i++) expect(updates[i]).toBeGreaterThan(updates[i - 1]!);
    expect(updates.at(-1)).toBe(Date.parse(run.updatedAt));
    ws.close();

    // A raw update also bumps it (database trigger), never backwards.
    const before = run.updatedAt;
    await t.hub.ctx.db.execute(sql`update runs set status_line = 'x' where id = ${runId}`);
    await t.hub.ctx.db.execute(sql`update runs set status_line = null where id = ${runId}`);
    const after = (await martin.get(`/runs/${runId}`)).body.run.updatedAt;
    expect(Date.parse(after)).toBeGreaterThanOrEqual(Date.parse(before) + 2);
  });
});

describe("archived in the public profile", () => {
  it("colleagues get archived in GET /bots/:id and bot.public_updated", async () => {
    const bot = await martin.createBot(t);
    expect((await fredrik.get(`/bots/${bot.id}`)).body.publicBot.archived).toBe(false);
    const ws = await fredrik.ws();
    await martin.post(`/bots/${bot.id}/archive`);
    await ws.waitFor((e) => e.type === "bot.public_updated" && e.bot.id === bot.id && e.bot.archived === true);
    expect((await fredrik.get(`/bots/${bot.id}`)).body.publicBot.archived).toBe(true);
    await martin.post(`/bots/${bot.id}/unarchive`);
    await ws.waitFor((e) => e.type === "bot.public_updated" && e.bot.id === bot.id && e.bot.archived === false);
    const listed = (await fredrik.get("/bots/colleagues")).body.bots.find((b: { id: string }) => b.id === bot.id);
    expect(listed.archived).toBe(false);
    ws.close();
  });
});

describe("message paging on a shared timestamp", () => {
  it("before/after walk every message exactly once when all share one timestamp", async () => {
    const bot = await martin.createBot(t);
    await messagesOnOneTimestamp(bot.id, 23);
    const order = await threadOrder(bot.id);
    expect(order).toHaveLength(23);

    // Backwards from the newest.
    const seen: string[] = [];
    let p = await page(martin, bot.id, "?limit=5");
    expect(p.nextAfter).toBeNull();
    seen.unshift(...p.messages.map((m) => m.id));
    while (p.nextBefore) {
      p = await page(martin, bot.id, `?limit=5&before=${p.nextBefore}`);
      seen.unshift(...p.messages.map((m) => m.id));
    }
    expect(seen).toEqual(order);

    // Forwards from the oldest.
    const forward = [order[0]!];
    let q = await page(martin, bot.id, `?limit=4&after=${order[0]}`);
    forward.push(...q.messages.map((m) => m.id));
    while (q.nextAfter) {
      q = await page(martin, bot.id, `?limit=4&after=${q.nextAfter}`);
      forward.push(...q.messages.map((m) => m.id));
    }
    expect(forward).toEqual(order);
    expect(q.nextBefore).not.toBeNull();
  });

  it("rejects more than one cursor and cursors from another thread", async () => {
    const bot = await martin.createBot(t);
    const other = await martin.createBot(t);
    const [id] = await messagesOnOneTimestamp(bot.id, 1);
    const [foreign] = await messagesOnOneTimestamp(other.id, 1);
    expect((await martin.get(`/bots/${bot.id}/messages?before=${id}&after=${id}`)).status).toBe(400);
    expect((await martin.get(`/bots/${bot.id}/messages?around=${foreign}`)).status).toBe(400);
    expect((await martin.get(`/bots/${bot.id}/messages?after=${foreign}`)).status).toBe(400);
  });
});

describe("jump to a message (around)", () => {
  it("returns a window centred on the message with cursors both ways", async () => {
    const bot = await martin.createBot(t);
    await messagesOnOneTimestamp(bot.id, 30);
    const order = await threadOrder(bot.id);
    const target = order[15]!;

    const p = await page(martin, bot.id, `?around=${target}&limit=7`);
    expect(p.messages.map((m) => m.id)).toEqual(order.slice(12, 19));
    expect(p.nextBefore).toBe(order[12]);
    expect(p.nextAfter).toBe(order[18]);

    // Loading older and newer from the window continues seamlessly.
    const older = await page(martin, bot.id, `?before=${p.nextBefore}&limit=3`);
    expect(older.messages.map((m) => m.id)).toEqual(order.slice(9, 12));
    const newer = await page(martin, bot.id, `?after=${p.nextAfter}&limit=20`);
    expect(newer.messages.map((m) => m.id)).toEqual(order.slice(19));
    expect(newer.nextAfter).toBeNull();

    // Near an edge the window fills from the other side.
    const edge = await page(martin, bot.id, `?around=${order[1]}&limit=6`);
    expect(edge.messages.map((m) => m.id)).toEqual(order.slice(0, 6));
    expect(edge.nextBefore).toBeNull();
    expect(edge.nextAfter).toBe(order[5]);
    const end = await page(martin, bot.id, `?around=${order[29]}&limit=4`);
    expect(end.messages.map((m) => m.id)).toEqual(order.slice(26));
    expect(end.nextAfter).toBeNull();
  });

  it("works for a search hit", async () => {
    const bot = await martin.createBot(t);
    for (const text of ["Vädret i Umeå", "Fakturan från tryckeriet", "Lunch på fredag"]) {
      t.script.push({ text: "Noterat." });
      await martin.waitForRun((await martin.send(bot.id, text)).runId!);
    }
    const hit = (await martin.get(`/bots/${bot.id}/messages/search?q=fakturan`)).body.messages[0];
    const p = await page(martin, bot.id, `?around=${hit.id}&limit=3`);
    expect(p.messages.map((m) => m.text)).toEqual(["Noterat.", "Fakturan från tryckeriet", "Noterat."]);
    expect(p.nextBefore).not.toBeNull();
    expect(p.nextAfter).not.toBeNull();
    expect(p.runs).toHaveLength(2);
  });
});

describe("activity log paging", () => {
  async function eventsOnOneTimestamp(botId: string, n: number): Promise<Set<string>> {
    const rows = await t.hub.ctx.db
      .insert(events)
      .values(
        Array.from({ length: n }, (_, i) => ({
          actorType: "system" as const,
          type: "tool.called",
          botId,
          ownerId: martin.user.id,
          payload: { i },
          createdAt: sql`'2026-01-01 08:00:00.123456+00'::timestamptz` as unknown as Date,
        })),
      )
      .returning({ id: events.id });
    return new Set(rows.map((r) => r.id));
  }

  async function walk(c: Client, base: string, limit: number): Promise<string[]> {
    const ids: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 100; i++) {
      const sep = base.includes("?") ? "&" : "?";
      const res = await c.get(`${base}${sep}limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      expect(res.status).toBe(200);
      const body = ActivityResponseSchema.parse(res.body);
      ids.push(...body.events.map((e) => e.id));
      cursor = body.nextCursor;
      if (!cursor) break;
    }
    return ids;
  }

  it("GET /bots/:id/events pages through events sharing a timestamp, none skipped or repeated", async () => {
    const bot = await martin.createBot(t);
    const forced = await eventsOnOneTimestamp(bot.id, 37);
    const all = (await t.hub.ctx.db.select({ id: events.id }).from(events).where(eq(events.botId, bot.id))).map((r) => r.id);
    const ids = await walk(martin, `/bots/${bot.id}/events`, 5);
    expect(ids).toHaveLength(all.length);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(ids)).toEqual(new Set(all));
    expect(ids.filter((id) => forced.has(id))).toHaveLength(37);
  });

  it("GET /admin/events pages with the same cursor; before=<timestamp> still works", async () => {
    const bot = await martin.createBot(t);
    const forced = await eventsOnOneTimestamp(bot.id, 12);
    const ids = await walk(martin, `/admin/events?botId=${bot.id}`, 4);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.filter((id) => forced.has(id))).toHaveLength(12);

    const legacy = ActivityResponseSchema.parse(
      (await martin.get(`/admin/events?botId=${bot.id}&before=2026-01-01T09:00:00.000Z&limit=200`)).body,
    );
    expect(new Set(legacy.events.map((e) => e.id))).toEqual(forced);
    // The newest-first order is stable: (createdAt desc, id desc).
    const sorted = [...legacy.events].sort((a, b) => (a.id < b.id ? 1 : -1));
    expect(legacy.events.map((e) => e.id)).toEqual(sorted.map((e) => e.id));

    expect((await martin.get(`/admin/events?cursor=bm9wZQ`)).status).toBe(400);
    expect((await fredrik.get(`/bots/${bot.id}/events`)).status).toBe(403);
  });
});

describe("auth mode", () => {
  it("GET /settings includes authMode", async () => {
    const res = SettingsResponseSchema.parse((await fredrik.get("/settings")).body);
    expect(res.authMode).toBe("dev");
    expect((await martin.get("/admin/settings")).body.authMode).toBe("dev");
  });
});
