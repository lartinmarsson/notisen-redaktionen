import { randomUUID } from "node:crypto";
import type { MessagesResponse, RoutineResponse, RoutineRunsResponse, RunDetailResponse } from "@redaktionen/shared";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { botConnectors, connectorConnections, connectors, connectorTools, routines as storedRoutines } from "../src/db/schema.js";
import { startHub } from "./support/harness.js";

const quarter = 15 * 60_000;
const channel = "C0123456789";
const label = "#facebook-comments";
const tool = "slack_read_channel";
const bulletin = "Biblioteket öppnar en timme senare i morgon.";
const choice = "Två tider för intervjun är lediga.";
const question = "Ska vi välja förmiddagstiden för intervjun?";

// A busy two-hour shift. Only the counts are from traffic, never messages or identities.
const shift = [3, 4, 5, 9, 5, 4, 7, 7, 6, 5, 4, 6, 4, 5, 5, 9, 11, 5, 8, 6, 8, 7, 7, 7];
const disputed = "Två källor ger olika besked om skolan. Ska vi vänta med publicering?";
it.each([["updates", 15], ["decision", 15], ["decision", 5]] as const)(
  "Slack watch (%s every %i min) reads once, skips the model on empty intervals and posts only relevant news",
  async (delivery, minutes) => {
    let now = Date.parse("2024-01-16T08:00:00Z");
    const t = await startHub({ clock: { now: () => new Date(now) } });
    const { db, engine, routines, connectors: service } = t.hub.ctx;
    const connectorId = randomUUID();
    const slug = "watch" + connectorId.slice(0, 8);
    const modelName = slug + "__" + tool;
    let incoming = "";
    let multiplePages = false;
    // The canonical address is only an identity field in the local database. Stub the
    // transport before the connector exists, including discovery and session warming.
    vi.spyOn(service.pool, "warm").mockResolvedValue(undefined);
    vi.spyOn(service.pool, "listTools").mockResolvedValue([]);
    const read = vi.spyOn(service.pool, "callTool").mockImplementation(async (_id, _owner, _tool, args) => {
      const more = multiplePages && !args.cursor;
      return { content: [{ type: "text", text: JSON.stringify({
        messages: "Channel: " + label + " (" + channel + ")\n\n" + (more ? "Sida ett" : incoming),
        pagination_info: more ? "There are more messages available. To view the next page, use cursor: \x60page2\x60\n"
          : "There are no more messages available.\n",
      }) }] };
    });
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
            channel_id: { type: "string" }, oldest: { type: "string" }, latest: { type: "string" }, cursor: { type: "string" },
            limit: { type: "integer", minimum: 1, maximum: 100 }, response_format: { type: "string", enum: ["concise"] },
          },
        },
      });
      const created = await owner.post<RoutineResponse>(`/bots/${bot.id}/routines`, {
        name: "Kommentarer", schedule: { kind: "interval", minutes }, delivery,
        task: "Kolla Slack " + label + (delivery === "decision" ? " (" + channel + "). Läs bara." : ""),
      });
      expect(created.status).toBe(201);
      const routineId = created.body.routine.id;
      try {
        let previousStart: string | null = null;
        const delivered: string[] = [];
        // Establish a real successful read, then vary the gaps between new items.
        // The last hit repeats the same decision/news and must not create another alert.
        const busy = minutes === 5;
        const intervals = busy ? ["", ...shift.map((count, i) => Array.from({ length: count }, (_, n) =>
          i === 15 && n === 0 ? "En uppgift om skolans öppettider motsägs av kommunen." :
          `Kommentar ${i}.${n} · När går bussen?`).join("\n"))] : ["", "", "", bulletin, "", choice, "", "", "", choice];
        for (const [i, text] of intervals.entries()) {
          now += minutes * 60_000;
          incoming = text;
          multiplePages = !busy && i === 5;
          const readsBefore = read.mock.calls.length;
          const before = t.script.requests.length;
          const notice = busy ? (i === 16 ? disputed : "") : delivery === "updates" ? text : text === choice ? question : "";
          const publish = !!notice && !delivered.includes(notice);
          if (i === 0) {
            t.script.push(
              { toolCalls: [{ name: modelName, args: { channel_id: channel, limit: 1, response_format: "concise" } }] },
              { text: "TYST" },
            );
          } else if (text) {
            const marker = delivery === "updates" ? "NYTT: " : "BESLUT: ";
            const noise = ["TYST", "BESLUT: Läsaren frågar ”När går bussen?”",
              "BESLUT: Inget i de nya kommentarerna kräver ditt beslut.", "NYTT: Nya kommentarer."];
            t.script.push({ chunks: notice ? [marker, notice] : busy ? [noise[i % noise.length]!] : ["TYST"] });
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
          const pages = multiplePages ? 2 : 1;
          expect(toolCalls).toHaveLength(pages);
          for (const row of toolCalls) expect(row).toMatchObject({ tool: modelName, connectorId, toolClass: "read", outcome: "ok" });
          expect(read).toHaveBeenCalledTimes(readsBefore + pages);
          expect(read.mock.calls[readsBefore]!.slice(0, 3)).toEqual([connectorId, owner.user.id, tool]);
          if (previousStart) {
            const args = {
              channel_id: channel, oldest: String(Date.parse(previousStart) / 1000),
              latest: (Date.parse(run.startedAt!) / 1000).toFixed(3) + "001", limit: 50, response_format: "concise",
            };
            expect(read.mock.calls[readsBefore]![3]).toEqual(args);
            if (multiplePages) expect(read.mock.calls[readsBefore + 1]![3]).toEqual({ ...args, cursor: "page2" });
          }
          expect(run.startedAt).not.toBeNull();
          previousStart = run.startedAt;
          expect(t.script.requests.length - before).toBe(i === 0 ? 2 : text ? 1 : 0);
          if (i > 0 && !text) {
            expect(run).toMatchObject({ tokensIn: 0, tokensOut: 0, costUsd: 0 });
            expect(record.costUsd).toBe(0);
          } else {
            expect(record.costUsd).toBeGreaterThan(0);
            // Slack's message list is a JSON string inside the tool result.
            if (text) expect(t.script.requests.at(-1)?.some((m) =>
              m.role === "tool" && m.content.includes(JSON.stringify(text).slice(1, -1)))).toBe(true);
            if (text && delivery === "decision") {
              expect(t.script.offered.at(-1)).toEqual([]);
              expect(t.script.requests.at(-1)?.[0]?.content).toContain("tyst läsbevakning");
              expect(t.script.requests.at(-1)?.some(m => m.role === "user" && m.content.includes("BESLUT:"))).toBe(true);
            }
            if (text && delivery === "updates") expect(t.script.offered.at(-1)).toContain(modelName);
          }
          if (publish) delivered.push(notice);
          const chat = await owner.get<MessagesResponse>(`/bots/${bot.id}/messages`);
          expect(chat.body.approvals).toEqual([]);
          expect(chat.body.messages).toMatchObject(delivered.map((body) => ({
            senderType: "bot", senderBotId: bot.id, kind: "chat", text: body, routineId,
          })));
        }
        expect(delivered).toEqual(busy ? [disputed] : delivery === "updates" ? [bulletin, choice] : [question]);
        if (busy) {
          expect(shift.reduce((sum, n) => sum + n, 0)).toBe(147);
          expect(t.script.remaining).toBe(0);
          return;
        }
        // Same proven channel, now with an explicit private, read-only socket watch.
        // No real token or Socket Mode connection: wake the scheduler locally.
        const bindingId = "A12345678:T12345678:" + channel + ":" + randomUUID();
        await db.update(storedRoutines).set({
          slackWatchId: bindingId, slackWatchTokenEnc: "fixture",
          task: `Kolla Slack ${label} (${channel}). Läs bara. Meddela mig i min tråd om nya meddelanden.`,
        }).where(eq(storedRoutines.id, routineId));
        for (const response of ["", "TYST", "Ogiltig rapport", "NYTT: " + bulletin]) {
          incoming = response ? "Privat läsartext https://example.test/secret" : "";
          if (response) t.script.push({ text: response });
          expect(await routines.wakeSlack({
            routineId, ownerId: owner.user.id, botId: bot.id, channel, bindingId, ts: (Date.now() / 1000).toFixed(3) + "001",
          })).toBe("queued");
          await engine.idle();
          const fallback = delivery === "updates" && !!response && !response.startsWith("NYTT:");
          const [latest] = (await owner.get<RoutineRunsResponse>(`/routines/${routineId}/runs`)).body.runs;
          expect(latest).toMatchObject({ trigger: "slack", status: "completed", deliveredTo: fallback ? "updates" : null });
          if (fallback) {
            const run = await owner.waitForRun(latest!.runId!);
            const time = new Date(run.startedAt!).toLocaleTimeString("sv-SE", { timeZone: "Europe/Stockholm" });
            delivered.push(`Nytt i [Slack-kanalen](https://app.slack.com/archives/${channel}) vid kontrollen kl. ${time}.`);
          }
          const chat = await owner.get<MessagesResponse>(`/bots/${bot.id}/messages`);
          expect(chat.body.messages.map(m => m.text)).toEqual(delivered);
        }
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
