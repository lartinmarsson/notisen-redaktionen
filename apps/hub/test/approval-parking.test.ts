import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { approvals, outbox } from "../src/db/schema.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

let t: TestHub;
let owner: Client;

beforeAll(async () => {
  t = await startHub();
  owner = await t.login("Martin");
});
afterEach(async () => {
  await t.hub.ctx.engine.idle();
  vi.restoreAllMocks();
  t.script.reset();
});
afterAll(() => t.close());

// Other suites use the same owner's outbox. Each test creates a fresh bot.
async function expectNoMail(botId: string) {
  const sent = await t.hub.ctx.db.select({ id: outbox.id }).from(outbox).where(eq(outbox.botId, botId));
  expect(sent).toHaveLength(0);
}

async function startEmail() {
  const bot = await owner.createBot(t, { selfCheck: "off" });
  t.script.push(
    { toolCalls: [{ name: "send_email", args: { to: "test@example.com", subject: "Hej", body: "Hej!" } }] },
    { text: "Jag har lämnat mejlet oskickat." },
  );
  const { runId } = await owner.send(bot.id, "Mejla test@example.com");
  return { bot, runId: runId! };
}

// Hold the real result between committing the approval and parking the run.
function holdCard() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let cardId: string | undefined;
  const { gateway } = t.hub.ctx;
  const invoke = gateway.invoke.bind(gateway);
  vi.spyOn(gateway, "invoke").mockImplementationOnce(async (input) => {
    const out = await invoke(input);
    if (out.kind === "approval_required") {
      cardId = out.approvalId;
      await gate;
    }
    return out;
  });
  return {
    release,
    async ready() {
      await vi.waitFor(() => expect(cardId).toBeTruthy(), { timeout: 5000 });
      return cardId!;
    },
  };
}

it("resumes once when a DM supersedes a card before the run has parked", async () => {
  const held = holdCard();
  try {
    const { bot, runId } = await startEmail();
    const id = await held.ready();
    expect(await owner.send(bot.id, "Strunta i mejlet")).toMatchObject({ runId, steered: true });
    expect((await owner.get("/approvals/" + id)).body.approval).toMatchObject({ status: "cancelled", closedByMessage: true });
    held.release();
    expect((await owner.waitForRun(runId)).status).toBe("completed");
    await t.hub.ctx.engine.idle();
    expect(t.script.requests).toHaveLength(2);
    expect(t.script.requests.at(-1)?.at(-1)).toMatchObject({ role: "user", content: expect.stringContaining("Strunta i mejlet") });
    expect((await owner.get("/runs/" + runId)).body.toolCalls).toMatchObject([{ tool: "send_email", outcome: "aborted" }]);
    await expectNoMail(bot.id);
    expect((await owner.get("/bots/" + bot.id)).body.bot.status).toBe("idle");
  } finally {
    held.release();
  }
});

it("settles an expiry that commits while the approval result is still in flight", async () => {
  const held = holdCard();
  try {
    const { bot, runId } = await startEmail();
    const id = await held.ready();
    await t.hub.ctx.db.update(approvals).set({ expiresAt: new Date(0) }).where(eq(approvals.id, id));
    await t.hub.ctx.engine.expireApprovals();
    held.release();
    expect((await owner.waitForRun(runId)).status).toBe("stopped");
    expect((await owner.get("/bots/" + bot.id)).body.bot.status).toBe("idle");
    expect(t.script.requests).toHaveLength(1);
    await expectNoMail(bot.id);
  } finally {
    held.release();
  }
});

it("recovers a crash after expiry but before ending the run without executing the tool or duplicating the notice", async () => {
  const { bot, runId } = await startEmail();
  await owner.waitForRun(runId, ["waiting_approval"]);
  const { engine, db } = t.hub.ctx;
  await engine.idle();
  await db.update(approvals).set({ status: "expired", decidedAt: new Date() }).where(eq(approvals.runId, runId));
  await engine.recover();
  await engine.recover();
  await engine.idle();
  expect((await owner.waitForRun(runId)).status).toBe("stopped");
  expect((await owner.get("/bots/" + bot.id)).body.bot.status).toBe("idle");
  const { messages } = (await owner.get("/bots/" + bot.id + "/messages")).body;
  expect(messages.filter((m: { text: string }) => m.text?.includes("Godkännandet gick ut"))).toHaveLength(1);
  expect(t.script.requests).toHaveLength(1);
  const next = await owner.send(bot.id, "Vad hände med mejlet?");
  expect(next.steered).toBe(false);
  expect(next.runId).not.toBe(runId);
  expect((await owner.waitForRun(next.runId!)).status).toBe("completed");
  await expectNoMail(bot.id);
});
