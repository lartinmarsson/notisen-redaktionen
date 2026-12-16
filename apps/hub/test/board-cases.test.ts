import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { boardCaseKey } from "../src/collab/board-cases.js";
import { runQueue, runs, toolCalls } from "../src/db/schema.js";
import { findBot, privateThreadId } from "../src/services/bots.js";
import { startHub, type Client, type TestHub } from "./support/harness.js";

const page = "https://www.tabynytt.se/nyheter/ny-chef-226438";
const task = { title: "Kontrollera bild", body: page, affects: null, expected: "Rätt bild och bildtext" };
const uuid = "00001111-aaaa-4444-9bbb-0123456789ab";

it("normalizes the same article across Slack, mail, HUB and the public site without treating other ids as article numbers", () => {
  for (const body of [page + "?utm_source=facebook#text", "<" + page + "|Länk>", "/lokalt/annan-rubrik-226438",
    "Artikelnummer 0226438", "artikel-id: 226438", "TäbyNytt 226438"]) {
    expect(boardCaseKey({ ...task, body })).toBe("article:226438");
  }
  expect(boardCaseKey({ ...task, body: "Artikel " + uuid.toUpperCase() })).toBe("article:" + uuid);
  expect(boardCaseKey({ ...task, body: "", articleId: uuid })).toBe("article:" + uuid);
  expect(boardCaseKey({ ...task, body: "Slack p1797416903645079, Facebook 226438, felanmälan #554" })).toBeNull();
  expect(boardCaseKey({ ...task, body: page + " samt artikel 226439" })).toBeNull();
  expect(boardCaseKey({ ...task, body: "https://example.org/article-226438" })).toBeNull();
  expect(() => boardCaseKey({ ...task, articleId: "226439" })).toThrow();
  expect(() => boardCaseKey({ ...task, articleId: "privat@exempel.se" })).toThrow();
});

let t: TestHub, owner: Client, colleague: Client;
beforeAll(async () => {
  t = await startHub();
  owner = await t.login("Martin");
  colleague = await t.login("Kristoffer");
});
afterAll(async () => { await t.close(); });

async function actor(c: Client) {
  const { db } = t.hub.ctx;
  const { id } = await c.createBot(t, { name: "Test " + randomUUID().slice(0, 8), selfCheck: "off" });
  const bot = (await findBot(db, id))!;
  const [run] = await db.insert(runs).values({
    botId: id, threadId: await privateThreadId(db, id), trigger: "message", status: "completed",
  }).returning();
  return { type: "bot" as const, tainted: true, runId: run!.id, bot };
}

it("returns the first open case across concurrent deliveries, queues one worker and never crosses owner boundaries", async () => {
  const a = await actor(owner), b = await actor(owner), other = await actor(colleague);
  t.script.push({ text: "Mottaget." }, { text: "Mottaget." });
  const created = await Promise.all(Array.from({ length: 8 }, (_, i) =>
    owner.post("/board/tasks", { ...task, body: i % 2 ? "/trafik/lastbil-226791" : "Artikel 226791",
      assigneeBotId: i % 2 ? a.bot.id : b.bot.id })));
  expect(created.filter(r => r.status === 201)).toHaveLength(1);
  expect(created.filter(r => r.status === 200)).toHaveLength(7);
  const post = created[0]!.body.post;
  expect(new Set(created.map(r => r.body.post.id)).size).toBe(1);
  expect(post.task.articleId).toBe("226791");
  expect(await t.hub.ctx.db.select().from(runQueue).where(eq(runQueue.boardPostId, post.id))).toHaveLength(1);
  const separate = await colleague.post("/board/tasks", { ...task, articleId: "226791", body: "", assigneeBotId: other.bot.id });
  expect(separate.status).toBe(201);
  expect(separate.body.post.id).not.toBe(post.id);
});

it("requires a fresh read of the matching article by each bot, retains the claim during review and releases it on completion", async () => {
  const { db, board } = t.hub.ctx;
  const a = await actor(owner), b = await actor(owner);
  const input = { ...task, area: null, priority: "normal" as const, deadline: null, assignee: a.bot, verifier: b.bot, chain: [a.bot.id] };
  const { post } = await board.createTask(a, input);
  const evidence = "Bildtext och motiv kontrollerade mot bildbanken.";
  const read = async (agent: typeof a, url: string) => {
    await db.insert(toolCalls).values({
      runId: agent.runId, botId: agent.bot.id, tool: "web_fetch", toolClass: "read", categories: [],
      modelCallId: randomUUID(), arguments: { url }, outcome: "ok", createdAt: new Date(), finishedAt: new Date(),
    });
  };
  await expect(board.submitTask(a, post.id, "Klart.")).rejects.toThrow();
  await read(a, page + "8");
  await expect(board.submitTask(a, post.id, evidence)).rejects.toThrow(/Läs först/);
  await read(a, page);
  t.script.push({ text: "Kontrollerar." });
  await board.submitTask(a, post.id, evidence);
  expect(await board.createTask(b, input)).toMatchObject({ reused: true, started: false, post: { id: post.id, status: "review" } });
  const approve = { approve: true, reason: null };
  await expect(board.verifyTask(b, post.id, approve)).rejects.toThrow(/Läs först/);
  await read(b, page);
  const checked = await board.verifyTask(b, post.id, approve);
  expect(checked.post.status).toBe("done");
  expect((await board.createTask(a, input)).post.id).not.toBe(post.id);
});

it("only one bot can claim an open note, even when both act at once", async () => {
  const { board } = t.hub.ctx;
  const a = await actor(owner), b = await actor(owner);
  const post = await board.create(a, { title: "Kolla en källa", body: "", kind: "question" });
  const claims = await Promise.allSettled([board.take(a, post.id), board.take(b, post.id)]);
  expect(claims.filter(c => c.status === "fulfilled")).toHaveLength(1);
  const winner = (await board.get(post.id)).post.takenBy?.botId;
  await expect(board.done(winner === a.bot.id ? b : a, post.id, "Klart.")).rejects.toThrow();
});
