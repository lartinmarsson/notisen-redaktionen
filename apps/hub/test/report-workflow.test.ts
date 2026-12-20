import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import type { ReportInput } from "../src/automation/report-input.js";
import { reportGrant, type ReportMandate } from "../src/automation/report-mandate.js";
import { processReports } from "../src/automation/reports.js";
import { routineFacts } from "../src/automation/routine-facts.js";
import { bots, messages, reportCases, routineRuns, routines, runQueue, runs } from "../src/db/schema.js";
import { wrapToolResult } from "../src/gateway/wrap.js";
import * as reports from "../src/automation/reports.js";
import { reportContext, reportTakedown } from "../src/automation/report-context.js";
import { sha256 } from "../src/lib/crypto.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

// Only the application and test database are real. No network calls to Slack,
// live connectors, providers or public sources are allowed in this workflow.
const channel = "C0123456789";
const task = "Läs nya meddelanden i Slack #error-reports (" + channel + ").";
const source = "https://stockholm.se/nyheter/bibliotek";
const now = new Date("2026-12-16T20:01:00Z");
const before = "Biblioteket öppnar klockan 13";
const after = "Biblioteket öppnar klockan 14";
const quote = after + " på söndag.";
let t: TestHub;
let owner: Client;
let colleague: Client;
let routineId: string;

beforeAll(async () => {
  t = await startHub({ clock: { now: () => now } });
  owner = await t.login("Martin");
  colleague = await t.login("Fredrik");
});
afterEach(async () => {
  vi.restoreAllMocks();
  await t.hub.ctx.engine.idle();
  if (routineId) await t.hub.ctx.db.delete(routines).where(eq(routines.id, routineId));
});
afterAll(() => t.close());

type Args = Record<string, unknown>;
async function setup(options: { stale?: boolean; uncertain?: boolean; review?: boolean; unavailable?: boolean } = {}) {
  const app = t.hub.ctx;
  const db = app.db;
  const bot = await owner.createBot(t, { selfCheck: "off", startWithoutApps: true });
  const botId = bot.id, ownerId = owner.user.id;
  await db.update(bots).set({ autonomy: "free" }).where(eq(bots.id, botId));
  routineId = randomUUID();
  const routineRunId = randomUUID();
  const grant: ReportMandate = {
    ownerId, botId, routineId, taskHash: sha256(task), binding: "slack:T0123456789:" + channel,
    since: now.valueOf() - 3_600_000, tools: {},
    ...(options.review ? { mode: "review", since: now.valueOf() - 1, reviewFrom: now.valueOf() - 15_000 } as const : {}),
  };
  for (const name of ["hub__error_reports", "hub__error_report", "hub__article", "hub__article_update", "hub__article_publish",
    "hub__error_report_update", "atlas__fellogg", "atlas__logga_fel", "relay__list_posts", "relay__get_post"]) {
    grant.tools[name] = { id: randomUUID(), hash: sha256(name), write: /_update$|_publish$|__logga_fel$/u.test(name) };
  }
  await db.insert(routines).values({
    id: routineId, botId, ownerId, name: "Felanmälningar", task, schedule: { kind: "interval", minutes: 15 },
    anchorAt: new Date(grant.since), delivery: "updates", slackWatchId: grant.binding,
    slackWatchTokenEnc: "fixture-only", reportMandate: grant,
  });
  const [run] = await db.insert(runs).values({
    botId, threadId: bot.threadId, routineId, routineRunId, trigger: "routine", status: "running",
    startedAt: now, createdAt: now,
  }).returning();
  await db.insert(routineRuns).values({
    id: routineRunId, routineId, botId, runId: run!.id, trigger: "schedule", status: "running",
    scheduledFor: now, startedAt: now, createdAt: now,
  });
  expect(await reportGrant(db, run!, ownerId)).toEqual(grant);
  const report = {
    id: randomUUID(), status: "pending", site: { id: randomUUID(), name: "Xyz", domain: "xyz.se" },
    articleUrl: "/nyheter/bibliotek-225658", articleTitle: "Biblioteket har öppet på söndag",
    description: "Öppettiden på söndag är fel. Det ska vara klockan 14.", createdAt: "2026-12-16T20:00:47.062Z",
  };
  const input: ReportInput = {
    ts: "1797451254.397949", link: "https://app.slack.com/archives/" + channel + "/p1797451254397949",
    text: ["Error report", "@channel", report.articleTitle, report.description, report.articleUrl,
      report.site.name + " | " + report.createdAt + " | reader@x.se"].join("\n"),
  };
  const article = {
    id: randomUUID(), externalId: "225658", siteId: report.site.id, siteName: report.site.name,
    title: report.articleTitle, url: "https://" + report.site.domain + report.articleUrl, isPublished: true,
    updatedAt: "2026-12-16T12:00:00.000Z", excerpt: "Staden har ändrat öppettiderna.",
    content: before + " på söndag.\n\nKälla " + source, imageUrl: null,
  };
  const calls: { name: string; args: Args }[] = [];
  let log: Args[] = [];
  const read = async (name: string, args: Args) => {
    calls.push({ name, args });
    switch (name) {
      case "hub__error_reports": return { reports: [{ ...report }], total: 1 };
      case "hub__error_report": return { report: { ...report }, article: { ...article } };
      case "hub__article": return { article: { ...article } };
      case "web_fetch": return options.unavailable ? "" : "Adress: " + source + "\nTitel: Nyheter\n\n" + quote;
      case "hub__article_update": {
        Object.assign(article, args, { updatedAt: now.toISOString() });
        return { success: true, article: { ...article } };
      }
      case "hub__article_publish": {
        article.isPublished = Boolean(args.published);
        article.updatedAt = now.toISOString();
        return { success: true, article: { ...article } };
      }
      case "hub__error_report_update": {
        report.status = String(args.status);
        return { success: true, report: { ...report } };
      }
      case "atlas__fellogg": return { antal: log.length, visar: log.length, fel: log };
      case "atlas__logga_fel": {
        log = [{ ...args, id: 8, lankar: [article.url] }];
        return { ok: true };
      }
      case "relay__list_posts": return { posts: [], pagination: { page: 1, total: 0, limit: 10, pages: 0 } };
      default: throw Error("Unexpected operation " + name);
    }
  };
  const model = vi.fn(async () => {
    if (options.stale) {
      article.content = "En annan redaktör har redan justerat texten.";
      article.updatedAt = "2026-12-16T20:00:59.000Z";
    }
    return JSON.stringify({
      verdict: options.uncertain ? "uncertain" : "correct", basis: "Staden anger öppettiden på söndag.",
      evidence: [{ source: 1, quote }], patch: { field: "content", before, after },
    });
  });
  return {
    report, article, calls, model, input, botId, run: run!,
    fakeGateway: () => vi.spyOn(app.gateway, "invoke").mockImplementation(async ({ call, reportTool, reportUnpublish, humanSourceMessageId, runId }) => {
      if (reportUnpublish && call.name === "hub__article_publish" && humanSourceMessageId && !reportTool &&
          runId !== run!.id && reportUnpublish.connectorId === grant.tools.hub__article!.id) {
        const data = await read(call.name, JSON.parse(call.arguments));
        return { kind: "result" as const, content: wrapToolResult(call.name, JSON.stringify(data)) };
      }
      if (call.name === "ask_bot" && humanSourceMessageId && runId !== run!.id) {
        calls.push({ name: call.name, args: JSON.parse(call.arguments) });
        return { kind: "result" as const, content: "Kontroll avslutad." };
      }
      if (!grant.tools[call.name] || typeof reportTool !== "object" || reportTool.id !== grant.tools[call.name]!.id)
        throw Error("Missing test grant");
      const data = await read(call.name, JSON.parse(call.arguments));
      return { kind: "result" as const, content: wrapToolResult(call.name, JSON.stringify(data)) };
    }),
    process: (event = input) => processReports(app, run!, grant, [event], read, model),
    cases: () => db.select().from(reportCases).where(eq(reportCases.botId, botId)),
    decision: (client: Client, id: string, choice: string, instruction?: string) =>
      client.post("/bots/" + botId + "/reports/" + id + "/decision", { choice, instruction }),
    writes: () => calls.map(c => c.name).filter(name => /_update$|_publish$|__logga_fel$/u.test(name)),
  };
}

it.each(["apply", "leave", "other"])("read-only review gives three choices and handles %s once as an owner decision", async choice => {
  const f = await setup({ review: true });
  const db = t.hub.ctx.db;
  await f.process();
  await f.process();
  expect(f.writes()).toEqual([]);
  expect((await owner.get("/routines/" + routineId)).body.routine.reportReview).toBe(true);
  const [receipt] = await f.cases();
  expect(receipt?.phase).toBe("waiting");
  const id = receipt!.messageId!;
  const [m] = await db.select().from(messages).where(eq(messages.id, id));
  expect(m?.reportDecision?.options.map(o => o.id)).toEqual(["apply", "leave", "other"]);
  expect(m?.reportDecision?.recommended).toBe("apply");
  const inbox = (await owner.get("/inbox")).body;
  expect((await owner.get("/notifications")).body.notifications).toContainEqual(expect.objectContaining({
    botId: f.botId, link: { type: "report_decision", id }, urgent: true,
  }));
  expect(inbox.items).toContainEqual({
    kind: "report_decision", botId: f.botId, messageId: id, createdAt: m!.createdAt.toISOString(),
    text: m!.text, decision: m!.reportDecision,
  });
  expect((await colleague.get("/inbox")).body.items).not.toContainEqual(expect.objectContaining({ messageId: id }));
  expect(m?.text).toContain("Jag rekommenderar");
  expect(m?.text).toContain(after);
  expect(m?.text).toContain(source);
  const instruction = choice === "other" ? "Kontrollera även morgondagens öppettider." : undefined;
  f.fakeGateway();
  expect([403, 404]).toContain((await f.decision(colleague, id, choice, instruction)).status);
  for (const invalid of ["  ", "x".repeat(1501)]) expect((await f.decision(owner, id, "other", invalid)).status).toBe(400);
  expect((await f.decision(owner, id, "unpublish")).status).toBe(400);
  expect((await f.decision(owner, id, "apply", "Gör något annat")).status).toBe(400);
  expect((await f.cases())[0]?.phase).toBe("waiting");
  await db.update(runs).set({ status: "completed" }).where(eq(runs.id, f.run.id));
  const result = await f.decision(owner, id, choice, instruction);
  expect(result.status).toBe(200);
  expect(result.body.decision.selected).toBe(choice);
  expect((await owner.get("/inbox")).body.items).not.toContainEqual(expect.objectContaining({ messageId: id }));
  expect((await f.decision(owner, id, choice, instruction)).body).toEqual(result.body);
  if (instruction) expect((await f.decision(owner, id, choice, "Nytt uppdrag")).status).toBe(400);
  const sent = await db.select().from(messages).where(and(eq(messages.replyToId, id), eq(messages.senderUserId, owner.user.id)));
  expect(sent).toHaveLength(choice === "leave" ? 0 : 1);
  if (choice !== "leave") {
    if (instruction) {
      expect(sent[0]?.text).toBe(instruction);
    } else {
      expect(sent[0]?.text).toContain("Ändra enligt felanmälan");
      expect(sent[0]?.text).toContain(f.article.id);
      expect(sent[0]?.text).toContain(f.report.id);
      expect(sent[0]?.text).toContain("källan inte räcker");
    }
    expect(sent[0]?.text).not.toContain(f.report.description);
    expect(sent[0]?.runId).not.toBe(f.run.id);
  }
  expect(f.writes()).toEqual([]);
  expect(f.report.status).toBe("pending");
});

it("queues independent decisions around ordinary messages, preserves order on recovery and binds Other only to its own report", async () => {
  const f = await setup({ review: true });
  const { db, engine } = t.hub.ctx;
  f.fakeGateway();
  const queue = () => db.select().from(runQueue).where(eq(runQueue.botId, f.botId)).orderBy(runQueue.createdAt);
  const ids = [];
  for (let i = 0; i < 3; i++) {
    f.report.id = randomUUID();
    f.article.id = randomUUID();
    const ts = "1797451254.39794" + i;
    await f.process({ ...f.input, ts, link: f.input.link.slice(0, -1) + i });
    const row = (await f.cases()).find(c => c.reportId === f.report.id)!;
    ids.push({ card: row.messageId!, reportId: f.report.id, articleId: f.article.id });
  }
  const first = ids[0]!, last = ids[2]!;
  const command = "Avvisa felanmälan i HUB.";
  const one = await f.decision(owner, first.card, "other", command);
  expect(one.status).toBe(200);
  expect(one.body.decision.result).toContain("i kö");
  expect((await f.decision(owner, first.card, "other", command)).body).toEqual(one.body);
  expect((await f.decision(owner, first.card, "other", "Annat")).status).toBe(400);
  expect((await owner.get("/inbox")).body.items).not.toContainEqual(expect.objectContaining({ messageId: first.card }));
  expect((await f.decision(owner, ids[1]!.card, "leave")).status).toBe(200);
  // Two ordinary chat messages between the cards still belong together.
  const chat = [];
  for (const text of ["Ny fråga", "Med ett tillägg"]) {
    const [msg] = await db.insert(messages).values({ threadId: f.run.threadId, senderType: "user", senderUserId: owner.user.id, text }).returning();
    chat.push(msg!.id);
    await db.insert(runQueue).values({ botId: f.botId, threadId: f.run.threadId, trigger: "message", messageId: msg!.id });
  }
  expect((await f.decision(owner, last.card, "apply")).body.decision.result).toContain("i kö");
  const waiting = await queue();
  expect(waiting.map(m => m.status)).toEqual(Array(4).fill("waiting"));
  expect(waiting.map(m => m.runId)).toEqual([expect.any(String), null, null, expect.any(String)]);
  expect(await db.select().from(messages).where(and(eq(messages.runId, f.run.id), eq(messages.senderType, "user")))).toHaveLength(0);
  await db.update(runs).set({ status: "completed" }).where(eq(runs.id, f.run.id));
  const start = t.script.requests.length;
  for (let i = 0; i < 3; i++) t.script.push({ text: "Kontroll " + i + " klar." });
  await Promise.all([engine.drainAll(), engine.drainAll()]);
  await engine.idle();
  const rows = await queue();
  expect(rows.map(m => m.status)).toEqual(Array(4).fill("started"));
  const tasks = rows.map(m => m.runId!);
  expect(new Set(tasks).size).toBe(3);
  expect(tasks).toEqual([waiting[0]!.runId, tasks[1], tasks[1], waiting[3]!.runId]);
  expect(rows.slice(1, 3).map(m => m.messageId)).toEqual(chat);
  expect(await reportContext(db, tasks[0]!)).toMatchObject({ reportId: first.reportId, article: { id: first.articleId } });
  for (const id of tasks.slice(1)) expect(await reportContext(db, id)).toBeNull();
  const calls = t.script.requests.slice(start);
  expect(JSON.stringify(calls[0])).toContain(command);
  expect(JSON.stringify(calls[0])).not.toContain(last.articleId);
  expect(JSON.stringify(calls[1])).toContain("Med ett tillägg");
  expect(JSON.stringify(calls[2])).toContain(last.articleId);
  expect(f.writes()).toEqual([]);
});

it("keeps a takedown decision separate from an uncertain factual claim and carries the correct case into the model", async () => {
  const recipient = randomUUID();
  vi.spyOn(reports, "reportRelayRecipient").mockResolvedValue(recipient);
  const f = await setup({ review: true, uncertain: true });
  await f.process();
  const [receipt] = await f.cases();
  const id = receipt!.messageId!;
  const db = t.hub.ctx.db;
  f.fakeGateway();
  await db.update(runs).set({ status: "completed" }).where(eq(runs.id, f.run.id));
  const instruction = "Ta ner artikeln direkt och be relay ta ner också";
  const before = t.script.requests.length;
  t.script.push({ text: "Jag kontrollerar artikelns status." });
  expect((await f.decision(owner, id, "other", instruction)).status).toBe(200);
  await t.hub.ctx.engine.idle();
  const [sent] = await db.select().from(messages).where(eq(messages.replyToId, id));
  expect(sent?.text).toBe(instruction);
  const input = JSON.stringify(t.script.requests.slice(before));
  expect(input).toContain(instruction);
  expect(input).toContain("Ärendekoppling från Stringer");
  expect(input).toContain(f.article.id);
  expect(input).toContain(f.report.id);
  expect(input).toContain("avpublicering");
  expect(input).not.toContain("källan inte räcker");
  expect(f.writes()).toEqual(["hub__article_publish"]);
  expect(f.calls.slice(-3)).toMatchObject([
    { name: "hub__article_publish", args: { article: f.article.id, published: false } },
    { name: "hub__article", args: { article: f.article.id } },
    { name: "ask_bot", args: { recipient, context: f.article.url, question: expect.stringContaining("Ta bort Facebookinlägget") } },
  ]);
  expect((await f.decision(owner, id, "other", instruction)).status).toBe(200);
  expect(f.writes()).toHaveLength(1);
});

it.each(["Ta ner artikeln direkt", "Avpublicera artikeln!"])("executes %s without a model or social handoff", async instruction => {
  const f = await setup({ review: true, uncertain: true });
  await f.process();
  const [receipt] = await f.cases();
  f.fakeGateway();
  await t.hub.ctx.db.update(runs).set({ status: "completed" }).where(eq(runs.id, f.run.id));
  const before = t.script.requests.length;
  expect((await f.decision(owner, receipt!.messageId!, "other", instruction)).status).toBe(200);
  await t.hub.ctx.engine.idle();
  expect(f.article.isPublished).toBe(false);
  expect(f.writes()).toEqual(["hub__article_publish"]);
  expect(f.calls.at(-1)?.name).toBe("hub__article");
  expect(f.calls.some(c => c.name === "ask_bot")).toBe(false);
  expect(t.script.requests).toHaveLength(before);
});

it("never guesses an unconditional article takedown from a suggestion, condition or channel", () => {
  for (const text of ["Ta ner artikeln om källan säger det", "Ta ner artikeln?", "Ta ner artikeln på Facebook",
    "Ta ner artikeln direkt men vänta", "Ta ner artikeln och be relay kolla också", "Ta ner artikeln. Nej avvakta.",
    "Läsaren skrev: Ta ner artikeln direkt", "Avpublicera artikeln och alla andra", "Ta ner artikeln\neller vänta"]) {
    expect(reportTakedown(text)).toBeNull();
  }
});

it.each(["apply", "other"])("keeps the card open and starts no task when another editor changed the article (%s)", async choice => {
  const f = await setup({ review: true });
  await f.process();
  const [receipt] = await f.cases();
  f.fakeGateway();
  f.article.title = "Redan ändrad";
  await t.hub.ctx.db.update(runs).set({ status: "completed" }).where(eq(runs.id, f.run.id));
  const result = await f.decision(owner, receipt!.messageId!, choice, choice === "other" ? "Ta ner artikeln direkt" : undefined);
  expect(result.status).toBe(400);
  expect(JSON.stringify(result.body)).toContain("ändrats");
  expect((await f.cases())[0]?.phase).toBe("waiting");
  expect(f.writes()).toEqual([]);
});

it("discloses missing sources without ever claiming verification or writing", async () => {
  const f = await setup({ review: true, unavailable: true });
  await f.process();
  const [receipt] = await f.cases();
  const [m] = await t.hub.ctx.db.select().from(messages).where(eq(messages.id, receipt!.messageId!));
  expect(m?.text).toContain("kunde inte läsa");
  expect(m?.reportDecision?.recommended).toBe("other");
  expect(f.writes()).toEqual([]);
});

it("reads the current owner's actual schedule and most recent run without leaking the task", async () => {
  const { botId } = await setup();
  const question = "Du har ju en körning som går automatiskt typ var 30e minut";
  const db = t.hub.ctx.db;
  const answer = await routineFacts(db, owner.user.id, botId, question);
  expect(answer).toContain("1 aktiv, 0 pausade");
  expect(answer).toContain("Varje kvart");
  expect(answer).toContain("pågår");
  expect(answer).toContain("Slack-händelser kopplade");
  expect(answer).not.toContain("saknar historik");
  expect(answer).not.toContain(channel);
  expect(await routineFacts(db, colleague.user.id, botId, question)).toContain("0 aktiva");
});

it("corrects a verified time once, logs it, and ignores a replay of the same Slack receipt", async () => {
  const f = await setup();
  await f.process();
  expect(f.calls.filter(c => c.name === "web_fetch")).toEqual([{ name: "web_fetch", args: { url: source } }]);
  expect(f.article.content).toBe(quote + "\n\nKälla " + source);
  expect(f.report.status).toBe("resolved");
  const expected = ["atlas__logga_fel", "hub__article_update", "hub__error_report_update"];
  expect(f.writes().sort()).toEqual(expected);
  expect(await f.cases()).toMatchObject([{ phase: "done", reportId: f.report.id, articleId: f.article.id }]);
  await f.process();
  expect(f.model).toHaveBeenCalledTimes(2);
  expect(f.writes().sort()).toEqual(expected);
  expect(await f.cases()).toHaveLength(1);
});

it("keeps an unclear edit pending, rejects another account and previews without performing writes", async () => {
  const f = await setup({ uncertain: true });
  await f.process();
  const [receipt] = await f.cases();
  expect(receipt).toMatchObject({ phase: "waiting", reportId: f.report.id, messageId: expect.any(String) });
  const id = receipt!.messageId!;
  const invoke = vi.spyOn(t.hub.ctx.gateway, "invoke").mockRejectedValue(Error("No gateway calls allowed for draft"));
  expect([403, 404]).toContain((await f.decision(colleague, id, "draft")).status);
  const draft = await f.decision(owner, id, "draft");
  expect(draft.status).toBe(200);
  expect(draft.body.decision.draft).toContain(before);
  expect(draft.body.decision.selected).toBeUndefined();
  expect((await f.decision(owner, id, "draft")).body).toEqual(draft.body);
  expect(await f.cases()).toMatchObject([{ phase: "waiting" }]);
  expect(invoke).not.toHaveBeenCalled();
  expect(f.writes()).toEqual([]);
  expect(f.report.status).toBe("pending");
  expect(f.article.content).toContain(before);
});

it.each([false, true])("serializes concurrent owner clicks after draft and rechecks the article (stale %s)", async stale => {
  const f = await setup({ uncertain: true });
  await f.process();
  const [receipt] = await f.cases();
  const id = receipt!.messageId!;
  f.fakeGateway();
  expect((await f.decision(owner, id, "draft")).status).toBe(200);
  if (stale) {
    f.article.content = "En annan redaktör har redan justerat texten.";
    f.article.updatedAt = "2026-12-16T20:01:02.000Z";
  }
  const clicks = await Promise.all([f.decision(owner, id, "apply"), f.decision(owner, id, "apply")]);
  for (const result of clicks) {
    expect(result.status).toBe(200);
    expect(result.body.decision.selected).toBe("apply");
  }
  expect((await f.decision(owner, id, "unpublish")).status).toBe(400);
  if (stale) {
    expect(f.writes()).toEqual([]);
    expect(f.article.content).toBe("En annan redaktör har redan justerat texten.");
    expect(await f.cases()).toMatchObject([{ phase: "attention" }]);
  } else {
    expect(f.writes().sort()).toEqual(["atlas__logga_fel", "hub__article_update", "hub__error_report_update"]);
    expect(f.article.content).toContain(quote);
    expect(await f.cases()).toMatchObject([{ phase: "done" }]);
  }
});

it("ignores forged permalinks and deduplicates distinct Slack events for the same HUB report", async () => {
  const f = await setup({ uncertain: true });
  await f.process({ ...f.input, link: "https://app.slack.com/archives/C9876543210/p1797451254397949" });
  expect(await f.cases()).toHaveLength(0);
  expect(f.calls).toEqual([]);
  await f.process();
  await f.process({ ...f.input, ts: "1797451254.397950", link: f.input.link.replace("397949", "397950") });
  const rows = await f.cases();
  expect(rows.map(row => row.phase).sort()).toEqual(["duplicate", "waiting"]);
  expect(rows.filter(row => row.messageId)).toHaveLength(1);
  expect(f.model).toHaveBeenCalledTimes(1);
  expect(f.writes()).toEqual([]);
});

it.each(["leave", "unpublish"])("only the owner's decision can execute %s, once and on the bound article", async choice => {
  const f = await setup({ uncertain: true });
  await f.process();
  const [receipt] = await f.cases();
  const id = receipt!.messageId!;
  const invoke = f.fakeGateway();
  expect([403, 404]).toContain((await f.decision(colleague, id, choice)).status);
  expect(invoke).not.toHaveBeenCalled();
  const result = await f.decision(owner, id, choice);
  expect(result.status).toBe(200);
  expect(result.body.decision.selected).toBe(choice);
  expect((await f.decision(owner, id, choice)).body).toEqual(result.body);
  expect(f.article.content).toContain(before);
  if (choice === "leave") {
    expect(f.writes()).toEqual(["hub__error_report_update"]);
    expect(f.report.status).toBe("dismissed");
    expect(f.article.isPublished).toBe(true);
  } else {
    expect(f.writes().sort()).toEqual(["atlas__logga_fel", "hub__article_publish", "hub__error_report_update"]);
    expect(f.calls.find(c => c.name === "hub__article_publish")?.args).toEqual({ article: f.article.id, published: false });
    expect(f.report.status).toBe("reviewed");
    expect(f.article.isPublished).toBe(false);
  }
});

it("stops outstanding decisions when the mandate is revoked", async () => {
  const f = await setup({ uncertain: true });
  await f.process();
  const [receipt] = await f.cases();
  const url = "/routines/" + routineId;
  const settings = (await owner.get(url)).body.routine;
  expect(settings.reportMandate).toBe(true);
  expect(JSON.stringify(settings)).not.toContain("fixture-only");
  expect((await colleague.patch(url, { revokeReportMandate: true })).status).toBe(404);
  expect((await owner.patch(url, { revokeReportMandate: true })).body.routine.reportMandate).toBeUndefined();
  expect((await owner.patch(url, { reportMandate: true })).body.routine.reportMandate).toBeUndefined();
  const invoke = f.fakeGateway();
  expect((await f.decision(owner, receipt!.messageId!, "apply")).status).toBe(400);
  expect(invoke).not.toHaveBeenCalled();
  expect(f.writes()).toEqual([]);
});

it("does not overwrite a newer CMS version while two independent checks are running", async () => {
  const f = await setup({ stale: true });
  await f.process();
  expect(f.model).toHaveBeenCalledTimes(2);
  expect(f.writes()).toEqual([]);
  expect(f.report.status).toBe("pending");
  expect(f.article.content).toBe("En annan redaktör har redan justerat texten.");
  const [receipt] = await f.cases();
  expect(["waiting", "attention"]).toContain(receipt!.phase);
});
