import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { z } from "zod";
import { runs } from "../src/db/schema.js";
import { defineTool } from "../src/gateway/types.js";
import type { ChatMessage } from "../src/providers/types.js";
import { startHub, type TestHub } from "./support/harness.js";
import type { ScriptStep } from "./support/scripted-provider.js";

/** A tool that never finishes and ignores the abort (a hung outside call). */
const stuck = defineTool({
  name: "stuck_tool",
  description: "Testverktyg som aldrig blir klart.",
  schema: z.object({}),
  toolClass: "read",
  categories: [],
  statusLine: () => "Väntar …",
  summarize: () => "Fastna",
  execute: () => new Promise<string>(() => undefined),
});

const hubs: TestHub[] = [];
afterAll(async () => {
  for (const h of hubs) await h.close().catch(() => undefined);
});

describe("shutdown", () => {
  it("closes quickly with a run in the model, a run stuck in a tool and a client that never answers the close", async () => {
    const t = await startHub({ extraTools: [stuck] });
    hubs.push(t);
    const martin = await t.login("Martin");
    const thinking = await martin.createBot(t, { name: `Tänker${Math.random().toString(36).slice(2, 7)}` });
    const stuckBot = await martin.createBot(t, { name: `Fast${Math.random().toString(36).slice(2, 7)}` });
    const step: ScriptStep = (msgs: ChatMessage[]) =>
      String(msgs[0]?.content ?? "").startsWith(`Du är ${stuckBot.name}`)
        ? { toolCalls: [{ name: "stuck_tool", args: {} }] }
        : { chunks: ["Jag tänker "], hang: true };
    t.script.push(step, step);
    const a = await martin.send(thinking.id, "Tänk länge");
    const b = await martin.send(stuckBot.id, "Kör verktyget");
    await martin.waitForRun(a.runId!, ["running"]);
    // Wait until the second run is inside the stuck tool.
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const calls = (await martin.get(`/runs/${b.runId}`)).body.toolCalls as { outcome: string }[];
      if (calls.some((c) => c.outcome === "running")) break;
      await new Promise((r) => setTimeout(r, 40));
    }

    // A client whose socket stops reading: it never answers the close handshake.
    const socket = new WebSocket(`${t.baseUrl.replace("http", "ws")}/ws`, { headers: { cookie: martin.cookie } });
    await new Promise<void>((resolve) => socket.once("message", () => resolve()));
    (socket as unknown as { _socket: { pause(): void } })._socket.pause();

    const started = Date.now();
    await t.close();
    const took = Date.now() - started;
    expect(took).toBeLessThan(6000);

    // Ended in order where possible: the run in the model call is closed as interrupted.
    const second = await startHub();
    hubs.push(second);
    const [ra] = await second.hub.ctx.db.select().from(runs).where(eq(runs.id, a.runId!));
    expect(ra).toMatchObject({ status: "failed" });
    expect(ra!.error).toContain("Hubben stängdes av");
    // The stuck one is closed by the next boot at the latest.
    const [rb] = await second.hub.ctx.db.select().from(runs).where(eq(runs.id, b.runId!));
    expect(rb!.status).toBe("failed");
    socket.terminate();
  });

  it("stops taking requests while closing", async () => {
    const t = await startHub();
    hubs.push(t);
    const closing = t.close();
    const res = await fetch(`${t.baseUrl}/health`).catch(() => null);
    expect(res === null || res.status === 503).toBe(true);
    await closing;
  });
});
