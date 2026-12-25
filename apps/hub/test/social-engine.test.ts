import { randomUUID } from "node:crypto";
import type { MessagesResponse, RoutineResponse, RoutineRunsResponse } from "@redaktionen/shared";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { socialAccess } from "../src/automation/social-decision.js";
import { botConnectors, connectorConnections, connectors, connectorTools, models, routines as schedules, runs } from "../src/db/schema.js";
import { wrapToolResult } from "../src/gateway/wrap.js";
import { ProviderError } from "../src/providers/types.js";
import { startHub } from "./support/harness.js";

const channel = "C0123456789";
const task = [
  "Läs nya meddelanden i Slack Redaktionen, #facebook-comments (" + channel + "), sedan senaste lyckade kontrollen.",
  "Vid första körningen, läs de senaste 15 minuterna. Bläddra vid behov och undvik dubbletter med Slack-meddelandenas tidsstämplar.",
  "Meddela mig bara när jag behöver fatta beslut. Läs bara; svara inte i Slack eller på Facebook och ändra ingenting",
].join(" ");

// Real scheduler, Slack preflight, engine, message delivery and database. The
// Slack transport, Lalle's answers and read-only Relay lookups are local fakes.
it("consults Lalle once per relevant window and privately delivers only a verified choice", async () => {
  const five = 5 * 60_000;
  let now = Date.now();
  const t = await startHub({ clock: { now: () => new Date(now) } });
  const { db, engine, routines, connectors: service, gateway } = t.hub.ctx;
  const connectorId = randomUUID(), slug = "social" + connectorId.slice(0, 8);
  const tool = "slack_read_channel", modelName = slug + "__" + tool;
  const light = "scripted-legal-light";
  const legalRule = "Bedöm om kommentaren innebär ett riktat angrepp.";
  let incoming = "";
  vi.spyOn(service.pool, "warm").mockResolvedValue(undefined);
  vi.spyOn(service.pool, "listTools").mockResolvedValue([]);
  const slack = vi.spyOn(service.pool, "callTool").mockImplementation(async () => ({
    content: [{ type: "text", text: JSON.stringify({
      messages: "Channel: #facebook-comments (" + channel + ")\n\n" + incoming,
      pagination_info: "There are no more messages available.\n",
    }) }],
  }));
  try {
    const owner = await t.login("Fredrik");
    const reserve = "scripted-legal-reserve";
    const reserveId = await t.scriptedModel(reserve);
    await db.update(models).set({ inputPricePerMTok: 10, outputPricePerMTok: 20 }).where(eq(models.id, reserveId));
    const rille = await owner.createBot(t, { name: "Rille - Relay & Social", selfCheck: "off", toolLoading: "all",
      standardFallbackModelId: await t.scriptedModel("scripted-rille-reserve"), startWithoutApps: true });
    const lalle = await owner.createBot(t, { name: "Lalle - Legal", instructions: legalRule,
      lightModelId: await t.scriptedModel(light), lightFallbackModelId: reserveId, selfCheck: "off", startWithoutApps: true });
    await db.insert(connectors).values({
      id: connectorId, name: "Slack Redaktionen", slug, authMode: "oauth", kind: "remote",
      iconInitial: "S", iconColor: "#123456", url: "https://mcp.slack.com/mcp",
    });
    await db.insert(connectorConnections).values({
      connectorId, userId: owner.user.id, status: "connected", connectedAt: new Date(now - five),
    });
    await db.insert(botConnectors).values({ botId: rille.id, connectorId, access: "read" });
    await db.insert(connectorTools).values({
      connectorId, name: tool, modelName, description: "Läs kanal", contentHash: "v1", reviewedHash: "v1",
      reviewed: true, toolClass: "read", categories: [], suggestedClass: "read", suggestedCategories: [],
      inputSchema: {
        type: "object", required: ["channel_id"], additionalProperties: false,
        properties: {
          channel_id: { type: "string" }, oldest: { type: "string" }, latest: { type: "string" }, cursor: { type: "string" },
          limit: { type: "integer", minimum: 1, maximum: 100 }, response_format: { type: "string", enum: ["concise"] },
        },
      },
    });
    const created = await owner.post<RoutineResponse>("/bots/" + rille.id + "/routines", {
      name: "Kommentarer", schedule: { kind: "interval", minutes: 5 }, delivery: "decision", task,
    });
    expect(created.status).toBe(201);
    const routineId = created.body.routine.id;
    const tick = async (text: string, elapsed = five, status = "completed", late = 0) => {
      incoming = text;
      now += elapsed + late;
      const before = slack.mock.calls.length;
      await routines.tick();
      await engine.idle();
      const history = await owner.get<RoutineRunsResponse>("/routines/" + routineId + "/runs");
      const record = history.body.runs[0]!;
      expect(record).toMatchObject({ status, trigger: late ? "catch_up" : "schedule", scheduledFor: new Date(now - late).toISOString() });
      expect(slack).toHaveBeenCalledTimes(before + 1);
      expect(slack.mock.calls[before]!.slice(0, 3)).toEqual([connectorId, owner.user.id, tool]);
      if (before) expect(slack.mock.calls[before]![3]).toMatchObject({ channel_id: channel, limit: 50, response_format: "concise" });
      const chat = await owner.get<MessagesResponse>("/bots/" + rille.id + "/messages");
      expect(chat.body.approvals).toEqual([]);
      return chat.body.messages;
    };
    try {
      // Establish the first successful channel read. Every subsequent tick must
      // use the verified cursor and never ask Rille to plan or summarise it again.
      t.script.push(
        { toolCalls: [{ name: modelName, args: { channel_id: channel, limit: 1, response_format: "concise" } }] },
        { text: "TYST" },
      );
      expect(await tick("")).toEqual([]);
      t.script.reset();
      const seen = new Date(Date.now() - 10_000);
      const comment = (text: string) => [
        "n8n <bot@example.test>: [" + seen.toISOString().slice(0, 19).replace("T", " ") + " UTC]",
        "> :speech_balloon: " + text, "> Rubrik på inlägget",
        "> :bust_in_silhouette:Test Läsare | TestNytt | *<https://www.facebook.com/123/posts/pfbid123|Länk>*",
      ].join("\n");
      expect(await tick(comment("Tack!"))).toEqual([]);
      expect(t.script.requests).toHaveLength(0);
      const catalog = vi.spyOn(gateway, "toolsForRun");
      const opinion = comment("Ursprungssvenskar lever hellre på bidrag än arbetar.");
      t.script.push({ text: JSON.stringify({ items: [{ id: 1, verdict: "leave", basis: "Inget individuellt utpekande." }] }) });
      expect(await tick(opinion + "\n\n" + opinion)).toEqual([]);
      expect(catalog).not.toHaveBeenCalled();
      catalog.mockRestore();
      expect(t.script.models).toEqual([light]);
      expect(t.script.offered).toEqual([[]]);
      const request = t.script.requests[0]!;
      expect(request.map(m => m.role)).toEqual(["system", "user"]);
      expect(request[0]!.content).toContain(legalRule);
      expect(JSON.parse(request[1]!.content!).items).toHaveLength(1);
      expect(JSON.stringify(request)).not.toMatch(/Test Läsare|facebook\.com|TestNytt|Rubrik på inlägget/u);

      const pins = { connectorId: randomUUID(), listHash: "list", postHash: "post", hideHash: "hide", taskHash: "task" };
      vi.spyOn(socialAccess, "pins").mockResolvedValue(pins);
      const threat = "Någon borde slå ihjäl de korrupta jävlarna!";
      const postId = "ff1234567890123456789012", platformPostId = "123_456", accountId = "test123";
      const from = { id: "9876543210", name: "Test Läsare" };
      const entry = { id: "456_789", message: threat, from, createdTime: seen.toISOString(), isHidden: false };
      const relay: string[] = [];
      const invoke = gateway.invoke.bind(gateway);
      vi.spyOn(gateway, "invoke").mockImplementation(async input => {
        const name = input.call.name;
        if (!name.startsWith("relay__")) return invoke(input);
        relay.push(name);
        const response = (body: unknown) => ({ kind: "result" as const, content: wrapToolResult(name, JSON.stringify(body)) });
        if (name === "relay__list_account_comments") return response({
          account: { slug: "testnytt", accountId }, comments: [{ ...entry, postId, platformPostId, parentCommentId: null, isFromPage: false }],
        });
        if (name === "relay__get_post_comments") return response({
          status: "success", meta: { platform: "facebook", postId: platformPostId, relayPostId: postId, accountId },
          comments: [{ ...entry, from: { ...from, isOwner: false }, platform: "facebook", url: "https://www.facebook.com/" + entry.id,
            replies: [], canHide: true, parentId: null }],
        });
        throw Error("Unexpected external action");
      });
      t.script.push({ text: JSON.stringify({ items: [{
        id: 1, verdict: "ask", recommendation: "hide", basis: "Det är oklart vem hotet riktas mot.", question: "Vill du dölja kommentaren?",
      }] }) });
      const cards = await tick(comment(threat));
      expect(t.script.models).toEqual([light, light]);
      expect(t.script.offered).toEqual([[], []]);
      expect(relay).toEqual(["relay__list_account_comments", "relay__get_post_comments"]);
      expect(cards).toHaveLength(1);
      expect(cards[0]!.text).toContain("Lalle föreslår att dölja");
      expect(cards[0]!.reportDecision?.options.map(o => o.id)).toEqual(["hide_comment", "keep_comment"]);
      // Lalle can use his own reserve without consuming or changing Rille's fallback.
      t.script.reset();
      const busy = { error: new ProviderError("http", "HTTP 429", "", 429, 1) };
      t.script.push(busy, busy, busy, busy, {
        text: JSON.stringify({ items: [{ id: 1, verdict: "leave", basis: "Inget individuellt utpekande." }] }),
        usage: { inputTokens: 200, outputTokens: 50 },
      });
      const quiet = await tick(opinion);
      expect(quiet.map(m => m.id)).toEqual(cards.map(m => m.id));
      expect(t.script.models).toEqual([light, light, light, light, reserve]);
      expect(t.script.offered.every(tools => !tools.length)).toBe(true);
      expect(t.script.requests.at(-1)).toEqual(t.script.requests[0]);
      const history = await owner.get<RoutineRunsResponse>("/routines/" + routineId + "/runs");
      const [run] = await db.select().from(runs).where(eq(runs.id, history.body.runs[0]!.runId!));
      expect(run).toMatchObject({ modelId: t.scriptedModelId, fallbackFromModelName: null, tokensIn: 200, tokensOut: 50 });
      expect(run!.costUsd).toBeCloseTo(0.003, 6);
      expect(run!.timings).toContainEqual(expect.objectContaining({ model: reserve, tokensIn: 200, tokensOut: 50 }));
      // Even if both scripted answers ask for the same internal hand-off,
      // neither the tool-free assessment nor the fallback may publish it.
      t.script.reset();
      const question = "Ska kommentaren skickas till Lalle Legal?";
      t.script.push(
        { text: JSON.stringify({ items: [{ id: 1, verdict: "ask", basis: "Osäker.", question }] }) },
        { text: "BESLUT: " + question },
      );
      const after = await tick(comment("Du är en lögnare!"));
      expect(t.script.models[0]).toBe(light);
      expect(after.map(m => m.id)).toEqual(cards.map(m => m.id));
      expect(JSON.stringify(after)).not.toContain(question);
      expect(relay).toEqual(["relay__list_account_comments", "relay__get_post_comments"]);
      expect((await owner.get<MessagesResponse>("/bots/" + lalle.id + "/messages")).body.messages).toEqual([]);

      // Both models exhausted. Keep the last completed Slack checkpoint and a
      // single warning, then recover automatically without editing the schedule.
      const notice = vi.spyOn(t.hub.ctx.notifications, "notify");
      const schedule = async () => (await db.select().from(schedules).where(eq(schedules.id, routineId)))[0]!;
      const original = await schedule();
      const lastRead = () => (slack.mock.calls.at(-1)![3] as { oldest: string }).oldest;
      let checkpoint = "";
      let elapsed = five;
      for (const delay of [5, 10, 20, 30, 30]) {
        t.script.reset();
        // A long wait on the final reserve must not lock out the channel for a week.
        t.script.push(...Array(7).fill(busy), delay === 30
          ? { error: new ProviderError("http", "HTTP 429", "", 429, 7 * 86400_000) } : busy);
        const messages = await tick(opinion, elapsed, "failed");
        expect(messages.map(m => m.id)).toEqual(cards.map(m => m.id));
        expect(t.script.models).toEqual([...Array(4).fill(light), ...Array(4).fill(reserve)]);
        checkpoint ||= lastRead();
        expect(lastRead()).toBe(checkpoint);
        elapsed = delay * 60_000;
        expect(await schedule()).toMatchObject({ status: "active", consecutiveFailures: 0,
          updatedAt: original.updatedAt, anchorAt: original.anchorAt, nextRunAt: new Date(now + elapsed) });
      }
      expect(notice.mock.calls.filter(([input]) => input.kind === "run_failed")).toHaveLength(1);
      t.script.reset();
      t.script.push({ text: JSON.stringify({ items: [{ id: 1, verdict: "leave", basis: "Inget individuellt utpekande." }] }) });
      await tick(opinion, elapsed);
      expect(lastRead()).toBe(checkpoint);
      expect((await schedule()).nextRunAt).toEqual(new Date(now + five));
      t.script.reset();
      t.script.push(...Array(8).fill(busy));
      await tick(opinion, five, "failed", 3 * 60_000);
      expect(lastRead()).not.toBe(checkpoint);
      expect((await schedule()).nextRunAt).toEqual(new Date(now + 2 * 60_000));
      // A misleading error message is not an HTTP 429. Keep normal failure handling.
      t.script.push({ error: new ProviderError("auth", "HTTP 429", "", 401) });
      await tick(opinion, 2 * 60_000, "failed");
      expect((await schedule()).consecutiveFailures).toBe(1);
    } finally {
      await owner.del("/routines/" + routineId);
    }
  } finally {
    await engine.idle();
    try { await db.delete(connectors).where(eq(connectors.id, connectorId)); }
    finally { await t.close(); vi.restoreAllMocks(); }
  }
}, 60_000);
