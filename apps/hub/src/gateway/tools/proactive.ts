import { and, count, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { approvals, bots, routines, runs, suggestions } from "../../db/schema.js";
import { STUCK_TEXT } from "../../collab/board.js";
import { formatStockholm } from "../../lib/time.js";
import { findBot } from "../../services/bots.js";
import { listModels } from "../../services/providers.js";
import { defineTool, type RegisteredTool, ToolError } from "../types.js";

/**
 * P-04: the scan's only writing tool. It stores a suggestion for the owner; nothing happens until
 * the owner accepts it. Offered and allowed only in a scan.
 */
export const createSuggestionTool: RegisteredTool = {
  ...defineTool({
    name: "create_suggestion",
    description:
      "Föreslå något för din ägare som du hittade under genomsökningen. Ingenting görs förrän ägaren godtar förslaget. " +
      "Skriv en kort rubrik, varför det spelar roll, vad du bygger det på (med länkar där det finns) och vad du föreslår att du gör. " +
      "Markera bara som brådskande om ägarens regel för brådskande säger det. Gäller förslaget ett inlägg på anslagstavlan: ange boardPostId.",
    schema: z.object({
      title: z.string().trim().min(3).max(200).describe("Kort rubrik."),
      why: z.string().trim().min(1).max(2000).describe("Varför det spelar roll för ägaren."),
      sources: z
        .array(z.object({ title: z.string().trim().min(1).max(300), url: z.string().trim().max(2000).optional() }))
        .max(10)
        .optional()
        .describe("Underlaget: vad du läste, med länk om det finns."),
      action: z.string().trim().min(1).max(2000).describe("Vad du föreslår att du gör om ägaren säger ja."),
      urgent: z.boolean().optional().describe("Brådskande – bara enligt ägarens regel för brådskande."),
      urgentReason: z.string().trim().max(500).optional().describe("Vilken del av ägarens regel som gör det brådskande."),
      importance: z.number().int().min(1).max(3).optional().describe("Hur viktigt: 1 (lite), 2 (standard), 3 (mycket)."),
      boardPostId: z.string().uuid().optional().describe("Inlägget på anslagstavlan som förslaget gäller."),
      proposeSources: z.boolean().optional().describe("Endast när genomsökningen ber om nya bevakningskällor. Ange de 1–3 lästa sidorna i sources."),
    }),
    // It only stores a proposal for the owner; the scan's one exception to read-only (P-02).
    toolClass: "write",
    categories: [],
    statusLine: () => "Skriver ett förslag …",
    summarize: (a) => `Förslag till ägaren: ${a.title}`,
    async execute(args, ctx) {
      const [run] = await ctx.app.db.select({ trigger: runs.trigger }).from(runs).where(eq(runs.id, ctx.runId));
      if (run?.trigger !== "scan") throw new ToolError("Förslag kan bara göras under en genomsökning.", { code: "scan_only" });
      return ctx.app.suggestions.createFromScan(ctx.botId, ctx.runId, {
        title: args.title,
        why: args.why,
        sources: (args.sources ?? []).map((s) => ({ title: s.title, url: s.url?.trim() || null })),
        action: args.action,
        urgent: args.urgent ?? false,
        urgentReason: args.urgentReason?.trim() || null,
        importance: args.importance ?? 2,
        boardPostId: args.boardPostId ?? null,
        proposeSources: args.proposeSources,
      }, ctx.webReads);
    },
  }),
  onlyInScan: true,
  defaultRule: "allow",
};

const STATUS: Record<string, string> = { idle: "ledig", working: "arbetar", waiting: "väntar på godkännande", error: "fel" };
const TRIGGER: Record<string, string> = {
  message: "meddelande",
  exchange: "fråga från bot",
  handoff: "överlämning",
  board_post: "inlägg",
  group_turn: "gruppchatt",
  group_routing: "gruppchatt",
  routine: "rutin",
  webhook: "webhook",
  scan: "genomsökning",
  suggestion: "förslag",
  brief: "morgonbrief",
  board_trigger: "tavla",
};

/**
 * B-17: the main bot's overview of its owner's own bots (never colleagues'). It distributes work
 * with hand_off and ask_bot, which already exist.
 */
export const teamOverviewTool: RegisteredTool = {
  ...defineTool({
    name: "team_overview",
    description:
      "Överblick över din ägares egna bots: modell, webbläsare, status, senaste uppdrag, öppna godkännanden, rutiner, förslag och fastnade ärenden. " +
      "Bara huvudboten har verktyget. Fördela arbete med hand_off eller ask_bot.",
    schema: z.object({
      fokus: z.enum(["oversikt", "avvikelser"]).optional().describe("Avvikelser ger bara hinder, fel och väntande beslut."),
    }),
    toolClass: "read",
    categories: [],
    statusLine: () => "Tittar på teamet …",
    summarize: () => "Överblick över ägarens bots",
    async execute(_args, ctx) {
      const { db } = ctx.app;
      const self = await findBot(db, ctx.botId);
      if (!self?.isPrimary) throw new ToolError("Bara huvudboten har överblicken.", { code: "primary_only" });
      // Retrieve just the latest status per bot with the (bot_id, created_at) index.
      // Never pull chat state or transcripts into an overview.
      const recentRun = db.select({ trigger: runs.trigger, status: runs.status, endedAt: runs.endedAt })
        .from(runs).where(eq(runs.botId, bots.id)).orderBy(desc(runs.createdAt)).limit(1).as("recent_run");
      const own = await db
        .select({ id: bots.id, name: bots.name, label: bots.label, area: bots.area, modelId: bots.modelId,
          browserEnabled: bots.browserEnabled, paused: bots.paused, status: bots.status,
          lastTrigger: recentRun.trigger, lastStatus: recentRun.status, lastEnd: recentRun.endedAt })
        .from(bots)
        .leftJoinLateral(recentRun, sql`true`)
        .where(and(eq(bots.ownerId, self.ownerId), eq(bots.archived, false)))
        .orderBy(bots.createdAt);
      const ids = own.map((b) => b.id);
      const attention = _args.fokus === "avvikelser";
      const from = new Date(ctx.app.clock.now().getTime() - 86400_000);
      const [pending, routineRows, open, failures, models, stuck] = await Promise.all([
        db
          .select({ botId: approvals.botId, summary: approvals.summary })
          .from(approvals)
          .where(and(inArray(approvals.botId, ids), eq(approvals.status, "pending"))),
        attention ? [] : db.select({ botId: routines.botId, name: routines.name, schedule: routines.schedule, status: routines.status, nextRunAt: routines.nextRunAt })
          .from(routines).where(inArray(routines.botId, ids)),
        db.select({ botId: suggestions.botId, n: count() }).from(suggestions)
          .where(and(inArray(suggestions.botId, ids), eq(suggestions.status, "open"))).groupBy(suggestions.botId),
        attention ? db.select({ botId: runs.botId, n: count() }).from(runs)
          .where(and(inArray(runs.botId, ids), eq(runs.status, "failed"), gte(runs.createdAt, from))).groupBy(runs.botId) : [],
        attention ? [] : listModels(db, { onlyUsable: false }),
        ctx.app.board.stuckTasksFor(self.ownerId),
      ]);
      const modelNames = new Map(models.map((m) => [m.id, m.displayName]));
      const openByBot = new Map(open.map((s) => [s.botId, s.n]));
      const errorsByBot = new Map(failures.map((s) => [s.botId, s.n]));
      const lines = [`Din ägares bots (${own.length}):`];
      for (const b of own) {
        const last = b.lastTrigger ? { trigger: b.lastTrigger, status: b.lastStatus, endedAt: b.lastEnd } : null;
        const cards = pending.filter((p) => p.botId === b.id);
        const openSuggestions = openByBot.get(b.id) ?? 0;
        const failed = errorsByBot.get(b.id) ?? 0;
        if (attention) {
          if (failed || cards.length || openSuggestions || b.status === "error" || b.paused) {
            lines.push(`- ${b.name} · ${b.paused ? "pausad" : (STATUS[b.status] ?? b.status)} · ${failed} misslyckade uppdrag senaste dygnet · ${cards.length} godkännanden · ${openSuggestions} öppna förslag`);
          }
          continue;
        }
        const rs = routineRows.filter((r) => r.botId === b.id && r.schedule.kind !== "once");
        const active = rs.filter((r) => r.status === "active" && r.nextRunAt).sort((x, y) => x.nextRunAt!.getTime() - y.nextRunAt!.getTime());
        lines.push(
          [
            `- ${b.name}${b.id === self.id ? " (du)" : ""}${b.label ? ` – ${b.label}` : ""}${b.area ? ` – område: ${b.area}` : ""}`,
            `  Modell: ${(b.modelId && modelNames.get(b.modelId)) || "ingen"}. Webbläsare: ${b.browserEnabled ? "på" : "av"}`,
            `  Status: ${b.paused ? "pausad" : (STATUS[b.status] ?? b.status)}`,
            `  Senaste uppdrag: ${last ? `${TRIGGER[last.trigger] ?? last.trigger}, ${last.status}${last.endedAt ? `, ${formatStockholm(last.endedAt)}` : ""}` : "inga ännu"}`,
            `  Öppna godkännanden: ${cards.length}${cards.length ? ` (${cards.map((c) => c.summary.split("\n")[0]).join("; ")})` : ""}`,
            `  Rutiner: ${rs.length}${active[0] ? `, nästa: ${active[0].name} ${formatStockholm(active[0].nextRunAt!)}` : ""}`,
            `  Öppna förslag: ${openSuggestions}`,
          ].join("\n"),
        );
      }
      // Tasks ("ärenden") that are stuck and concern the owner: created by them, or one of their bots works on or checks it.
      if (attention && lines.length === 1 && !stuck.length) lines.push("Inga avvikelser hittades.");
      if (stuck.length) {
        lines.push(`Fastnade ärenden (${stuck.length}):`);
        for (const { row, reason } of stuck.slice(0, 15)) {
          // Only titles the owner (or an untainted bot of theirs) wrote; others' text stays out of the overview (G-07).
          const title = !row.tainted && row.authorUserId === self.ownerId ? ` ${row.title.replace(/\s+/g, " ").slice(0, 120)}` : "";
          lines.push(`- #${row.taskNumber}${title} – ${STUCK_TEXT[reason]}${row.takenByBotName ? `, ansvarig ${row.takenByBotName}` : ""}`);
        }
      }
      return lines.join("\n");
    },
  }),
  onlyPrimary: true,
};
