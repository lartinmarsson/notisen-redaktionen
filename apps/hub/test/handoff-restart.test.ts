import type { Exchange } from "@redaktionen/shared";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { runQueue } from "../src/db/schema.js";
import { startHub, type TestHub } from "./support/harness.js";
import { ScriptedProvider } from "./support/scripted-provider.js";

const hubs: TestHub[] = [];
afterAll(async () => {
  for (const h of hubs) await h.close().catch(() => undefined);
});

describe("queued hand-over and restart", () => {
  it("a hand-over waiting for a busy thread survives a restart and starts when the thread is free", async () => {
    const first = await startHub();
    hubs.push(first);
    const martin1 = await first.login("Martin");
    const ekonomi = await martin1.createBot(first, { name: `Ekonomi-${Math.random().toString(36).slice(2, 7)}` });
    const salj = await martin1.createBot(first, { name: `Sälj-${Math.random().toString(36).slice(2, 7)}` });
    // Sälj is parked on an approval; Ekonomi hands over meanwhile.
    first.script.push({ toolCalls: [{ name: "send_email", args: { to: "kund@example.com", subject: "Hej", body: "Hej!" } }] });
    const busy = await martin1.send(salj.id, "Mejla kunden");
    await martin1.waitForRun(busy.runId!, ["waiting_approval"]);
    first.script.push({ toolCalls: [{ name: "hand_off", args: { recipient: salj.name, summary: "Följ upp kunden." } }] }, { text: "Lämnat." });
    const sender = await martin1.send(ekonomi.id, "Lämna uppföljningen till Sälj");
    await martin1.waitForRun(sender.runId!);
    const exId = (await martin1.get(`/runs/${sender.runId}`)).body.toolCalls[0].exchangeId as string;
    const [queued] = await first.hub.ctx.db.select().from(runQueue).where(eq(runQueue.exchangeId, exId));
    expect(queued).toMatchObject({ status: "waiting", runId: null, trigger: "handoff" });
    expect((await martin1.get(`/exchanges/${exId}`)).body.exchange).toMatchObject({ kind: "handoff", status: "running", handoffDelivery: "queued" });
    await first.close();

    const script = new ScriptedProvider();
    script.push({ text: "Mejlet är skickat." }, { toolCalls: [{ name: "handoff_accept", args: {} }] }, { text: "Jag följer upp kunden." });
    const second = await startHub({ script });
    hubs.push(second);
    const martin2 = await second.login("Martin");
    // Still waiting after the boot: the thread is still busy.
    expect((await martin2.get(`/exchanges/${exId}`)).body.exchange).toMatchObject({ status: "running", runId: null });
    const [card] = (await martin2.get("/approvals?status=pending")).body.approvals.filter((a: { runId: string }) => a.runId === busy.runId);
    await martin2.post(`/approvals/${card.id}/decision`, { decision: "allow_once" });
    expect((await martin2.waitForRun(busy.runId!)).status).toBe("completed");

    const deadline = Date.now() + 8000;
    let ex: Exchange;
    for (;;) {
      ex = (await martin2.get(`/exchanges/${exId}`)).body.exchange;
      if (ex.status === "completed" || Date.now() > deadline) break;
      await new Promise((r) => setTimeout(r, 40));
    }
    expect(ex.status).toBe("completed");
    expect(ex.handoffDelivery).toBe("started");
    const texts = (await martin2.get(`/bots/${salj.id}/messages`)).body.messages.map((m: { kind: string; text: string }) => [m.kind, m.text]);
    expect(texts.at(-1)).toEqual(["chat", "Jag följer upp kunden."]);
    const [row] = await second.hub.ctx.db.select().from(runQueue).where(eq(runQueue.exchangeId, exId));
    expect(row).toMatchObject({ status: "started", runId: ex.runId });
  });
});
