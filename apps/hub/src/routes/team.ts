import {
  type AdminBotResponse,
  AdminBotActionRequestSchema,
  AdminBotsActionRequestSchema,
  AdminBotsQuerySchema,
  type AdminBotsResponse,
  type AdminUserBotsResponse,
  type OkResponse,
  SetSubstituteRequestSchema,
  SubstituteApprovalsQuerySchema,
  type SubstituteApprovalsResponse,
  type SubstituteResponse,
  type SubstitutesResponse,
  TransferBotsRequestSchema,
  type TransferBotsResponse,
} from "@redaktionen/shared";
import { eq } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { requireAdmin, requireUser } from "../auth/sessions.js";
import type { AppContext } from "../context.js";
import { bots, users } from "../db/schema.js";
import { notFound } from "../lib/errors.js";
import { paramId, parse } from "../lib/validate.js";
import { loadBot, setBotStatus } from "../services/bots.js";
import { logActivity } from "../services/activity.js";
import { adminBot, adminBotsWhere, listAdminBots } from "../team/admin-bots.js";

/**
 * Milestone 8 step A: team management (admins: U-07, U-08) and substitutes (everyone: G-04).
 * Admin routes never return a bot's DM, memory, instructions, tools or connections (U-04).
 */
export function registerTeamRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  // ------------------------------------------------------------------ U-07: every bot

  app.get("/admin/bots", async (req): Promise<AdminBotsResponse> => {
    requireAdmin(req);
    return listAdminBots(db, parse(AdminBotsQuerySchema, req.query ?? {}));
  });

  async function oneBot(req: FastifyRequest) {
    const bot = await adminBot(db, paramId(req.params, "Boten"));
    if (!bot) throw notFound("Boten");
    return bot;
  }

  /** Admin pause and resume (the same as POST /bots/:id/pause, with the admin's row back). */
  async function setPaused(req: FastifyRequest, paused: boolean): Promise<AdminBotResponse> {
    const admin = requireAdmin(req);
    const bot = await loadBot(db, paramId(req.params, "Boten"));
    if (bot.paused !== paused) {
      await db.update(bots).set({ paused, updatedAt: new Date() }).where(eq(bots.id, bot.id));
      if (paused) await ctx.engine.stopBotRuns(bot.id, "paused");
      await logActivity(db, {
        actorType: "user",
        actorId: admin.id,
        type: paused ? "bot.paused" : "bot.resumed",
        objectType: "bot",
        objectId: bot.id,
        botId: bot.id,
        ownerId: bot.ownerId,
        payload: { byAdmin: true },
      });
      await setBotStatus(ctx, bot.id, "working");
      await ctx.transfers.publishAdmin(bot.id);
    }
    return { bot: await oneBot(req) };
  }

  app.post("/admin/bots/:id/pause", async (req) => setPaused(req, true));
  app.post("/admin/bots/:id/resume", async (req) => setPaused(req, false));

  async function archiveOne(req: FastifyRequest, archived: boolean): Promise<AdminBotResponse> {
    const admin = requireAdmin(req);
    const { overrideCap } = parse(AdminBotActionRequestSchema, req.body ?? {});
    const bot = await loadBot(db, paramId(req.params, "Boten"));
    const [row] = await ctx.transfers.setArchived(admin, [bot], archived, overrideCap);
    return { bot: row! };
  }

  app.post("/admin/bots/:id/archive", async (req) => archiveOne(req, true));
  app.post("/admin/bots/:id/unarchive", async (req) => archiveOne(req, false));

  // ------------------------------------------------------------------ U-08: a person's bots

  app.get("/admin/users/:id/bots", async (req): Promise<AdminUserBotsResponse> => {
    requireAdmin(req);
    const userId = paramId(req.params, "Personen");
    const [u] = await db.select({ id: users.id }).from(users).where(eq(users.id, userId));
    if (!u) throw notFound("Personen");
    return { bots: await adminBotsWhere(db, eq(bots.ownerId, userId)) };
  });

  app.post("/admin/users/:id/bots/transfer", async (req): Promise<TransferBotsResponse> => {
    const admin = requireAdmin(req);
    const input = parse(TransferBotsRequestSchema, req.body);
    return ctx.transfers.transfer(admin, paramId(req.params, "Personen"), input);
  });

  async function archiveMany(req: FastifyRequest, archived: boolean): Promise<AdminUserBotsResponse> {
    const admin = requireAdmin(req);
    const input = parse(AdminBotsActionRequestSchema, req.body);
    const list = await ctx.transfers.selectionFor(paramId(req.params, "Personen"), input);
    return { bots: await ctx.transfers.setArchived(admin, list, archived, input.overrideCap) };
  }

  app.post("/admin/users/:id/bots/archive", async (req) => archiveMany(req, true));
  app.post("/admin/users/:id/bots/unarchive", async (req) => archiveMany(req, false));

  // ------------------------------------------------------------------ G-04: substitutes

  app.get("/substitutes", async (req): Promise<SubstitutesResponse> => ctx.substitutes.listFor(requireUser(req)));

  app.put("/substitutes", async (req): Promise<SubstituteResponse> => {
    const user = requireUser(req);
    return { substitute: await ctx.substitutes.set(user, parse(SetSubstituteRequestSchema, req.body)) };
  });

  app.delete("/substitutes/:id", async (req): Promise<OkResponse> => {
    await ctx.substitutes.remove(requireUser(req), paramId(req.params, "Ersättaren"));
    return { ok: true };
  });

  app.get("/substitutes/approvals", async (req): Promise<SubstituteApprovalsResponse> => {
    const user = requireUser(req);
    const { status } = parse(SubstituteApprovalsQuerySchema, req.query ?? {});
    return { items: await ctx.substitutes.list(user, status) };
  });
}
