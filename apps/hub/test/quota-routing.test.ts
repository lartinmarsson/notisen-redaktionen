import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { startHub } from "./support/harness.js";

it("routes real scheduled runs, keeps chats on GPT, reverses once on 429 and never rewrites the bot", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "stringer-quota-"));
  const measuredAt = "2026-12-18T08:06:31Z";
  let now = Date.parse(measuredAt);
  const clock = { now: () => new Date(now) };
  await writeFile(path.join(dir, "cli-proxy-quota.json"), JSON.stringify({ measuredAt, accounts: [
    { provider: "codex", slot: 1, fiveHour: { remaining: 80, resetAt: "2026-12-18T10:25:12Z" },
      week: { remaining: 31, resetAt: "2026-12-24T07:14:20Z" } },
    { provider: "claude", slot: 1, fiveHour: { remaining: 91, resetAt: "2026-12-18T10:10:00Z" },
      week: { remaining: 90, resetAt: "2026-12-23T21:00:00Z" } },
  ] }));
  const gpt = "gpt-6.2-sol", sonnet = "claude-sonnet-5-5";
  const seen: string[] = [];
  let rejectClaude = false;
  const proxy = Fastify();
  proxy.post<{ Body: { model: string } }>("/v1/chat/completions", async (req, reply) => {
    seen.push(req.body.model);
    if (rejectClaude && req.body.model === sonnet)
      return reply.header("Retry-After", "90").code(429).send({ error: { code: "model_cooldown", message: "Try again later" } });
    const data = { choices: [{ delta: { content: "Klart." }, finish_reason: "stop" }] };
    return reply.type("text/event-stream").send("data: " + JSON.stringify(data) + "\n\ndata: [DONE]\n\n");
  });
  const baseUrl = (await proxy.listen({ host: "127.0.0.1", port: 0 })) + "/v1";
  const t = await startHub({ clock, config: { dataDir: dir } });
  try {
    const user = await t.login("Martin");
    const provider = await user.post("/admin/providers", { name: "CLIPROXY", baseUrl, apiKey: "test-key" });
    const providerId = provider.body.provider.id;
    const add = async (name: string) => (await user.post("/admin/models", {
      providerId, name, displayName: name, supportsImages: true, inputPricePerMTok: 1, outputPricePerMTok: 3,
    })).body.model.id;
    const primary = await add(gpt), reserve = await add(sonnet);
    const bot = await user.createBot(t, { modelId: primary, standardFallbackModelId: reserve, selfCheck: "off" });
    expect((await user.get("/admin/model-cooldowns")).body.plan.reason).toBe("week");
    const task = await user.post("/bots/" + bot.id + "/routines", {
      name: "Test", task: "Kontrollera läget", schedule: { kind: "interval", minutes: 5 },
    });
    expect(task.status).toBe(201);
    async function tick() {
      now += 300_000;
      await t.hub.ctx.routines.tick();
      await t.hub.ctx.engine.idle();
      const last = (await user.get("/routines/" + task.body.routine.id + "/runs")).body.runs[0];
      return (await user.get("/runs/" + last.runId)).body.run;
    }
    expect(await tick()).toMatchObject({ modelId: reserve, fallbackFromModelName: null, tierNote: expect.stringContaining("veckokvot") });
    const chat = await user.post("/bots/" + bot.id + "/messages", { text: "Hur går det?" });
    expect(await user.waitForRun(chat.body.runId)).toMatchObject({ modelId: primary });
    rejectClaude = true;
    expect(await tick()).toMatchObject({ modelId: primary, fallbackFromModelName: sonnet, status: "completed" });
    expect(await tick()).toMatchObject({ modelId: primary, fallbackFromModelName: null });
    expect(seen).toEqual([sonnet, gpt, sonnet, gpt, gpt]);
    await user.del("/routines/" + task.body.routine.id);
    await user.del("/admin/providers/" + providerId);
  } finally {
    await t.close();
    await proxy.close();
  }
});
