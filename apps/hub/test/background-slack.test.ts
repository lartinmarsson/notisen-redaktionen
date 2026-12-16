import { randomUUID } from "node:crypto";
import type { MessagesResponse, RoutineResponse, RoutineRunsResponse, RunDetailResponse } from "@redaktionen/shared";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { botConnectors, connectorConnections, connectors, connectorTools } from "../src/db/schema.js";
import { startHub } from "./support/harness.js";

const quarter = 15 * 60_000;
const channel = "C0123456789";
const label = "#facebook-comments";
const tool = "slack_read_channel";
const bulletin = "Biblioteket öppnar en timme senare i morgon.";
const choice = "Två tider för intervjun är lediga.";
const question = "Ska vi välja förmiddagstiden för intervjun?";

it.each(["updates", "decision"] as const)(
  "Slack quarter-hour watch (%s) reads once, skips the model on empty intervals and posts only relevant news",
  async (delivery) => {
    let now = Date.parse("2024-01-16T08:00:00Z");
    const t = await startHub({ clock: { now: () => new Date(now) } });
    const { db, engine, routines, connectors: service } = t.hub.ctx;
    const connectorId = randomUUID();
    const slug = "watch" + connectorId.slice(0, 8);
    const modelName = slug + "__" + tool;
    let incoming = "";
    // The canonical address is only an identity field in the local database. Stub the
    // transport before the connector exists, including discovery and session warming.
    vi.spyOn(service.pool, "warm").mockResolvedValue(undefined);
    vi.spyOn(service.pool, "listTools").mockResolvedValue([]);
    const read = vi.spyOn(service.pool, "callTool").mockImplementation(async () => ({
      content: [{ type: "text", text: JSON.stringify({
        messages: `Channel: ${label} (${channel})\n\n${incoming}`,
        pagination_info: "There are no more messages available.\n",
      }) }],
    }));
    try {
      const owner = await t.login("Martin");
      const bot = await owner.createBot(t, { selfCheck: "off", toolLoading: "all", startWithoutApps: true });
      await db.insert(connectors).values({
        id: connectorId, name: "Slack " + slug, slug, authMode: "oauth", kind: "remote",
        iconInitial: "S", iconColor: "#123456", url: "https://mcp.slack.com/mcp",
      });
      await db.insert(connectorConnections).values({
        connectorId, userId: owner.user.id, status: "connected", connectedAt: new Date(now - quarter),
      });
      await db.insert(botConnectors).values({ botId: bot.id, connectorId, access: "read" });
      await db.insert(connectorTools).values({
        connectorId, name: tool, modelName, description: "Läs kanal", contentHash: "v1", reviewedHash: "v1",
        reviewed: true, toolClass: "read", categories: [], suggestedClass: "read", suggestedCategories: [],
        inputSchema: {
          type: "object", required: ["channel_id"], additionalProperties: false,
          properties: {
            channel_id: { type: "string" }, oldest: { type: "string" },
            limit: { type: "integer", minimum: 1, maximum: 100 }, response_format: { type: "string", enum: ["concise"] },
          },
        },
      });
      const created = await owner.post<RoutineResponse>(`/bots/${bot.id}/routines`, {
        name: "Kvartskontroll", schedule: { kind: "interval", minutes: 15 }, delivery, task: "Kolla Slack " + label,
      });
      expect(created.status).toBe(201);
      const routineId = created.body.routine.id;
      try {
        let previousStart: string | null = null;
        const delivered: string[] = [];
        // Establish a real successful read, then vary the gaps between new items.
        // The last hit repeats the same decision/news and must not create another alert.
        const intervals = ["", "", "", bulletin, "", choice, "", "", "", choice];
        for (const [i, text] of intervals.entries()) {
          now += quarter;
          incoming = text;
          const before = t.script.requests.length;
          const notice = delivery === "updates" ? text : text === choice ? question : "";
          const publish = !!notice && !delivered.includes(notice);
          if (i === 0) {
            t.script.push(
              { toolCalls: [{ name: modelName, args: { channel_id: channel, limit: 1, response_format: "concise" } }] },
              { text: "TYST" },
            );
          } else if (text) {
            const marker = delivery === "updates" ? "NYTT: " : "BESLUT: ";
            t.script.push({ chunks: notice ? [marker, notice] : ["TYST"] });
          }
          await routines.tick();
          await engine.idle();

          const history = await owner.get<RoutineRunsResponse>(`/routines/${routineId}/runs`);
          expect(history.body.runs).toHaveLength(i + 1);
          const record = history.body.runs[0]!;
          expect(record).toMatchObject({
            status: "completed", trigger: "schedule", scheduledFor: new Date(now).toISOString(),
            deliveredTo: publish ? delivery : null,
          });
          const detail = await owner.get<RunDetailResponse>("/runs/" + record.runId);
          const { run, toolCalls } = detail.body;
          expect(run).toMatchObject({ trigger: "routine", triggerMessageId: null, status: "completed" });
          expect(toolCalls).toMatchObject([{ tool: modelName, connectorId, toolClass: "read", outcome: "ok" }]);
          expect(read).toHaveBeenCalledTimes(i + 1);
          expect(read.mock.calls[i]!.slice(0, 3)).toEqual([connectorId, owner.user.id, tool]);
          if (previousStart) {
            expect(read.mock.calls[i]![3]).toEqual({
              channel_id: channel, oldest: String(Date.parse(previousStart) / 1000), limit: 50, response_format: "concise",
            });
          }
          expect(run.startedAt).not.toBeNull();
          previousStart = run.startedAt;
          expect(t.script.requests.length - before).toBe(i === 0 ? 2 : text ? 1 : 0);
          if (i > 0 && !text) {
            expect(run).toMatchObject({ tokensIn: 0, tokensOut: 0, costUsd: 0 });
            expect(record.costUsd).toBe(0);
          } else {
            expect(record.costUsd).toBeGreaterThan(0);
            if (text) expect(t.script.requests.at(-1)?.some((m) => m.role === "tool" && m.content.includes(text))).toBe(true);
          }
          if (publish) delivered.push(notice);
          const chat = await owner.get<MessagesResponse>(`/bots/${bot.id}/messages`);
          expect(chat.body.approvals).toEqual([]);
          expect(chat.body.messages).toMatchObject(delivered.map((body) => ({
            senderType: "bot", senderBotId: bot.id, kind: "chat", text: body, routineId,
          })));
        }
        expect(delivered).toEqual(delivery === "updates" ? [bulletin, choice] : [question]);
        expect(t.script.remaining).toBe(0);
      } finally {
        await owner.del("/routines/" + routineId);
      }
    } finally {
      await engine.idle();
      try { await db.delete(connectors).where(eq(connectors.id, connectorId)); }
      finally { await t.close(); }
    }
  },
  60_000,
);
