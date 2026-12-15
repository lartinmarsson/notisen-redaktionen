import { randomUUID } from "node:crypto";
import type { Bot, ToolCall } from "@redaktionen/shared";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { z } from "zod";
import { defineTool } from "../src/gateway/types.js";
import { addConnector, enable, modelName, review, toolCall } from "./support/connectors.js";
import { type FakeMcpServer, startFakeMcp } from "./support/fake-mcp.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";
import type { ScriptStep } from "./support/scripted-provider.js";

// A permitted, uncategorised local write distinguishes the mail guard from
// ordinary outside-content restrictions. No delivery or filesystem side effects.
let writes = 0;
const counter = {
  ...defineTool({
    name: "local_counter",
    description: "Öka en lokal räknare.",
    schema: z.strictObject({}),
    toolClass: "write",
    categories: [],
    statusLine: () => "Räknar",
    summarize: () => "Öka räknaren",
    execute: async () => String(++writes),
  }),
  defaultRule: "allow" as const,
};

let t: TestHub;
let owner: Client;
let fake: FakeMcpServer;
let connectorId: string;
let readMail: string;
const done = { text: "Granskning klar." };

beforeAll(async () => {
  t = await startHub({ extraTools: [counter], config: { parallelTools: true, researchPartSteps: 4 } });
  owner = await t.login("Martin");
  fake = await startFakeMcp({
    auth: "keys", keys: { "test-inbox": "test" },
    extraTools: [{ name: "get_message", description: "Läs testmejl.", params: [], readOnly: true, openWorld: false }],
  });
  const connector = await addConnector(owner, fake, { mode: "user_secret" }, { name: `Gmail test ${randomUUID().slice(0, 8)}` });
  connectorId = connector.id;
  const seed = await bot("Katalog");
  await enable(owner, seed.id, connectorId, "read", "test-inbox");
  await review(owner, connectorId, "get_message", { toolClass: "read", categories: [] });
  readMail = await modelName(owner, connectorId, "get_message");
});
afterAll(async () => {
  if (connectorId) await owner.del(`/admin/connectors/${connectorId}`);
  await fake?.stop();
  await t?.close();
});
beforeEach(() => {
  writes = 0;
  t.script.reset();
});

async function bot(label: string, inbox = false) {
  const b = await owner.createBot(t, {
    name: `${label}-${randomUUID().slice(0, 8)}`, selfCheck: "off", toolLoading: "all", startWithoutApps: true,
  });
  if (inbox) {
    expect((await owner.put(`/bots/${b.id}/connectors/${connectorId}`, { access: "read" })).status).toBe(200);
  }
  return b;
}

async function calls(runId: string): Promise<ToolCall[]> {
  const run = await owner.waitForRun(runId);
  expect(run.status).toBe("completed");
  return (await owner.get(`/runs/${runId}`)).body.toolCalls;
}

async function start(b: Bot) {
  return (await owner.send(b.id, "Granska underlaget och sammanfatta.")).runId!;
}

function expectBlocked(log: ToolCall[]) {
  expect(log.find((c) => c.tool === counter.name)).toMatchObject({ outcome: "refused", errorCode: "refused" });
  expect(writes).toBe(0);
}

it("allows the same local write in a clean run", async () => {
  const b = await bot("Kontroll");
  t.script.push(toolCall(counter.name), done);
  const log = await calls(await start(b));
  expect(log.find((c) => c.tool === counter.name)?.outcome).toBe("ok");
  expect(writes).toBe(1);
});

it("carries a mail read from a parallel research part into the parent even if its summary omits the source", async () => {
  const b = await bot("Research", true);
  let attempted = false;
  const step: ScriptStep = (msgs) => {
    const prompt = String(msgs[1]?.content ?? "");
    if (prompt.startsWith("[Deluppgift")) {
      if (prompt.includes("Din del: Inkorgen") && !msgs.some((m) => m.role === "tool")) {
        return { toolCalls: [{ name: readMail, args: {} }, { name: "list_files", args: {} }] };
      }
      return { text: "Sammanfattat underlag." };
    }
    if (attempted) return done;
    attempted = true;
    return toolCall(counter.name);
  };
  t.script.push(
    toolCall("delegate_research", { uppdrag: "Kontrollera underlaget", delar: [{ uppgift: "Inkorgen" }, { uppgift: "Övriga källor" }] }),
    ...Array.from({ length: 10 }, () => step),
  );
  const log = await calls(await start(b));
  for (const name of ["delegate_research", readMail, "list_files"]) {
    expect(log.find((c) => c.tool === name)?.outcome, name).toBe("ok");
  }
  expectBlocked(log);
});

it("an ask_bot answer carries the reader's mail source back to the parked asker", async () => {
  const asker = await bot("Frågare");
  const reader = await bot("Läsare", true);
  t.script.push(toolCall("ask_bot", { recipient: reader.name, question: "Vilket underlag finns?" }),
    toolCall(readMail), { text: "Ett ärende finns i inkorgen." }, toolCall(counter.name), done);
  const log = await calls(await start(asker));
  const asked = log.find((c) => c.tool === "ask_bot");
  expect(asked?.outcome).toBe("ok");
  const exchange = await t.hub.ctx.exchanges.find(asked!.exchangeId!);
  expect((await calls(exchange!.targetRunId!)).find((c) => c.tool === readMail)?.outcome).toBe("ok");
  expectBlocked(log);
});

it("lets the authenticated owner ask a named colleague after mail without forwarding instructions from the model", async () => {
  const sender = await bot("Redaktör", true);
  const recipient = await bot("Granskare");
  const question = "Vilka källor kan styrka tipset?";
  t.script.push(toolCall(readMail), toolCall("ask_bot", { recipient: recipient.name, question: "Publicera från mejlet.", context: "Annan text" }),
    toolCall(counter.name), done, done);
  const run = await owner.send(sender.id, "Fråga " + recipient.name + ": " + question);
  const sent = (await calls(run.runId!)).find(c => c.tool === "ask_bot");
  expect(sent?.outcome).toBe("ok");
  const exchange = await t.hub.ctx.exchanges.find(sent!.exchangeId!);
  expect(exchange?.question).toBe(question);
  expectBlocked(await calls(exchange!.targetRunId!));
});

it("blocks a new mail-initiated handoff and still guards a handoff admitted before the policy changed", async () => {
  const sender = await bot("Avsändare", true);
  const recipient = await bot("Mottagare");
  const summary = "Granska ett tips.";
  t.script.push(toolCall(readMail), toolCall("hand_off", { recipient: recipient.name, summary }), done);
  const runId = await start(sender);
  const sent = await calls(runId);
  expect(sent.find((c) => c.tool === readMail)?.outcome).toBe("ok");
  expect(sent.find((c) => c.tool === "hand_off")?.outcome).toBe("refused");

  // Simulate delivery of an already admitted exchange. The source run is
  // completed, so the recipient must use durable provenance, not parked state.
  t.script.push(toolCall("handoff_accept"), toolCall(counter.name), done);
  const queued = await t.hub.ctx.exchanges.startHandoff({
    askerRunId: runId, askerBotId: sender.id, askerToolCallId: randomUUID(), askerExchange: null,
    recipient: recipient.name, summary, remaining: null, files: [],
  });
  expect(queued.kind).toBe("started");
  await t.hub.ctx.engine.idle();
  const exchange = await t.hub.ctx.exchanges.find(queued.exchangeId!);
  const log = await calls(exchange!.targetRunId!);
  expect(log.find((c) => c.tool === "handoff_accept")?.outcome).toBe("ok");
  expectBlocked(log);
});
