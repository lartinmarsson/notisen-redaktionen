import type { Approval, Group, Message } from "@redaktionen/shared";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { runQueue } from "../src/db/schema.js";
import type { ChatMessage } from "../src/providers/types.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";
import { type ScriptStep, ScriptedProvider } from "./support/scripted-provider.js";

const hubs: TestHub[] = [];
afterAll(async () => {
  const last = hubs.at(-1);
  if (last) await last.hub.ctx.db.update(runQueue).set({ status: "cancelled" }).where(eq(runQueue.status, "waiting"));
  for (const h of hubs) await h.close().catch(() => undefined);
});

const systemOf = (msgs: ChatMessage[]) => String(msgs[0]?.content ?? "");
/** Answers by bot name: an e-mail the first time for `parker`, otherwise "<namn> här.". */
function byName(parker: string | null): ScriptStep {
  let parked = false;
  return (msgs) => {
    const name = systemOf(msgs).match(/^Du är (.+?) – en AI-bot/)?.[1] ?? "?";
    if (name === parker && !parked) {
      parked = true;
      return { toolCalls: [{ name: "send_email", args: { to: "kund@example.com", subject: "Hej", body: "Hej!" } }] };
    }
    return { text: `${name} här.` };
  };
}

async function settle(client: Client, g: Group): Promise<Group> {
  const deadline = Date.now() + 10_000;
  let quiet = 0;
  for (;;) {
    const cur = (await client.get(`/groups/${g.id}`)).body.group as Group;
    quiet = !cur.activeRunId && cur.queuedBotIds.length === 0 ? quiet + 1 : 0;
    if (quiet >= 3) return cur;
    if (Date.now() > deadline) throw new Error(`group did not settle: ${JSON.stringify(cur)}`);
    await new Promise((r) => setTimeout(r, 40));
  }
}

describe("group chat across a restart", () => {
  it("turns waiting in the queue survive a restart and run in order once the parked turn is done", async () => {
    const script1 = new ScriptedProvider();
    const first = await startHub({ script: script1 });
    hubs.push(first);
    const martin1 = await first.login("Martin");
    const suffix = Math.random().toString(36).slice(2, 7);
    const a = await martin1.createBot(first, { name: `Ekonomi${suffix}` });
    const b = await martin1.createBot(first, { name: `Sälj${suffix}` });
    const c = await martin1.createBot(first, { name: `Text${suffix}` });
    const g = (await martin1.post("/groups", { botIds: [a.id, b.id, c.id] })).body.group as Group;
    script1.push(...Array.from({ length: 20 }, () => byName(a.name)));

    const sent = (await martin1.post(`/groups/${g.id}/messages`, { text: `@${a.name} @${b.name} @${c.name} hej` })).body;
    await martin1.waitForRun(sent.runId, ["waiting_approval"]);
    const queued = (await martin1.get(`/groups/${g.id}`)).body.group as Group;
    expect(queued).toMatchObject({ activeRunId: sent.runId, activeBotId: a.id, queuedBotIds: [b.id, c.id] });
    await first.close();

    const script2 = new ScriptedProvider();
    script2.push(...Array.from({ length: 20 }, () => byName(null)));
    const second = await startHub({ script: script2 });
    hubs.push(second);
    const martin2 = await second.login("Martin");
    const ws = await martin2.ws();
    // Still waiting after the boot: the group is busy with the parked turn.
    expect((await martin2.get(`/groups/${g.id}`)).body.group).toMatchObject({ activeRunId: sent.runId, queuedBotIds: [b.id, c.id] });
    const [card] = ((await martin2.get("/approvals?status=pending")).body.approvals as Approval[]).filter((x) => x.runId === sent.runId);
    expect(card!.groupId).toBe(g.id);
    await martin2.post(`/approvals/${card!.id}/decision`, { decision: "allow_once" });
    expect((await martin2.waitForRun(sent.runId)).status).toBe("completed");
    await settle(martin2, g);

    const msgs = (await martin2.get(`/groups/${g.id}/messages`)).body.messages as Message[];
    const replies = msgs.filter((m) => m.senderType === "bot" && m.kind === "chat");
    expect(replies.map((m) => [m.senderBotId, m.text])).toEqual([
      [a.id, `${a.name} här.`],
      [b.id, `${b.name} här.`],
      [c.id, `${c.name} här.`],
    ]);
    // After the restart the turns still arrive as group events, never in DM form.
    await ws.waitFor((e) => e.type === "group.message.completed" && e.groupId === g.id && e.message.senderBotId === c.id);
    expect(ws.events.some((e) => (e.type === "message.created" || e.type === "message.completed") && e.message.threadId === g.threadId)).toBe(false);
    expect(ws.events.some((e) => e.type === "run.updated" && e.run.threadId === g.threadId)).toBe(false);
    ws.close();
  });
});
