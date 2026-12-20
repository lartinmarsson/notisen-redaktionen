import { randomUUID } from "node:crypto";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { and, desc, eq, inArray } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import type { RoutineResponse } from "@redaktionen/shared";
import { newsFailure, publishedEdits } from "../src/automation/news-outcome.js";
import * as deskAccess from "../src/automation/desk-access.js";
import * as illustration from "../src/gateway/news-illustration.js";
import { bots, botConnectors, connectorConnections, connectors, connectorTools, exchanges, messages, routineRuns, runs, toolCalls, approvals } from "../src/db/schema.js";
import { grantNewsMandate } from "../src/gateway/news-mandate.js";
import { webFetchTool } from "../src/gateway/tools/web-fetch.js";
import { WebReads } from "../src/gateway/web-reads.js";
import { sha256 } from "../src/lib/crypto.js";
import { startHub } from "./support/harness.js";
import type { ScriptTurn } from "./support/scripted-provider.js";

// A real scheduler, two real agents and the normal gateway, with all I/O to model & apps replaced.
// One cycle includes late, failed, missing and recovered confirmations as well as quiet checks.
const days = process.env.STRINGER_NEWS_YEAR === "1" ? 365 : process.env.STRINGER_NEWS_MONTH === "1" ? 30 : 10;
const call = (name: string, args: Record<string, unknown> = {}): ScriptTurn => ({ toolCalls: [{ name, args }] });
it("checks scheduled newsroom work against connector receipts across simulated days", async () => {
  let now = Date.now();
  const fetch = webFetchTool.execute;
  const original = vi.spyOn(webFetchTool, "execute").mockImplementation(async (args, ctx) => {
    const webReads = new WebReads();
    webReads.pages.get = async () => ({ url: "https://news.example.test/1", text: "Verifierat besked från originalkällan.",
      title: null, description: null, contact: null, menuLinks: null, truncated: false });
    return fetch(args, { ...ctx, webReads });
  });
  const t = await startHub({ clock: { now: () => new Date(now) } });
  const { db, routines, connectors: apps, engine } = t.hub.ctx;
  const riks = randomUUID(), leif = randomUUID();
  const published = new Set<string>();
  const http: string[] = [];
  const picture = { src: "images/editorial/demo", caption: "Illustration", alt: "Skiss", credit: "Illustration: Notisens bildrobot" };
  const draw = vi.spyOn(illustration, "preparePicture").mockResolvedValue(picture);
  const active = vi.spyOn(deskAccess, "activeDesk").mockResolvedValue(undefined);
  let attached: unknown;
  let article = randomUUID();
  let visible: boolean | undefined = true;
  let failRead = false;
  let failDiscovery = false;
  let lostWrite: "create_article" | "publish_article" | "update_article" | undefined;
  vi.spyOn(apps.pool, "warm").mockResolvedValue(undefined);
  vi.spyOn(apps.pool, "listTools").mockResolvedValue([]);
  vi.spyOn(apps.pool, "callTool").mockImplementation(async (app, _owner, name, args) => {
    if (app !== riks && app !== leif) throw new Error("Unconfigured connector");
    http.push(name);
    if (name === "create_article") attached = args.image_ok ? args.image : undefined;
    if (failDiscovery && name === "search") throw new McpError(ErrorCode.RequestTimeout, "Discovery timed out");
    if (name === "get_article" && args.id !== article) throw new Error("Readback must match the current article");
    if (name === "get_article" && failRead) {
      failRead = false;
      return { isError: true, content: [{ type: "text", text: "PRIVATE CONNECTOR ERROR https://untrusted.example.test" }] };
    }
    if (name === "publish_article") {
      if (args.id !== article || published.has(article)) throw new Error("Unverified or duplicate article");
      published.add(article);
    }
    if (name === lostWrite) throw new McpError(ErrorCode.RequestTimeout, "PRIVATE CONNECTOR ERROR");
    const result = name === "search" ? { source: "https://news.example.test/1" }
      : { article: { id: article, status: published.has(article) ? "published" : "draft", category: "sverige", image: attached, image_ok: !!attached,
        visible_to_readers: published.has(article) ? visible : false, url: "https://notisen.se/sverige/test-" + article } };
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
    let count = 0, missing = 0, automatic = 0, quiet = 0, prevented = 0;
    for (let day = 0; day < days; day++) {
      active.mockResolvedValue(day === 0 ? { editor: target.id, owner: owner.user.id, since: now,
        social: randomUUID(), account: "c".repeat(24), pins: { riks__get_article: riks + "/1/abc" } } : undefined);
      now += 86_400_000;
      article = randomUUID();
      const empty = day % 10 === 5;
      failDiscovery = day % 10 === 7;
      const badSource = day % 10 === 6;
      const draftError = day % 10 === 3;
      // Public edits must work immediately after publishing and after readback.
      // A timeout on that edit cannot be resolved just by seeing the article.
      const correction = [0, 7].includes(day % 10) || day % 20 === 4;
      const refusedEdit = day % 20 === 9;
      lostWrite = draftError ? "create_article" : day % 10 === 2 ? "publish_article" :
        day % 20 === 4 ? "update_article" : undefined;
      const wrong = day % 10 === 1;
      const edit = wrong || day % 10 === 7;
      const noReadback = day % 5 === 0 || day % 5 === 2;
      const recovered = day % 10 === 9;
      failRead = day % 10 === 8 || recovered;
      visible = day % 10 === 2 ? undefined : day % 20 !== 14;
      const needsDecision = !visible || lostWrite === "update_article" || (failRead && !recovered);
      const event = "Verifierat besked " + day;
      const watch = [
        call("leif__search", { q: "myndigheter", limit: 3 }),
        ...(failDiscovery ? [call("web_fetch", { url: "https://news.example.test/1" })] : []),
        ...(empty ? [] : [call("hand_off", { recipient: target.id, summary: event + " https://news.example.test/1" })]),
        { text: "TYST" },
      ];
      const desk = [
        call("handoff_accept"),
        call("riks__create_article", { category: "sverige", status: "draft", author_slug: "test", title: event,
          ...(day === 0 ? { image_ok: false } : {}),
          sources: [{ name: "Test", title: event, time: "12.00", url: "https://news.example.test/" + (badSource ? "2" : "1") }] }),
        ...(edit ? [call("riks__update_article", { id: article, title: event + " efter kontroll" })] : []),
        ...(badSource || draftError ? [] : [call("riks__publish_article", { id: wrong ? randomUUID() : article })]),
        ...(correction && failDiscovery ? [call("riks__get_article", { id: article })] : []),
        ...(correction ? [call("riks__update_article", { id: article, title: event + " efter publiceringen" })] : []),
        ...(refusedEdit ? [call("riks__update_article", { id: article, status: "draft" })] : []),
        ...(badSource || wrong || draftError || noReadback ? [] : [call("riks__get_article", { id: article })]),
        ...(recovered ? [call("riks__get_article", { id: article })] : []),
        { text: "Klart" },
      ];
      t.script.reset();
      http.length = 0;
      for (let k = 0; k < 14; k++) t.script.push(messages =>
        (messages[0]?.content?.startsWith("Du är " + source.name) ? watch : desk).shift() ?? { text: "TYST" });
      await routines.tick();
      await engine.idle();
      const [latest] = await db.select().from(routineRuns).where(eq(routineRuns.routineId, routineId))
        .orderBy(desc(routineRuns.scheduledFor)).limit(1);
      const rows = await db.select({ tool: toolCalls.tool, outcome: toolCalls.outcome, error: toolCalls.error })
        .from(toolCalls).where(inArray(toolCalls.botId, [source.id, target.id])).orderBy(desc(toolCalls.createdAt)).limit(8);
      const info = JSON.stringify({ day, state: latest?.status, http, calls: rows.slice(-7) });
      if (day === 0) {
        expect(draw, info).toHaveBeenCalledTimes(1);
        expect(attached).toEqual(picture);
      }
      expect(http, info).toEqual(empty || badSource ? ["search"] : draftError ? ["search", "create_article"] :
        wrong ? ["search", "create_article", "update_article"] :
        ["search", "create_article", ...(edit ? ["update_article"] : []), "publish_article",
          ...(correction && failDiscovery ? ["get_article"] : []), ...(correction ? ["update_article"] : []),
          "get_article", ...(recovered ? ["get_article"] : [])]);
      expect(latest?.deliveredTo, info).toBe(needsDecision ? "decision" : null);
      expect(latest?.status, info).toBe(badSource || draftError || wrong || needsDecision || refusedEdit ? "failed" : "completed");
      if (!empty) {
        const [ex] = await db.select().from(exchanges).where(eq(exchanges.askerRunId, latest!.runId!));
        const edits = await publishedEdits(db, [ex!]);
        if (ex!.status === "completed") expect(ex!.statusMessage, info).toBe("Publicerad");
        expect(edits.get(ex!.targetRunId!), info).toBe(refusedEdit ? "blocked" : lostWrite === "update_article" ? "unconfirmed" : undefined);
        if (edits.size) {
          expect((await publishedEdits(db, [{ ...ex!, crossOwner: true }])).size).toBe(0);
          expect((await publishedEdits(db, [{ ...ex!, targetBotId: source.id }])).size).toBe(0);
        }
      }
      if (failDiscovery) {
        const reads = await db.select({ tool: toolCalls.tool, outcome: toolCalls.outcome })
          .from(toolCalls).where(eq(toolCalls.runId, latest!.runId!));
        expect(reads, info).toEqual(expect.arrayContaining([
          { tool: "leif__search", outcome: "error" }, { tool: "web_fetch", outcome: "ok" },
          { tool: "hand_off", outcome: "ok" },
        ]));
      }
      if (noReadback && !empty) automatic++;
      if (needsDecision) {
        expect(latest?.error).toContain("Läs tillbaka");
        missing++;
        if (day === 2) {
          // A duplicate end notification must not create another question.
          const [child] = await db.select({ run: runs }).from(runs)
            .innerJoin(exchanges, eq(exchanges.targetRunId, runs.id))
            .where(eq(exchanges.askerRunId, latest!.runId!));
          expect((await db.transaction(tx => newsFailure(tx, child!.run)))?.alert).toBeNull();
        }
      }
      const notices = await db.select().from(messages).where(and(eq(messages.runId, latest!.runId!),
        eq(messages.senderType, "bot"), eq(messages.kind, "chat")));
      expect(notices, info).toHaveLength(needsDecision ? 1 : 0);
      if (needsDecision) {
        expect(notices[0]).toMatchObject({ threadId: latest!.backgroundThreadId, routineId, senderBotId: source.id, important: true });
        expect(notices[0]?.text).toContain(article);
        if (lostWrite) expect(notices[0]?.text).toContain("kan ha gått igenom");
        expect(notices[0]?.text).not.toMatch(/PRIVATE|untrusted|Klart|Verifierat besked/);
        expect(notices[0]?.text.endsWith("?")).toBe(true);
      }
      expect(published.has(article), info).toBe(!empty && !wrong && !badSource && !draftError);
      if (empty) quiet++;
      else if (wrong || badSource || draftError) prevented++;
      else count++;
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
    console.log(JSON.stringify({ days, published: published.size, quiet, prevented, automatic, missing }));
  } finally {
    original.mockRestore();
    active.mockRestore();
    draw.mockRestore();
    await db.delete(connectors).where(inArray(connectors.id, [leif, riks]));
    await t.close();
  }
}, days > 30 ? 900_000 : 240_000);
