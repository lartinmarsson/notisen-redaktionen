import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import type { RoutineResponse } from "@redaktionen/shared";
import { bots, botConnectors, connectorConnections, connectors, connectorTools, routineRuns, toolCalls, approvals } from "../src/db/schema.js";
import { grantNewsMandate } from "../src/gateway/news-mandate.js";
import { sha256 } from "../src/lib/crypto.js";
import { startHub } from "./support/harness.js";
import type { ScriptTurn } from "./support/scripted-provider.js";

// A real scheduler, two real agents and the normal gateway, with all I/O to model & apps replaced.
// The long run is opt-in. The release gate still tests a successful and a refused handoff.
const days = process.env.STRINGER_NEWS_MONTH === "1" ? 30 : 2;
const call = (name: string, args: Record<string, unknown> = {}): ScriptTurn => ({ toolCalls: [{ name, args }] });
it("checks scheduled newsroom work against connector receipts across simulated days", async () => {
  let now = Date.now();
  const t = await startHub({ clock: { now: () => new Date(now) } });
  const { db, routines, connectors: apps, engine } = t.hub.ctx;
  const riks = randomUUID(), leif = randomUUID();
  const published = new Set<string>();
  const http: string[] = [];
  let article = randomUUID();
  vi.spyOn(apps.pool, "warm").mockResolvedValue(undefined);
  vi.spyOn(apps.pool, "listTools").mockResolvedValue([]);
  vi.spyOn(apps.pool, "callTool").mockImplementation(async (app, _owner, name, args) => {
    if (app !== riks && app !== leif) throw new Error("Unconfigured connector");
    http.push(name);
    if (name === "publish_article") {
      if (args.id !== article || published.has(article)) throw new Error("Unverified or duplicate article");
      published.add(article);
    }
    const result = name === "search" ? { source: "https://news.example.test/1" }
      : { article: { id: article, status: published.has(article) ? "published" : "draft", category: "sverige",
        visible_to_readers: published.has(article), url: "https://notisen.se/sverige/test-" + article } };
    return { content: [{ type: "text", text: JSON.stringify(result) }] };
  });
  try {
    const owner = await t.login("Martin");
    const options = { startWithoutApps: true };
    const source = await owner.createBot(t, { ...options, name: "Reporter " + leif.slice(0, 6) });
    const target = await owner.createBot(t, { ...options, name: "Editor " + riks.slice(0, 6) });
    // Autonomy is an owner update. Creating a bot always defaults to asking.
    await db.update(bots).set({ autonomy: "free", selfCheck: "off", toolLoading: "all" })
      .where(inArray(bots.id, [source.id, target.id]));
    await db.update(bots).set({ toolLoading: "search" }).where(eq(bots.id, target.id));
    for (const [connectorId, slug, url, names] of [
      [leif, "leif", "https://leif.srv1589190.hstgr.cloud/mcp", ["search"]],
      [riks, "riks", "https://notisen.se/api/mcp", ["get_article", "create_article", "update_article", "publish_article"]],
    ] as const) {
      await db.insert(connectors).values({ id: connectorId, name: slug, slug, authMode: "oauth", kind: "remote",
        iconInitial: "S", iconColor: "#123456", url });
      await db.insert(connectorConnections).values({ connectorId, userId: owner.user.id, status: "connected" });
      for (const botId of [source.id, target.id])
        await db.insert(botConnectors).values({ botId, connectorId, access: "read_write" });
      for (const name of names) {
        const toolClass = name === "get_article" ? "read" : "write";
        await db.insert(connectorTools).values({
          connectorId, name, modelName: slug + "__" + name, description: name,
          reviewed: true, reviewedHash: sha256(name), contentHash: sha256(name),
          toolClass, suggestedClass: toolClass, categories: toolClass === "read" ? [] : ["send_external"],
          suggestedCategories: [], inputSchema: { type: "object", properties: {}, additionalProperties: true },
        });
      }
    }
    const task = "Bevaka svenska nyheter i Leif och lämna ett verifierat tips till redaktören.";
    const created = await owner.post<RoutineResponse>("/bots/" + source.id + "/routines", {
      name: "Svenska nyheter", schedule: { kind: "interval", minutes: 1440 }, delivery: "decision", task,
    });
    expect(created.status).toBe(201);
    const routineId = created.body.routine.id;
    await grantNewsMandate(db, { ownerId: owner.user.id, routineId, sourceBotId: source.id, targetBotId: target.id,
      leifConnectorId: leif, riksConnectorId: riks, taskHash: sha256(task), category: "sverige", allowFollowups: true });
    let count = 0, missing = 0;
    for (let day = 0; day < days; day++) {
      now += 86_400_000;
      article = randomUUID();
      const wrong = day % 5 === 1;
      const noReadback = day === 2;
      const event = "Verifierat besked " + day;
      const watch = [
        call("leif__search", { q: "myndigheter", limit: 3 }),
        call("hand_off", { recipient: target.id, summary: event + " https://news.example.test/1" }),
        { text: "TYST" },
      ];
      const desk = [
        call("handoff_accept"),
        call("riks__create_article", { category: "sverige", status: "draft", author_slug: "test", title: event,
          sources: [{ name: "Test", title: event, time: "12.00", url: "https://news.example.test/1" }] }),
        call("riks__publish_article", { id: wrong ? randomUUID() : article }),
        ...(wrong || noReadback ? [] : [call("riks__get_article", { id: article })]),
        { text: "Klart" },
      ];
      t.script.reset();
      http.length = 0;
      for (let k = 0; k < 10; k++) t.script.push(messages =>
        (messages[0]?.content?.startsWith("Du är " + source.name) ? watch : desk).shift() ?? { text: "TYST" });
      await routines.tick();
      await engine.idle();
      const [latest] = (await db.select().from(routineRuns).where(eq(routineRuns.routineId, routineId)))
        .sort((a,b) => b.scheduledFor.getTime() - a.scheduledFor.getTime());
      const rows = await db.select({ tool: toolCalls.tool, outcome: toolCalls.outcome, error: toolCalls.error })
        .from(toolCalls).where(inArray(toolCalls.botId, [source.id, target.id]));
      const info = JSON.stringify({ day, state: latest?.status, http, calls: rows.slice(-7) });
      expect(http, info).toEqual(wrong ? ["search", "create_article"] :
        ["search", "create_article", "publish_article", ...(noReadback ? [] : ["get_article"])]);
      expect(!!latest?.deliveredTo, info).toBe(false);
      expect(latest?.status, info).toBe(wrong || noReadback ? "failed" : "completed");
      if (noReadback) {
        expect(latest?.error).toContain("Läs tillbaka");
        missing++;
      }
      expect(published.has(article), info).toBe(!wrong);
      if (!wrong) count++;
      for (let i=0; i<t.script.requests.length; i++) {
        const used = t.script.requests[i]![0]?.content?.startsWith("Du är " + source.name);
        expect(t.script.offered[i]).toContain(used ? "hand_off" : "handoff_accept");
        expect(t.script.offered[i]).toContain(used ? "leif__search" : "riks__create_article");
        expect(t.script.offered[i]).not.toContain("search_tools");
        expect(t.script.offered[i]).not.toContain("send_email");
      }
    }
    expect(published.size).toBe(count);
    // Other test files share the owner. Count every decision for either bot in this simulation.
    expect(await db.select().from(approvals).where(inArray(approvals.botId, [source.id, target.id]))).toHaveLength(0);
    console.log(JSON.stringify({ days, published: published.size, prevented: days - count, missing }));
  } finally {
    await db.delete(connectors).where(inArray(connectors.id, [leif, riks]));
    await t.close();
  }
}, 240_000);
