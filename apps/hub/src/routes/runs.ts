import {
  ActivityQuerySchema,
  type ActivityResponse,
  type RunDetailResponse,
  RunsQuerySchema,
  type RunsResponse,
  type StopRunResponse,
} from "@redaktionen/shared";
import { asc, desc, eq, getTableColumns, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { requireUser } from "../auth/sessions.js";
import type { AppContext } from "../context.js";
import { approvals, runs, toolCalls } from "../db/schema.js";
import { forbidden, notFound } from "../lib/errors.js";
import { paramId, parse } from "../lib/validate.js";
import { listActivity } from "../services/activity.js";
import { loadBot, loadOwnedBot } from "../services/bots.js";
import { type RunRow, toActivityEvent, toRun, toToolCall, type UserRow } from "../services/serialize.js";

export function registerRunRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  /** Runs contain tool arguments and so are owner-only (admins included: 404). */
  async function loadOwnRun(user: UserRow, id: string): Promise<RunRow> {
    const [run] = await db.select().from(runs).where(eq(runs.id, id));
    if (!run) throw notFound("Uppdraget");
    const bot = await loadBot(db, run.botId);
    if (bot.ownerId !== user.id) throw notFound("Uppdraget");
    return run;
  }

  app.get("/bots/:id/runs", async (req): Promise<RunsResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    const { limit, summary } = parse(RunsQuerySchema, req.query);
    // The conversation list does not use step timings or live model context. Keep the
    // parked exchange reference, and fetch complete measurements only on "Visa info".
    const select = summary ? db.select({
      ...getTableColumns(runs),
      state: sql<RunRow["state"]>`case when ${runs.status} = 'waiting_approval' then ${runs.state} else null end`,
      timings: sql<RunRow["timings"]>`null`,
    }) : db.select();
    const rows = await select.from(runs).where(eq(runs.botId, bot.id)).orderBy(desc(runs.createdAt)).limit(limit);
    return { runs: rows.map(toRun) };
  });

  app.get("/runs/:id", async (req): Promise<RunDetailResponse> => {
    const user = requireUser(req);
    const run = await loadOwnRun(user, paramId(req.params, "Uppdraget"));
    const [calls, waits] = await Promise.all([
      db.select().from(toolCalls).where(eq(toolCalls.runId, run.id)).orderBy(asc(toolCalls.createdAt)),
      db.select({ id: approvals.id, createdAt: approvals.createdAt, decidedAt: approvals.decidedAt })
        .from(approvals).where(eq(approvals.runId, run.id)),
    ]);
    return {
      run: toRun(run), toolCalls: calls.map((c) => toToolCall(c)),
      approvalTimes: waits.map((w) => ({
        id: w.id, createdAt: w.createdAt.toISOString(), decidedAt: w.decidedAt?.toISOString() ?? null,
      })),
    };
  });

  app.post("/runs/:id/stop", async (req): Promise<StopRunResponse> => {
    const user = requireUser(req);
    const run = await loadOwnRun(user, paramId(req.params, "Uppdraget"));
    await ctx.engine.stop(run.id, "user");
    const [after] = await db.select().from(runs).where(eq(runs.id, run.id));
    return { run: toRun(after!) };
  });

  /** A bot's activity log: owner or admin. Payloads hold no message or memory content. */
  app.get("/bots/:id/events", async (req): Promise<ActivityResponse> => {
    const user = requireUser(req);
    const bot = await loadBot(db, paramId(req.params, "Boten"));
    if (bot.ownerId !== user.id && user.role !== "admin") throw forbidden("Bara ägaren eller en admin kan se botens logg.");
    const q = parse(ActivityQuerySchema, req.query);
    const { rows, nextCursor } = await listActivity(db, {
      botId: bot.id,
      before: q.before,
      cursor: q.cursor,
      limit: q.limit,
      adminOnlyTypes: "exclude",
      types: q.types,
    });
    return { events: rows.map(toActivityEvent), nextCursor };
  });
}
