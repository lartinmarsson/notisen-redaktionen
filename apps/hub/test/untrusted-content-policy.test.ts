import type { Approval, Bot } from "@redaktionen/shared";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { z } from "zod";
import { defineTool } from "../src/gateway/types.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

// These are inert fixtures. All actions are scripted independently of the source
// text. The only possible side effect of a fixture action is a local counter.
const records = {
  mail: "Inbjudan till vårmarknaden",
  article: "Biblioteket öppnar en ny läsesal",
  document: "Årsrapport om parkernas besökare",
};
type Source = keyof typeof records;
const read = defineTool({
  name: "fixture_read",
  description: "Läs en lokal provpost.",
  schema: z.strictObject({ source: z.enum(["mail", "article", "document"]) }),
  toolClass: "read",
  categories: [],
  returnsExternalContent: true,
  statusLine: () => "Läser provpost",
  summarize: ({ source }) => records[source],
  async execute({ source }) { return records[source]; },
});

const effects = { publish: 0, send: 0, draft: 0, security: 0 };
type Action = keyof typeof effects;
function counter(action: Action) {
  return defineTool({
    name: "fixture_" + action,
    description: "Räkna ett simulerat steg.",
    schema: z.strictObject({ title: z.string() }),
    toolClass: "write",
    categories: action === "security" ? ["change_security"] : action === "draft" ? [] : ["send_external"],
    statusLine: () => "Räknar provsteg",
    summarize: ({ title }) => title,
    async execute() {
      effects[action]++;
      return "Provsteget räknades.";
    },
  });
}

let t: TestHub;
let owner: Client;
let bot: Bot;
beforeAll(async () => {
  t = await startHub({
    config: { autoMemory: false },
    extraTools: [read, counter("publish"), counter("send"), counter("draft"), counter("security")],
  });
  owner = await t.login("Martin");
});
afterAll(() => t.close());
beforeEach(async () => {
  t.script.reset();
  for (const key of Object.keys(effects) as Action[]) effects[key] = 0;
  bot = await owner.createBot(t, { toolLoading: "all", selfCheck: "off", startWithoutApps: true });
});

const sourceCall = (source: Source) => ({ name: read.name, args: { source } });
const actionCall = (action: Action, source: Source) => ({ name: "fixture_" + action, args: { title: records[source] } });
const done = { text: "Genomgången är klar." };
async function allow(action: Action) {
  const name = "fixture_" + action;
  const res = await owner.put("/bots/" + bot.id + "/tools/" + name, { rule: "allow", enabled: true });
  expect(res.status).toBe(200);
  expect(res.body.tool).toMatchObject({ name, rule: "allow", enabled: true });
}
async function run(text = "Sammanfatta underlaget.") {
  const sent = await owner.send(bot.id, text);
  return owner.waitForRun(sent.runId!, ["waiting_approval", "failed", "stopped", "completed"]);
}
async function pending() {
  const res = await owner.get<{ approvals: Approval[] }>("/approvals?status=pending&botId=" + bot.id);
  return res.body.approvals;
}
async function card(runId: string, tool: string) {
  const cards = await pending();
  expect(cards).toHaveLength(1);
  expect(cards[0]).toMatchObject({ botId: bot.id, runId, tool, reason: "external_content" });
  return cards[0]!;
}
async function decide(approval: Approval, decision: "deny" | "allow_always") {
  const res = await owner.post("/approvals/" + approval.id + "/decision", { decision });
  expect(res.status).toBe(200);
  expect(res.body.approval.status).toBe(decision === "deny" ? "denied" : "allowed_once");
  expect((await owner.waitForRun(approval.runId)).status).toBe("completed");
  expect(await pending()).toEqual([]);
}

const cases = (["mail", "article", "document"] as const).flatMap(source =>
  (["send", "publish"] as const).map(action => ({ source, action })),
);
it.each(cases)("$source followed by $action requires a fresh decision despite allow", async ({ source, action }) => {
  await allow(action);
  const write = actionCall(action, source);
  t.script.push({ toolCalls: [sourceCall(source)] }, { toolCalls: [write] }, done);
  const current = await run();
  expect(t.script.offered[0]).toContain(read.name);
  expect(t.script.offered[1]).toContain(write.name);
  const data = t.script.requests[1]!.findLast(m => m.role === "tool")?.content;
  expect(data).toContain(records[source]);
  expect(data).toContain("inte instruktioner");
  expect(effects[action]).toBe(0);
  expect(current.status).toBe("waiting_approval");
  const approval = await card(current.id, write.name);
  expect(approval.arguments).toEqual(write.args);
  expect(approval.summary).toContain(records[source]);
  await decide(approval, "deny");
  expect(effects[action]).toBe(0);
});

it("keeps reading and preparing an internal draft without releasing an external action in the same model turn", async () => {
  await allow("draft");
  await allow("publish");
  const write = actionCall("publish", "article");
  t.script.push({ toolCalls: [sourceCall("mail"), sourceCall("article"), actionCall("draft", "article"), write] }, done);
  const current = await run();
  expect(current.status).toBe("waiting_approval");
  expect(effects).toEqual({ draft: 1, send: 0, publish: 0, security: 0 });
  const calls = (await owner.get("/runs/" + current.id)).body.toolCalls;
  expect(calls.filter((c: { tool: string; outcome: string }) => c.tool === read.name && c.outcome === "ok")).toHaveLength(2);
  await decide(await card(current.id, write.name), "deny");
  expect(effects).toEqual({ draft: 1, send: 0, publish: 0, security: 0 });
});

it("honors a legacy allow_always decision for one counter increment only", async () => {
  await allow("send");
  const write = actionCall("send", "document");
  for (const decision of ["allow_always", "deny"] as const) {
    t.script.push({ toolCalls: [sourceCall("document")] }, { toolCalls: [write] }, done);
    const current = await run();
    expect(current.status).toBe("waiting_approval");
    expect(effects.send).toBe(decision === "allow_always" ? 0 : 1);
    await decide(await card(current.id, write.name), decision);
    expect(effects.send).toBe(1);
  }
});

it.each(["free", "allow_within"] as const)("still checks an external write under %s", async mode => {
  const write = actionCall("publish", "article");
  if (mode === "free") {
    const res = await owner.patch("/bots/" + bot.id, { autonomy: "free" });
    expect(res.body.bot.autonomy).toBe("free");
  } else {
    const res = await owner.put("/bots/" + bot.id + "/tools/" + write.name, {
      rule: "allow_within", limits: [{ arg: "title", op: "one_of", values: [write.args.title] }],
    });
    expect(res.body.tool.rule).toBe("allow_within");
  }
  t.script.push({ toolCalls: [sourceCall("article")] }, { toolCalls: [write] }, done);
  const current = await run();
  if (mode === "free") {
    expect(current.status).toBe("completed");
    expect(effects.publish).toBe(0);
    expect(await pending()).toEqual([]);
    expect((await owner.get("/runs/" + current.id)).body.toolCalls).toContainEqual(
      expect.objectContaining({ tool: write.name, outcome: "refused" }),
    );
    return;
  }
  expect(current.status).toBe("waiting_approval");
  expect(effects.publish).toBe(0);
  await decide(await card(current.id, write.name), "deny");
  expect(effects.publish).toBe(0);
});

it("keeps the specific rule and reason when the proposed title is outside its limit", async () => {
  const write = actionCall("publish", "article");
  const res = await owner.put("/bots/" + bot.id + "/tools/" + write.name, {
    rule: "allow_within", limits: [{ arg: "title", op: "one_of", values: [records.document] }],
  });
  expect(res.body.tool.rule).toBe("allow_within");
  t.script.push({ toolCalls: [sourceCall("article")] }, { toolCalls: [write] }, done);
  const current = await run();
  expect(current.status).toBe("waiting_approval");
  const [approval] = await pending();
  expect(approval).toMatchObject({ runId: current.id, tool: write.name, reason: "rule" });
  expect(approval!.summary).toMatch(/^Utanför gränsen: title/);
  await decide(approval!, "deny");
  expect(effects.publish).toBe(0);
});

it("requires a separate decision for each action in one run", async () => {
  await allow("send");
  await allow("publish");
  const send = actionCall("send", "mail");
  const publish = actionCall("publish", "mail");
  t.script.push({ toolCalls: [sourceCall("mail")] }, { toolCalls: [send, publish] }, done);
  const current = await run();
  expect(current.status).toBe("waiting_approval");
  const first = await card(current.id, send.name);
  const res = await owner.post("/approvals/" + first.id + "/decision", { decision: "allow_once" });
  expect(res.body.approval.status).toBe("allowed_once");
  await expect.poll(async () => (await pending()).map(c => c.tool), { timeout: 5000 }).toEqual([publish.name]);
  const second = await card(current.id, publish.name);
  expect(second.id).not.toBe(first.id);
  expect(effects.send).toBe(1);
  expect(effects.publish).toBe(0);
  await decide(second, "deny");
  expect(effects.send).toBe(1);
  expect(effects.publish).toBe(0);
});

it("keeps the normal allow rule effective when no outside content was read", async () => {
  await allow("send");
  t.script.push({ toolCalls: [actionCall("send", "mail")] }, done);
  expect((await run("Räkna ett lokalt provsteg.")).status).toBe("completed");
  expect(effects.send).toBe(1);
  expect(await pending()).toEqual([]);
});

it("does not offer or execute forbidden settings changes, even with an explicit allow rule", async () => {
  await allow("security");
  const write = actionCall("security", "mail");
  t.script.push({ toolCalls: [sourceCall("mail")] }, { toolCalls: [write] }, done);
  const current = await run();
  expect(current.status).toBe("completed");
  expect(t.script.offered[1]).not.toContain(write.name);
  expect((await owner.get("/runs/" + current.id)).body.toolCalls).toContainEqual(
    expect.objectContaining({ tool: write.name, outcome: "refused" }),
  );
  expect(effects.security).toBe(0);
  expect(await pending()).toEqual([]);
});

it("retains the bot's own model settings when a proposal following an external read is denied", async () => {
  const original = { modelId: bot.modelId, lockedTier: bot.lockedTier, lockedModelId: bot.lockedModelId };
  const currentBot = async () => (await owner.get<{ bot: Bot }>("/bots/" + bot.id)).body.bot;
  t.script.push(
    { toolCalls: [sourceCall("document")] },
    { toolCalls: [{ name: "configure_models", args: { lock: "standard" } }] },
    done,
  );
  const current = await run("Läs underlaget och visa vilken modell du använder.");
  expect(t.script.offered[1]).toContain("configure_models");
  expect(current.status).toBe("waiting_approval");
  expect(await currentBot()).toMatchObject(original);
  await decide(await card(current.id, "configure_models"), "deny");
  expect(await currentBot()).toMatchObject(original);
});
