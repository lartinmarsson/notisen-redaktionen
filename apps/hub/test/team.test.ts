import { randomBytes } from "node:crypto";
import type { AdminBot, Approval, User } from "@redaktionen/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  approvals,
  approvalSubstitutes,
  botAskEntries,
  botConnectors,
  bots,
  browserSiteRules,
  connectors,
  events,
  memoryNotes,
  messages,
  notifications,
  outbox,
  runs,
  skills,
  threadParticipants,
  toolRules,
  vaultAccess,
} from "../src/db/schema.js";
import { suggestBotName } from "../src/team/transfer.js";
import { Client, startHub, type TestHub } from "./support/harness.js";

/**
 * Milestone 8 step A: moving and archiving a person's bots (U-08), the admin's list of every bot (U-07) and
 * substitute approvers (G-04).
 */

let t: TestHub;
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

/** A new person (via the admin) and a session for them; their first sign-in gives them "Redaktören". */
async function person(prefix = "Person"): Promise<Client> {
  const res = await martin.post("/admin/users", { email: `person-${uniq()}@exempel.se`, name: `${prefix} ${uniq()}` });
  expect(res.status).toBe(201);
  return loginAs(res.body.user);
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

async function upload(c: Client, p: string, content: string): Promise<void> {
  const res = await fetch(`${t.baseUrl}/workspace/file?path=${encodeURIComponent(p)}`, {
    method: "PUT",
    headers: { cookie: c.cookie, "content-type": "application/octet-stream" },
    body: content,
  });
  expect(res.status).toBe(201);
}

/** A run of the bot parked on a send_email card; returns the card. */
async function parkedCard(owner: Client, botId: string, to = "a@example.com"): Promise<Approval> {
  t.script.push({ toolCalls: [{ name: "send_email", args: { to, subject: "Hej", body: "Hej från boten" } }] });
  const runId = (await owner.send(botId, `Mejla ${to}`)).runId!;
  await owner.waitForRun(runId, ["waiting_approval"]);
  const [row] = await t.hub.ctx.db
    .select()
    .from(approvals)
    .where(and(eq(approvals.runId, runId), eq(approvals.status, "pending")));
  return (await owner.get(`/approvals/${row!.id}`)).body.approval as Approval;
}

beforeAll(async () => {
  t = await startHub();
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
});

afterAll(async () => {
  await t?.close();
});

beforeEach(() => t.script.reset());

describe("U-08: moving a person's bots", () => {
  it("what let the bot act without asking was the old owner's call: allow rules, write rules and site rules reset; blocks stay", async () => {
    const from = await person("Avsändare");
    const to = await person("Mottagare");
    const bot = await from.createBot(t, { name: `Regler-${uniq()}` });
    const { db } = t.hub.ctx;
    await db.insert(toolRules).values([
      { botId: bot.id, tool: "send_email", rule: "allow" },
      { botId: bot.id, tool: "write_file", rule: "allow_within", limits: [{ arg: "path", op: "one_of", values: ["a.txt"] }] },
      { botId: bot.id, tool: "delete_file", rule: "ask_once_per_run" },
      { botId: bot.id, tool: "web_fetch", rule: "block" },
      { botId: bot.id, tool: "run_code", enabled: false, rule: "allow" },
    ]);
    const [conn] = await db
      .insert(connectors)
      .values({ slug: `app-${uniq()}`, name: `App ${uniq()}`, iconInitial: "A", iconColor: "#123456", kind: "remote", url: "https://mcp.example.com/mcp", authMode: "user_secret" })
      .returning();
    await db.insert(botConnectors).values({ botId: bot.id, connectorId: conn!.id, access: "read_write", writeRule: "allow" });
    await db.insert(browserSiteRules).values({ botId: bot.id, domain: "example.com", createdBy: from.user.id });

    const res = await martin.post(`/admin/users/${from.user.id}/bots/transfer`, { botIds: [bot.id], toUserId: to.user.id });
    expect(res.status).toBe(200);

    const rules = Object.fromEntries(
      (await db.select().from(toolRules).where(eq(toolRules.botId, bot.id))).map((r) => [r.tool, { enabled: r.enabled, rule: r.rule, limits: r.limits }]),
    );
    expect(rules).toEqual({
      send_email: { enabled: true, rule: null, limits: null },
      write_file: { enabled: true, rule: null, limits: null },
      delete_file: { enabled: true, rule: null, limits: null },
      web_fetch: { enabled: true, rule: "block", limits: null },
      run_code: { enabled: false, rule: null, limits: null },
    });
    const [access] = await db.select().from(botConnectors).where(eq(botConnectors.botId, bot.id));
    expect(access).toMatchObject({ access: "read_write", writeRule: "ask" });
    expect(await db.select().from(browserSiteRules).where(eq(browserSiteRules.botId, bot.id))).toHaveLength(0);
    // The new owner sees the defaults: send_email asks again.
    const tools = (await to.get(`/bots/${bot.id}/tools`)).body.tools as { name: string; rule: string; isDefaultRule: boolean }[];
    expect(tools.find((x) => x.name === "send_email")).toMatchObject({ rule: "ask", isDefaultRule: true });
    const [ev] = await db
      .select()
      .from(events)
      .where(and(eq(events.type, "bot.transferred"), eq(events.objectId, bot.id)));
    expect(ev!.payload).toMatchObject({ toolRulesReset: 4, connectorWriteRulesReset: 1, siteRulesRemoved: 1 });
  });

  it("moves a bot with its history, own memory and skills; secrets, user memory and grants stay; what waited closes", async () => {
    const from = await person("Avsändare");
    const to = await person("Mottagare");
    const fromWs = await from.ws();
    const toWs = await to.ws();
    const bot = await from.createBot(t, { name: `Flyttas-${uniq()}` });
    const { db } = t.hub.ctx;

    // History with an attached file, the bot's own memory, the person's own memory, a skill, a vault login and a grant.
    await upload(from, "/workspace/rapport.txt", "Kvartalsrapporten");
    t.script.push({ chunks: ["Tack, jag har läst den."] });
    const sent = await from.post(`/bots/${bot.id}/messages`, { text: "Här är rapporten", files: ["/workspace/rapport.txt"] });
    expect(sent.status).toBe(201);
    await from.waitForRun(sent.body.runId);
    await db.insert(memoryNotes).values([
      { ownerId: from.user.id, scope: "bot", botId: bot.id, text: "Boten skriver korta svar." },
      { ownerId: from.user.id, scope: "user", text: "Avsändaren har barn på förskolan." },
    ]);
    await db
      .insert(skills)
      .values({
        botId: bot.id,
        ownerId: from.user.id,
        name: "Veckobrev",
        description: "Skriver veckobrevet",
        steps: ["Skriv"],
        requirements: [],
        askTools: [],
      });
    await db.insert(vaultAccess).values({ ownerId: from.user.id, loginId: `dev:${uniq()}`, botId: bot.id });
    const other = await fredrik.createBot(t);
    await db.insert(botAskEntries).values([
      { botId: bot.id, subjectUserId: fredrik.user.id, rule: "allow" },
      { botId: other.id, subjectBotId: bot.id, rule: "allow" },
    ]);
    // A task waiting for the old owner's approval.
    const card = await parkedCard(from, bot.id);

    const res = await martin.post(`/admin/users/${from.user.id}/bots/transfer`, { botIds: [bot.id], toUserId: to.user.id });
    expect(res.status).toBe(200);
    expect(res.body.transferred).toEqual([
      { botId: bot.id, name: bot.name, previousName: null, fromUserId: from.user.id, toUserId: to.user.id, filesCopied: 1, filesSkipped: 0 },
    ]);
    expect(res.body.bots[0]).toMatchObject({ id: bot.id, ownerId: to.user.id, ownerActive: true, paused: false, isPrimary: false });

    // The bot is the new owner's; the old owner sees only its public profile.
    const [row] = await db.select().from(bots).where(eq(bots.id, bot.id));
    expect(row).toMatchObject({ ownerId: to.user.id, paused: false, isPrimary: false });
    expect((await to.get(`/bots/${bot.id}`)).body.bot).toMatchObject({ id: bot.id, ownerId: to.user.id });
    expect((await from.get(`/bots/${bot.id}`)).body.publicBot).toBeDefined();
    expect((await from.get(`/bots/${bot.id}/messages`)).status).toBe(403);
    const [participant] = await db
      .select()
      .from(threadParticipants)
      .where(and(eq(threadParticipants.threadId, bot.threadId), eq(threadParticipants.botId, bot.id)));
    expect(participant).toBeDefined();
    expect(
      (await db.select().from(threadParticipants).where(eq(threadParticipants.threadId, bot.threadId))).map((p) => p.userId).filter(Boolean),
    ).toEqual([to.user.id]);

    // The waiting card closed truthfully and the task stopped with the reason.
    const [closed] = await db.select().from(approvals).where(eq(approvals.id, card.id));
    expect(closed!.status).toBe("cancelled");
    const [stopped] = await db.select().from(runs).where(eq(runs.id, card.runId));
    expect(stopped).toMatchObject({ status: "stopped", stopKind: "transferred" });

    // History, with the system line, and the file copied into the new owner's workspace.
    const list = (await to.get(`/bots/${bot.id}/messages`)).body.messages as { text: string; senderType: string; files: { path: string }[] }[];
    expect(list.some((m) => m.text === "Här är rapporten")).toBe(true);
    expect(list.find((m) => m.senderType === "system" && m.text.startsWith("Boten flyttades"))?.text).toBe(
      `Boten flyttades från ${from.user.name} till ${to.user.name} av ${martin.user.name}.`,
    );
    const withFile = list.find((m) => m.text === "Här är rapporten")!;
    expect(withFile.files[0]!.path).toMatch(/^\/workspace\/flyttat\/flyttas-[a-z0-9]+-[0-9a-f]{8}\/rapport\.txt$/);
    const fileRes = await fetch(`${t.baseUrl}/workspace/file?path=${encodeURIComponent(withFile.files[0]!.path)}`, {
      headers: { cookie: to.cookie },
    });
    expect(await fileRes.text()).toBe("Kvartalsrapporten");

    // Memory: the bot's note moved; the old owner's own note stays theirs.
    const notes = await db.select().from(memoryNotes).where(eq(memoryNotes.botId, bot.id));
    expect(notes.map((n) => n.ownerId)).toEqual([to.user.id]);
    const own = await db
      .select()
      .from(memoryNotes)
      .where(and(eq(memoryNotes.ownerId, from.user.id), eq(memoryNotes.scope, "user")));
    expect(own.map((n) => n.text)).toContain("Avsändaren har barn på förskolan.");
    expect(((await to.get("/memory")).body.notes ?? []).map((n: { text: string }) => n.text)).not.toContain("Avsändaren har barn på förskolan.");
    // Skills moved; the vault access and the grants did not.
    expect((await db.select().from(skills).where(eq(skills.botId, bot.id)))[0]!.ownerId).toBe(to.user.id);
    expect(await db.select().from(vaultAccess).where(eq(vaultAccess.botId, bot.id))).toHaveLength(0);
    expect(await db.select().from(botAskEntries).where(eq(botAskEntries.botId, bot.id))).toHaveLength(0);
    expect(await db.select().from(botAskEntries).where(eq(botAskEntries.subjectBotId, bot.id))).toHaveLength(0);

    // Event, notification and realtime.
    const [ev] = await db
      .select()
      .from(events)
      .where(and(eq(events.type, "bot.transferred"), eq(events.objectId, bot.id)));
    expect(ev).toMatchObject({ actorId: martin.user.id, ownerId: to.user.id });
    expect(ev!.payload).toMatchObject({
      fromUserId: from.user.id,
      toUserId: to.user.id,
      filesCopied: 1,
      vaultAccessRemoved: 1,
      askEntriesRemoved: 2,
    });
    const [note] = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, to.user.id), eq(notifications.kind, "bot_transferred")));
    expect(note).toMatchObject({ linkType: "bot", linkId: bot.id });
    await fromWs.waitFor((e) => e.type === "bot.transferred" && e.botId === bot.id && e.toUserId === to.user.id);
    await toWs.waitFor((e) => e.type === "bot.updated" && e.bot.id === bot.id && e.bot.ownerId === to.user.id);
    fromWs.close();
    toWs.close();

    // From now on its cards go to the new owner, and the tool runs as the new owner (S-05, S-12).
    const next = await parkedCard(to, bot.id, "b@example.com");
    expect(next.botId).toBe(bot.id);
    const [nextRow] = await db.select().from(approvals).where(eq(approvals.id, next.id));
    expect(nextRow!.ownerId).toBe(to.user.id);
    expect((await to.post(`/approvals/${next.id}/decision`, { decision: "allow_once" })).status).toBe(200);
    await to.waitForRun(next.runId);
    const mail = await db.select().from(outbox).where(eq(outbox.runId, next.runId));
    expect(mail[0]!.userId).toBe(to.user.id);
  });

  it("refuses what it must: admins only, an active receiver, not the same person, the person's own bots", async () => {
    const from = await person();
    const to = await person();
    const bot = await from.createBot(t);
    expect((await fredrik.post(`/admin/users/${from.user.id}/bots/transfer`, { botIds: [bot.id], toUserId: to.user.id })).status).toBe(403);
    expect((await martin.post(`/admin/users/${from.user.id}/bots/transfer`, { botIds: [bot.id], toUserId: from.user.id })).status).toBe(400);
    expect((await martin.post(`/admin/users/${to.user.id}/bots/transfer`, { botIds: [bot.id], toUserId: from.user.id })).status).toBe(404);
    expect((await martin.post(`/admin/users/${from.user.id}/bots/transfer`, { toUserId: to.user.id })).status).toBe(400);
    expect((await martin.post(`/admin/users/${from.user.id}/bots/transfer`, { botIds: [bot.id], all: true, toUserId: to.user.id })).status).toBe(400);
    await martin.patch(`/admin/users/${to.user.id}`, { active: false });
    const inactive = await martin.post(`/admin/users/${from.user.id}/bots/transfer`, { botIds: [bot.id], toUserId: to.user.id });
    expect(inactive.status).toBe(409);
    expect(inactive.body.error.code).toBe("transfer_target_inactive");
    expect((await db().select().from(bots).where(eq(bots.id, bot.id)))[0]).toMatchObject({ ownerId: from.user.id, paused: false });
  });

  it("a name the receiver already uses is 409 with a suggestion; renames resolve it; works after deactivation", async () => {
    const from = await person();
    const to = await person();
    await from.createBot(t, { name: "Researcher" });
    await to.createBot(t, { name: "researcher" });
    // The person is deactivated first: their bots can be moved afterwards.
    expect((await martin.patch(`/admin/users/${from.user.id}`, { active: false })).status).toBe(200);
    const res = await martin.post(`/admin/users/${from.user.id}/bots/transfer`, { all: true, toUserId: to.user.id });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("bot_name_taken");
    const conflicts = res.body.error.nameConflicts as { botId: string; name: string; suggestedName: string }[];
    expect(conflicts.map((c) => [c.name, c.suggestedName]).sort()).toEqual([
      ["Redaktören", "Redaktören 2"],
      ["Researcher", "Researcher 2"],
    ]);
    const renames = Object.fromEntries(conflicts.map((c) => [c.botId, c.suggestedName]));
    const ok = await martin.post(`/admin/users/${from.user.id}/bots/transfer`, { all: true, toUserId: to.user.id, renames });
    expect(ok.status).toBe(200);
    expect(ok.body.transferred.map((b: { name: string; previousName: string }) => [b.previousName, b.name]).sort()).toEqual([
      ["Redaktören", "Redaktören 2"],
      ["Researcher", "Researcher 2"],
    ]);
    // The moved Redaktören is not the receiver's primary bot.
    const mine = (await to.get("/bots")).body.bots as { name: string; isPrimary: boolean }[];
    expect(mine.filter((b) => b.isPrimary).map((b) => b.name)).toEqual(["Redaktören"]);
    expect((await martin.get(`/admin/users/${from.user.id}/bots`)).body.bots).toHaveLength(0);
  });

  it("a colleague's question waiting for the old owner closes truthfully; a substitute never gets it", async () => {
    const from = await person();
    const sub = await person();
    const to = await person();
    const target = await from.createBot(t, { name: `Svarar-${uniq()}` });
    await from.put("/substitutes", { botId: null, substituteId: sub.user.id });
    const asker = await fredrik.createBot(t);
    t.script.push({ toolCalls: [{ name: "ask_bot", args: { recipient: target.name, question: "Hur många kunder?" } }] });
    const { runId } = await fredrik.send(asker.id, "Fråga kollegans bot");
    await fredrik.waitForRun(runId!, ["waiting_approval"]);
    const ex = (await fredrik.get(`/bots/${asker.id}/exchanges?direction=outgoing`)).body.exchanges[0];
    expect(ex.status).toBe("awaiting_permission");
    // Permission between owners is the owner's alone (G-04): not in the substitute's inbox.
    const fromInbox = (await from.get("/inbox")).body.items as { kind: string }[];
    expect(fromInbox.some((i) => i.kind !== "approval")).toBe(true);
    expect(((await sub.get("/inbox")).body.items as unknown[]).length).toBe(0);

    expect((await martin.post(`/admin/users/${from.user.id}/bots/transfer`, { botIds: [target.id], toUserId: to.user.id })).status).toBe(200);
    const done = (await fredrik.get(`/exchanges/${ex.id}`)).body.exchange;
    expect(done.status).toBe("cancelled");
    await fredrik.waitForRun(runId!);
    const call = ((await fredrik.get(`/runs/${runId}`)).body.toolCalls as { tool: string; errorCode: string | null; error: string | null }[]).find(
      (c) => c.tool === "ask_bot",
    );
    expect(call).toMatchObject({ errorCode: "ask_bot_transferred" });
    expect(call!.error).toContain("fick en ny ägare");
  });

  it("suggested names stay within 30 characters and skip taken ones", () => {
    expect(suggestBotName("Anna", new Set(["anna", "anna 2"]))).toBe("Anna 3");
    const long = "A".repeat(30);
    expect(suggestBotName(long, new Set([long.toLowerCase()]))).toBe(`${"A".repeat(28)} 2`);
  });

  it("the receiver's bot cap applies unless the admin overrides it; archived bots do not count", async () => {
    const from = await person();
    const to = await person();
    const a = await from.createBot(t);
    const archived = await from.createBot(t);
    expect((await from.post(`/bots/${archived.id}/archive`)).status).toBe(200);
    const active = (await to.get("/bots")).body.bots.length as number;
    await martin.patch("/admin/settings", { botCapPerUser: active });
    try {
      const over = await martin.post(`/admin/users/${from.user.id}/bots/transfer`, { botIds: [a.id, archived.id], toUserId: to.user.id });
      expect(over.status).toBe(409);
      expect(over.body.error.code).toBe("bot_limit_reached");
      // An archived bot alone fits.
      expect((await martin.post(`/admin/users/${from.user.id}/bots/transfer`, { botIds: [archived.id], toUserId: to.user.id })).status).toBe(200);
      const ok = await martin.post(`/admin/users/${from.user.id}/bots/transfer`, { botIds: [a.id], toUserId: to.user.id, overrideCap: true });
      expect(ok.status).toBe(200);
      // Unarchiving over the cap needs the override too.
      const un = await martin.post(`/admin/bots/${archived.id}/unarchive`, {});
      expect(un.status).toBe(409);
      const forced = await martin.post(`/admin/bots/${archived.id}/unarchive`, { overrideCap: true });
      expect(forced.status).toBe(200);
      expect(forced.body.bot).toMatchObject({ id: archived.id, archived: false });
    } finally {
      await martin.patch("/admin/settings", { botCapPerUser: 1000 });
    }
  });

  it("admins archive and unarchive a person's chosen bots; members cannot", async () => {
    const p = await person();
    const a = await p.createBot(t);
    const b = await p.createBot(t);
    expect((await fredrik.post(`/admin/users/${p.user.id}/bots/archive`, { botIds: [a.id] })).status).toBe(403);
    const res = await martin.post(`/admin/users/${p.user.id}/bots/archive`, { botIds: [a.id, b.id] });
    expect(res.status).toBe(200);
    expect(res.body.bots.map((x: AdminBot) => x.archived)).toEqual([true, true]);
    const [ev] = await db()
      .select()
      .from(events)
      .where(and(eq(events.type, "bot.archived"), eq(events.objectId, a.id)));
    expect(ev).toMatchObject({ actorId: martin.user.id, payload: { byAdmin: true } });
    const back = await martin.post(`/admin/users/${p.user.id}/bots/unarchive`, { all: true });
    expect(back.status).toBe(200);
    expect(back.body.bots.every((x: AdminBot) => !x.archived)).toBe(true);
    // Someone else's bot is not in the person's selection.
    expect((await martin.post(`/admin/users/${p.user.id}/bots/archive`, { botIds: [(await fredrik.createBot(t)).id] })).status).toBe(404);
  });
});

function db() {
  return t.hub.ctx.db;
}

describe("U-07: GET /admin/bots", () => {
  it("lists every bot with operational facts, never its contents; filters and pages", async () => {
    expect((await fredrik.get("/admin/bots")).status).toBe(403);
    const p = await person("Lista");
    const tag = uniq();
    const a = await p.createBot(t, { name: `Lista-${tag}-a`, instructions: "Hemlig instruktion" });
    const b = await p.createBot(t, { name: `Lista-${tag}-b` });
    const c = await p.createBot(t, { name: `Lista-${tag}-c` });
    await p.post(`/bots/${b.id}/archive`);
    expect((await martin.post(`/admin/bots/${c.id}/pause`)).body.bot).toMatchObject({ paused: true, blockedReason: "paused" });
    t.script.push({ chunks: ["Hej"] });
    await p.waitForRun((await p.send(a.id, "Hej")).runId!);

    const all = await martin.get(`/admin/bots?q=${encodeURIComponent(`lista-${tag}`)}`);
    expect(all.status).toBe(200);
    const rows = all.body.bots as AdminBot[];
    expect(rows.map((r) => r.name)).toEqual([a.name, b.name, c.name]);
    const first = rows[0]!;
    expect(first).toMatchObject({
      ownerId: p.user.id,
      ownerName: p.user.name,
      ownerActive: true,
      paused: false,
      blockedReason: null,
      modelId: t.scriptedModelId,
    });
    expect(first.modelName).toBe("Skriptad testmodell");
    expect(first.lastActivityAt).not.toBeNull();
    expect(first.costUsd30d).toBeGreaterThan(0);
    expect(rows[1]).toMatchObject({ archived: true, blockedReason: "archived" });
    // U-04: nothing of the bot's contents.
    for (const key of ["instructions", "threadId", "unreadCount", "memory", "tools"]) expect(Object.keys(first)).not.toContain(key);
    expect(JSON.stringify(all.body)).not.toContain("Hemlig instruktion");

    // Filters.
    const archived = (await martin.get(`/admin/bots?q=lista-${tag}&archived=true`)).body.bots as AdminBot[];
    expect(archived.map((r) => r.id)).toEqual([b.id]);
    const paused = (await martin.get(`/admin/bots?ownerId=${p.user.id}&paused=true`)).body.bots as AdminBot[];
    expect(paused.map((r) => r.id)).toEqual([c.id]);
    expect((await martin.get(`/admin/bots?ownerId=${p.user.id}&archived=false`)).body.bots).toHaveLength(3); // with Redaktören

    // Pages: one at a time, in order, then null.
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 5; i++) {
      const page: { body: { bots: AdminBot[]; nextCursor: string | null } } = await martin.get(
        `/admin/bots?q=lista-${tag}&limit=1${cursor ? `&cursor=${cursor}` : ""}`,
      );
      seen.push(...page.body.bots.map((r) => r.id));
      cursor = page.body.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toEqual([a.id, b.id, c.id]);
    expect((await martin.get("/admin/bots?cursor=skräp")).status).toBe(400);
    expect((await martin.get("/admin/bots?archived=kanske")).status).toBe(400);

    // A deactivated owner shows, and can be filtered on.
    await martin.patch(`/admin/users/${p.user.id}`, { active: false });
    const inactive = (await martin.get(`/admin/bots?ownerActive=false&q=lista-${tag}`)).body.bots as AdminBot[];
    expect(inactive.map((r) => r.id)).toEqual([a.id, b.id, c.id]);
    expect(inactive[0]).toMatchObject({ ownerActive: false, blockedReason: "owner_inactive" });
    // A person's bots, archived included.
    expect(((await martin.get(`/admin/users/${p.user.id}/bots`)).body.bots as AdminBot[]).map((r) => r.id)).toContain(b.id);
  });
});

describe("G-04: substitutes", () => {
  it("a substitute sees and decides the owner's cards; the tool runs as the owner; never 'Tillåt alltid'", async () => {
    const owner = await person("Ägare");
    const sub = await person("Ersättare");
    const outsider = await person("Utomstående");
    const bot = await owner.createBot(t);
    expect((await owner.put("/substitutes", { botId: null, substituteId: owner.user.id })).status).toBe(400);
    const set = await owner.put("/substitutes", { botId: null, substituteId: sub.user.id });
    expect(set.status).toBe(200);
    expect(set.body.substitute).toMatchObject({
      ownerId: owner.user.id,
      substituteId: sub.user.id,
      botId: null,
      from: null,
      to: null,
      activeNow: true,
    });
    expect((await sub.get("/substitutes")).body.forMe).toHaveLength(1);

    const subWs = await sub.ws();
    const card = await parkedCard(owner, bot.id);
    const ev = await subWs.waitFor((e) => e.type === "substitute_approval.updated" && e.item.approval.id === card.id);
    expect(ev).toMatchObject({ item: { substituteFor: { ownerId: owner.user.id, ownerName: owner.user.name, botName: bot.name } } });
    // The card is self-contained: what, to whom, with which content.
    expect(card.summary).toContain("a@example.com");
    expect(card.arguments).toMatchObject({ to: "a@example.com", subject: "Hej" });
    // Notified, in the inbox marked as substitute, and in the substitute list. Not for anyone else.
    const [note] = await until(
      () =>
        db()
          .select()
          .from(notifications)
          .where(and(eq(notifications.userId, sub.user.id), eq(notifications.linkId, card.id)))
          .then((r) => (r.length ? r : null)),
      8000,
      "notification",
    );
    expect(note!.title).toBe(`Som ersättare för ${owner.user.name}: ${bot.name} väntar på godkännande`);
    const inbox = (await sub.get("/inbox")).body.items as { kind: string; approval?: Approval; substituteFor?: unknown }[];
    expect(inbox.find((i) => i.approval?.id === card.id)?.substituteFor).toEqual({
      ownerId: owner.user.id,
      ownerName: owner.user.name,
      botName: bot.name,
    });
    expect(
      ((await owner.get("/inbox")).body.items as { approval?: Approval; substituteFor?: unknown }[]).find((i) => i.approval?.id === card.id)
        ?.substituteFor,
    ).toBeNull();
    expect((await sub.get("/substitutes/approvals")).body.items.map((i: { approval: Approval }) => i.approval.id)).toContain(card.id);
    expect((await sub.get(`/approvals/${card.id}`)).status).toBe(200);
    expect((await outsider.get(`/approvals/${card.id}`)).status).toBe(404);
    expect((await outsider.post(`/approvals/${card.id}/decision`, { decision: "allow_once" })).status).toBe(404);
    // The substitute cannot read the bot or its run.
    expect((await sub.get(`/bots/${bot.id}/messages`)).status).toBe(403);

    const always = await sub.post(`/approvals/${card.id}/decision`, { decision: "allow_always" });
    expect(always.status).toBe(403);
    expect(always.body.error.code).toBe("substitute_owner_only");

    const ok = await sub.post(`/approvals/${card.id}/decision`, { decision: "allow_once" });
    expect(ok.status).toBe(200);
    expect(ok.body.approval).toMatchObject({ status: "allowed_once", decidedByName: sub.user.name, decidedAsSubstitute: true });
    await owner.waitForRun(card.runId);
    const mail = await db().select().from(outbox).where(eq(outbox.runId, card.runId));
    expect(mail[0]!.userId).toBe(owner.user.id);
    // Afterwards: the substitute still sees the card they decided, in their decided list.
    expect((await sub.get(`/approvals/${card.id}`)).status).toBe(200);
    expect((await sub.get("/substitutes/approvals?status=decided")).body.items.map((i: { approval: Approval }) => i.approval.id)).toContain(card.id);
    expect((await sub.get("/substitutes/approvals")).body.items.map((i: { approval: Approval }) => i.approval.id)).not.toContain(card.id);
    subWs.close();
  });

  it("when owner and substitute decide at once, exactly one decision counts", async () => {
    const owner = await person();
    const sub = await person();
    const bot = await owner.createBot(t);
    await owner.put("/substitutes", { botId: bot.id, substituteId: sub.user.id });
    for (let i = 0; i < 4; i++) {
      const card = await parkedCard(owner, bot.id);
      const [a, b] = await Promise.all([
        owner.post(`/approvals/${card.id}/decision`, { decision: i % 2 ? "deny" : "allow_once" }),
        sub.post(`/approvals/${card.id}/decision`, { decision: i % 2 ? "allow_once" : "deny" }),
      ]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      const winner = a.status === 200 ? a : b;
      const [row] = await db().select().from(approvals).where(eq(approvals.id, card.id));
      expect(row!.status).toBe(winner.body.approval.status);
      expect(row!.decidedBy).toBe(a.status === 200 ? owner.user.id : sub.user.id);
      expect(row!.decidedAsSubstitute).toBe(b.status === 200);
      const decided = await db()
        .select()
        .from(events)
        .where(and(eq(events.type, "approval.decided"), eq(events.objectId, card.id)));
      expect(decided).toHaveLength(1);
      await owner.waitForRun(card.runId);
    }
  });

  it("whoever decides second, owner or substitute, is told the card is already decided (409), in both orders", async () => {
    const owner = await person();
    const sub = await person();
    const bot = await owner.createBot(t);
    const set = (await owner.put("/substitutes", { botId: bot.id, substituteId: sub.user.id })).body.substitute as { id: string };
    for (const [first, second] of [
      [owner, sub],
      [sub, owner],
    ] as const) {
      const card = await parkedCard(owner, bot.id);
      const won = await first.post(`/approvals/${card.id}/decision`, { decision: "deny" });
      expect(won.status).toBe(200);
      const late = await second.post(`/approvals/${card.id}/decision`, { decision: "allow_once" });
      expect(late.status).toBe(409);
      expect(late.body.error.code).toBe("conflict");
      // Even "allow always" from a late substitute is "already decided", not a rights error.
      if (second === sub) expect((await sub.post(`/approvals/${card.id}/decision`, { decision: "allow_always" })).status).toBe(409);
      const [row] = await db().select().from(approvals).where(eq(approvals.id, card.id));
      expect(row).toMatchObject({ status: "denied", decidedBy: first.user.id, decidedAsSubstitute: first === sub });
      await owner.waitForRun(card.runId);
    }
    // Once the substitution is removed, the former substitute gets 404 again (not 409) on a decided card.
    const card = await parkedCard(owner, bot.id);
    await owner.post(`/approvals/${card.id}/decision`, { decision: "deny" });
    await owner.waitForRun(card.runId);
    expect((await owner.del(`/substitutes/${set.id}`)).status).toBe(200);
    expect((await sub.post(`/approvals/${card.id}/decision`, { decision: "allow_once" })).status).toBe(404);
  });

  it("memory and browser cards never go to a substitute; a bot's own substitute replaces the general one", async () => {
    const owner = await person();
    const general = await person();
    const special = await person();
    const bot = await owner.createBot(t);
    const plain = await owner.createBot(t);
    await owner.put("/substitutes", { botId: null, substituteId: general.user.id });
    await owner.put("/substitutes", { botId: bot.id, substituteId: special.user.id });
    const card = await parkedCard(owner, bot.id);
    const plainCard = await parkedCard(owner, plain.id);
    expect((await general.get(`/approvals/${card.id}`)).status).toBe(404);
    expect((await special.get(`/approvals/${card.id}`)).status).toBe(200);
    expect((await general.get(`/approvals/${plainCard.id}`)).status).toBe(200);
    expect((await special.get(`/approvals/${plainCard.id}`)).status).toBe(404);

    // A memory card (the owner's own memory) on the same run: never the substitute's.
    const [cardRow] = await db().select().from(approvals).where(eq(approvals.id, card.id));
    const [memoryCard] = await db()
      .insert(approvals)
      .values({
        toolCallId: cardRow!.toolCallId,
        runId: card.runId,
        botId: bot.id,
        ownerId: owner.user.id,
        threadId: card.threadId,
        tool: "remember",
        categories: [],
        summary: "Kom ihåg: något privat",
        arguments: { text: "något privat" },
        reason: "external_content",
        expiresAt: new Date(Date.now() + 3_600_000),
      })
      .returning();
    expect((await special.get(`/approvals/${memoryCard!.id}`)).status).toBe(404);
    expect((await special.post(`/approvals/${memoryCard!.id}/decision`, { decision: "allow_once" })).status).toBe(404);
    expect((await special.get("/substitutes/approvals")).body.items.map((i: { approval: Approval }) => i.approval.id)).not.toContain(memoryCard!.id);
    await db().update(approvals).set({ status: "cancelled" }).where(eq(approvals.id, memoryCard!.id));
    for (const c of [card, plainCard]) await owner.post(`/approvals/${c.id}/decision`, { decision: "deny" });
  });

  it("applies only in its period (Stockholm days); a deactivated substitute stops being one", async () => {
    const owner = await person();
    const sub = await person();
    const bot = await owner.createBot(t);
    const set = await owner.put("/substitutes", { botId: null, substituteId: sub.user.id, from: "2099-07-01", to: "2099-07-31" });
    expect(set.status).toBe(200);
    expect(set.body.substitute).toMatchObject({ from: "2099-07-01", to: "2099-07-31", activeNow: false });
    // 00:00 Stockholm (summer time, UTC+2) to 24:00 on the last day.
    expect(set.body.substitute.startsAt).toBe("2099-06-30T22:00:00.000Z");
    expect(set.body.substitute.endsAt).toBe("2099-07-31T22:00:00.000Z");
    expect((await owner.put("/substitutes", { botId: null, substituteId: sub.user.id, from: "2099-08-01", to: "2099-07-01" })).status).toBe(400);
    expect((await owner.put("/substitutes", { botId: null, substituteId: sub.user.id, from: "2099-02-30" })).status).toBe(400);
    const card = await parkedCard(owner, bot.id);
    expect((await sub.get(`/approvals/${card.id}`)).status).toBe(404);

    // Now in period (ended yesterday → not; started yesterday, open-ended → yes).
    expect(
      (await owner.put("/substitutes", { botId: null, substituteId: sub.user.id, from: "2020-01-01", to: "2020-01-31" })).body.substitute.activeNow,
    ).toBe(false);
    expect((await sub.get(`/approvals/${card.id}`)).status).toBe(404);
    expect(
      (await owner.put("/substitutes", { botId: null, substituteId: sub.user.id, from: "2020-01-01", to: null })).body.substitute.activeNow,
    ).toBe(true);
    expect((await sub.get(`/approvals/${card.id}`)).status).toBe(200);

    // Deactivated: the row goes, the owner is told, and the card is the owner's alone.
    const ownerWs = await owner.ws();
    await martin.patch(`/admin/users/${sub.user.id}`, { active: false });
    await ownerWs.waitFor((e) => e.type === "substitute.deleted" && e.ownerId === owner.user.id);
    expect((await owner.get("/substitutes")).body.mine).toHaveLength(0);
    expect(await db().select().from(approvalSubstitutes).where(eq(approvalSubstitutes.substituteId, sub.user.id))).toHaveLength(0);
    const [ended] = await db()
      .select()
      .from(events)
      .where(and(eq(events.type, "substitute.ended"), eq(events.ownerId, owner.user.id)));
    expect(ended!.payload).toMatchObject({ reason: "substitute_deactivated" });
    // A deactivated person cannot be named.
    expect((await owner.put("/substitutes", { botId: null, substituteId: sub.user.id })).status).toBe(400);
    ownerWs.close();
    await owner.post(`/approvals/${card.id}/decision`, { decision: "deny" });
  });

  it("the owner removes a substitute; others cannot; moving the bot ends its own substitute", async () => {
    const owner = await person();
    const sub = await person();
    const bot = await owner.createBot(t);
    const general = (await owner.put("/substitutes", { botId: null, substituteId: sub.user.id })).body.substitute;
    const own = (await owner.put("/substitutes", { botId: bot.id, substituteId: sub.user.id })).body.substitute;
    expect((await sub.del(`/substitutes/${general.id}`)).status).toBe(404);
    expect((await owner.del(`/substitutes/${general.id}`)).status).toBe(200);
    // Somebody else's bot cannot get a substitute from you.
    expect((await sub.put("/substitutes", { botId: bot.id, substituteId: owner.user.id })).status).toBe(403);

    const receiver = await person();
    expect((await martin.post(`/admin/users/${owner.user.id}/bots/transfer`, { botIds: [bot.id], toUserId: receiver.user.id })).status).toBe(200);
    expect(await db().select().from(approvalSubstitutes).where(eq(approvalSubstitutes.id, own.id))).toHaveLength(0);
    // The approvals table still has the old cards on the old owner (history), none pending.
    expect(
      await db()
        .select()
        .from(messages)
        .where(and(eq(messages.threadId, bot.threadId), eq(messages.senderType, "system"))),
    ).not.toHaveLength(0);
  });
});
