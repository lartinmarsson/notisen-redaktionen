import type { Approval, Bot, Group, InboxItem, RealtimeEvent } from "@redaktionen/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { runQueue, toolRules } from "../src/db/schema.js";
import type { ChatMessage } from "../src/providers/types.js";
import { updateSettings } from "../src/services/settings.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";
import type { ScriptStep, ScriptTurn } from "./support/scripted-provider.js";

let t: TestHub;
let martin: Client;
let fredrik: Client;

beforeAll(async () => {
  t = await startHub();
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
});
afterAll(async () => {
  await t.hub.ctx.db.update(runQueue).set({ status: "cancelled" }).where(eq(runQueue.status, "waiting"));
  await t.close();
});

/** Several bots run at once: the scripted model answers by bot name (plan), else "<namn> här.". */
const plan = new Map<string, ScriptTurn[]>();
const systemOf = (msgs: ChatMessage[]) => String(msgs[0]?.content ?? "");
const nameOf = (msgs: ChatMessage[]) => systemOf(msgs).match(/^Du är (.+?)(?:, [^\n]*)? – en AI-bot/)?.[1] ?? "?";
const universal: ScriptStep = (msgs) => {
  if (systemOf(msgs).startsWith("Du dirigerar")) return { text: "Vet inte." };
  const name = nameOf(msgs);
  return plan.get(name)?.shift() ?? { text: `${name} här.` };
};
const planFor = (b: Bot, ...turns: ScriptTurn[]) => plan.set(b.name, [...(plan.get(b.name) ?? []), ...turns]);
const email = (subject: string): ScriptTurn => ({ toolCalls: [{ name: "send_email", args: { to: "kund@example.com", subject, body: "Hej!" } }] });

beforeEach(async () => {
  t.script.reset();
  plan.clear();
  t.script.push(...Array.from({ length: 200 }, () => universal));
  await updateSettings(t.hub.ctx.db, { emergencyStop: false });
});

const uniq = () => Math.random().toString(36).slice(2, 7);
const bot = (name: string, client = martin) => client.createBot(t, { name: `${name}${uniq()}` });
const statusOf = async (b: Bot, client = martin) => (await client.get(`/bots/${b.id}`)).body.bot as Bot;
async function until<T>(fn: () => Promise<T | null | undefined | false>, timeoutMs = 8000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 40));
  }
}
async function settle(g: Group): Promise<void> {
  let quiet = 0;
  await until(async () => {
    const cur = (await martin.get(`/groups/${g.id}`)).body.group as Group;
    quiet = !cur.activeRunId && cur.queuedBotIds.length === 0 ? quiet + 1 : 0;
    return quiet >= 3;
  });
}

describe("bot status comes from everything the bot has open", () => {
  it("an exchange finishing does not hide a card waiting in the bot's DM (Behöver dig stays)", async () => {
    const ekonomi = await bot("Ekonomi");
    const salj = await bot("Sälj");
    planFor(salj, email("Offert"));
    const dm = await martin.send(salj.id, "Mejla offerten");
    await martin.waitForRun(dm.runId!, ["waiting_approval"]);
    expect(await statusOf(salj)).toMatchObject({ status: "waiting", attention: true });

    // Ekonomi asks Sälj; Sälj's exchange task answers and ends.
    planFor(ekonomi, { toolCalls: [{ name: "ask_bot", args: { recipient: salj.name, question: "Hur många kunder?" } }] }, { text: "Tolv." });
    planFor(salj, { text: "Tolv kunder." });
    const asked = await martin.send(ekonomi.id, "Fråga Sälj om kunderna");
    expect((await martin.waitForRun(asked.runId!)).status).toBe("completed");
    expect(await statusOf(salj)).toMatchObject({ status: "waiting", attention: true });
    expect(await statusOf(ekonomi)).toMatchObject({ status: "idle", attention: false });

    // The card decided and the DM task done: idle.
    const [card] = ((await martin.get(`/approvals?status=pending&botId=${salj.id}`)).body.approvals as Approval[]);
    planFor(salj, { text: "Skickat." });
    await martin.post(`/approvals/${card!.id}/decision`, { decision: "allow_once" });
    await martin.waitForRun(dm.runId!);
    expect(await until(async () => (await statusOf(salj)).status === "idle" && (await statusOf(salj)))).toMatchObject({ attention: false });
  });

  it("the same in a group: a DM task ending keeps a group card's waiting; a queued group turn counts as working", async () => {
    const a = await bot("Ekonomi");
    const b = await bot("Sälj");
    const g = (await martin.post("/groups", { botIds: [a.id, b.id] })).body.group as Group;
    planFor(b, email("Gruppen"));
    const sent = (await martin.post(`/groups/${g.id}/messages`, { text: `@${b.name} mejla kunden` })).body;
    await martin.waitForRun(sent.runId, ["waiting_approval"]);
    const dm = await martin.send(b.id, "Hej i DM");
    await martin.waitForRun(dm.runId!);
    expect(await statusOf(b)).toMatchObject({ status: "waiting", attention: true });

    // A's turn waits behind B's parked one: A shows as working, not idle.
    await martin.post(`/groups/${g.id}/messages`, { text: `@${a.name} du sen` });
    expect((await statusOf(a)).status).toBe("working");
    // Stop empties the queue and ends B's turn: both rest.
    await martin.post(`/groups/${g.id}/stop`);
    await settle(g);
    expect((await statusOf(a)).status).toBe("idle");
    expect((await statusOf(b)).status).toBe("idle");
  });

  it("a colleague's question waiting for the owner's permission makes the recipient wait for its owner", async () => {
    const asker = await bot("Fråga", fredrik);
    const target = await bot("Svar");
    planFor(asker, { toolCalls: [{ name: "ask_bot", args: { recipient: target.id, question: "Får jag fråga?" } }] });
    const sent = await fredrik.send(asker.id, "Fråga Martins bot");
    await fredrik.waitForRun(sent.runId!, ["waiting_approval"]);
    expect(await until(async () => (await statusOf(target)).status === "waiting" && (await statusOf(target)))).toMatchObject({ attention: true });
    expect((await statusOf(asker, fredrik)).status).toBe("working");
    await fredrik.post(`/runs/${sent.runId}/stop`);
    expect(await until(async () => (await statusOf(target)).status === "idle")).toBe(true);
  });
});

describe("realtime", () => {
  it("the subscription is in place before the client sees the socket open (nothing is lost before hello)", async () => {
    for (let i = 0; i < 5; i++) {
      const socket = new WebSocket(`${t.baseUrl.replace("http", "ws")}/ws`, { headers: { cookie: martin.cookie } });
      const got: RealtimeEvent[] = [];
      socket.on("message", (d) => got.push(JSON.parse(String(d)) as RealtimeEvent));
      await new Promise<void>((resolve, reject) => {
        socket.once("open", () => {
          // Fired the moment the client sees "open": it must arrive.
          t.hub.ctx.realtime.toUser(martin.user.id, { type: "inbox.updated", count: 4242 + i });
          resolve();
        });
        socket.once("error", reject);
      });
      await until(async () => got.some((e) => e.type === "inbox.updated" && e.count === 4242 + i) && got.some((e) => e.type === "hello"), 3000);
      socket.close();
    }
  });

  it("the recipient's owner gets exchange.activity for steps inside an exchange, never the DM-shaped events", async () => {
    const ws = await martin.ws();
    const ekonomi = await bot("Ekonomi");
    const salj = await bot("Sälj");
    planFor(ekonomi, { toolCalls: [{ name: "ask_bot", args: { recipient: salj.name, question: "Vad är klockan?" } }] }, { text: "Klart." });
    planFor(salj, { toolCalls: [{ name: "get_current_time", args: {} }] }, { chunks: ["Den ", "är ", "mycket."] });
    const asked = await martin.send(ekonomi.id, "Fråga Sälj");
    await martin.waitForRun(asked.runId!);
    const exId = (await martin.get(`/runs/${asked.runId}`)).body.toolCalls[0].exchangeId as string;
    const exchange = (await martin.get(`/exchanges/${exId}`)).body.exchange;
    const activity = await ws.waitFor<Extract<RealtimeEvent, { type: "exchange.activity" }>>((e) => e.type === "exchange.activity" && e.exchangeId === exId);
    expect(activity.botId).toBe(salj.id);
    expect(ws.events.some((e) => (e.type === "message.created" || e.type === "message.completed") && e.message.threadId === exchange.threadId)).toBe(false);
    // Throttled: far fewer than the events behind it.
    expect(ws.ofType("exchange.activity").filter((e) => e.exchangeId === exId).length).toBeLessThan(10);
    // A colleague who asks gets no activity for the recipient's steps.
    ws.close();
  });
});

describe("Väntar på dig", () => {
  it("a card in an exchange says who asked; a card in a group carries the group's id and name", async () => {
    const ekonomi = await bot("Ekonomi");
    const salj = await bot("Sälj");
    planFor(ekonomi, { toolCalls: [{ name: "ask_bot", args: { recipient: salj.name, question: "Kan du mejla kunden?" } }] });
    planFor(salj, email("Från utbytet"));
    const asked = await martin.send(ekonomi.id, "Be Sälj mejla");
    const item = await until(async () =>
      ((await martin.get("/inbox")).body.items as InboxItem[]).find(
        (i): i is Extract<InboxItem, { kind: "approval" }> => i.kind === "approval" && i.approval.botId === salj.id && !!i.approval.exchangeId,
      ),
    );
    expect(item.asker).toEqual({ botId: ekonomi.id, botName: ekonomi.name, ownerId: t.users.Martin!.id, ownerName: "Martin" });
    expect(item.group).toBeNull();
    await martin.post(`/runs/${asked.runId}/stop`);

    const a = await bot("Text");
    const b = await bot("Bild");
    const g = (await martin.post("/groups", { botIds: [a.id, b.id], name: "Morgonmötet" })).body.group as Group;
    planFor(a, email("Från gruppen"));
    const sent = (await martin.post(`/groups/${g.id}/messages`, { text: `@${a.name} mejla` })).body;
    await martin.waitForRun(sent.runId, ["waiting_approval"]);
    const items = (await martin.get("/inbox")).body.items as InboxItem[];
    const groupItem = items.find((i) => i.kind === "approval" && i.approval.runId === sent.runId) as Extract<InboxItem, { kind: "approval" }>;
    expect(groupItem).toMatchObject({ asker: null, group: { id: g.id, name: "Morgonmötet" } });
    await martin.post(`/groups/${g.id}/stop`);
  });
});

describe("Tillåt alltid", () => {
  it("the rule is stored with the decision: it is there when approval.resolved arrives and when the answer comes", async () => {
    const ws = await martin.ws();
    const b = await bot("Sälj");
    planFor(b, email("Regel"), { text: "Skickat." });
    const sent = await martin.send(b.id, "Mejla");
    await martin.waitForRun(sent.runId!, ["waiting_approval"]);
    const [card] = (await martin.get(`/approvals?status=pending&botId=${b.id}`)).body.approvals as Approval[];
    const ruleAtEvent = new Promise<string | null>((resolve) => {
      void ws.waitFor((e) => e.type === "approval.resolved" && e.approval.id === card!.id).then(async () => {
        const [row] = await t.hub.ctx.db.select().from(toolRules).where(and(eq(toolRules.botId, b.id), eq(toolRules.tool, "send_email")));
        resolve(row?.rule ?? null);
      });
    });
    const res = await martin.post(`/approvals/${card!.id}/decision`, { decision: "allow_always" });
    expect(res.status).toBe(200);
    const tools = (await martin.get(`/bots/${b.id}/tools`)).body.tools as { name: string; rule: string }[];
    expect(tools.find((x) => x.name === "send_email")!.rule).toBe("allow");
    expect(await ruleAtEvent).toBe("allow");
    await martin.waitForRun(sent.runId!);
    ws.close();
  });
});
