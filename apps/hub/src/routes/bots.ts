import {
  type BotPublicResponse,
  type BotResponse,
  type BotsResponse,
  type BotToolResponse,
  type BotToolsResponse,
  type ColleagueBotsResponse,
  CreateBotRequestSchema,
  DeleteBotRequestSchema,
  DuplicateBotRequestSchema,
  type DuplicateBotResponse,
  InstructionTemplateQuerySchema,
  type InstructionTemplateResponse,
  type OkResponse,
  UpdateBotRequestSchema,
  UpdateToolRuleRequestSchema,
} from "@redaktionen/shared";
import { and, asc, desc, eq, inArray, isNull, ne } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { requireUser } from "../auth/sessions.js";
import { ruleAllowed } from "../gateway/gateway.js";
import type { AppContext } from "../context.js";
import { bots, threadParticipants, threads, users } from "../db/schema.js";
import { AppError, badRequest, conflict, forbidden, notFound } from "../lib/errors.js";
import { paramId, parse } from "../lib/validate.js";
import { logActivity } from "../services/activity.js";
import {
  activeBotCount,
  assertTierSettings,
  assertUsableModel,
  createBot,
  isUniqueViolation,
  loadBot,
  loadOwnedBot,
  markThreadRead,
  privateThreadId,
  publishBot,
  setBotStatus,
  toBotView,
} from "../services/bots.js";
import { getSettings } from "../services/settings.js";
import { setInstructions } from "../improvement/instructions.js";
import { type BotRow, toBotPublic, type UserRow } from "../services/serialize.js";
import { duplicateBot } from "../services/duplicate.js";
import { instructionTemplate } from "../services/instruction-template.js";

export function registerBotRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  async function log(user: UserRow, bot: BotRow, type: Parameters<typeof logActivity>[1]["type"], payload = {}) {
    await logActivity(db, {
      actorType: "user",
      actorId: user.id,
      type,
      objectType: "bot",
      objectId: bot.id,
      botId: bot.id,
      ownerId: bot.ownerId,
      payload,
    });
  }

  app.get("/bots", async (req): Promise<BotsResponse> => {
    const user = requireUser(req);
    const rows = await db.select().from(bots).where(eq(bots.ownerId, user.id)).orderBy(desc(bots.isPrimary), desc(bots.pinned), asc(bots.name));
    return { bots: await Promise.all(rows.map((b) => toBotView(db, b))) };
  });

  app.get("/bots/colleagues", async (req): Promise<ColleagueBotsResponse> => {
    const user = requireUser(req);
    const rows = await db
      .select({ bot: bots, ownerName: users.name })
      .from(bots)
      .innerJoin(users, eq(users.id, bots.ownerId))
      .where(and(ne(bots.ownerId, user.id), eq(bots.archived, false), isNull(users.deactivatedAt)))
      .orderBy(asc(users.name), asc(bots.name));
    return { bots: rows.map((r) => toBotPublic(r.bot, r.ownerName)) };
  });

  app.post("/bots", async (req, reply): Promise<BotResponse> => {
    const user = requireUser(req);
    const input = parse(CreateBotRequestSchema, req.body);
    const bot = await createBot(ctx, user, input);
    reply.code(201);
    return { bot: await toBotView(db, bot) };
  });

  /** B-02 (M8 step B): a suggested instruction from area and label; a fixed template, no model call. */
  app.get("/bots/instruction-template", async (req): Promise<InstructionTemplateResponse> => {
    requireUser(req);
    return { instructions: instructionTemplate(parse(InstructionTemplateQuerySchema, req.query ?? {})) };
  });

  /** B-14 (M8 step B): the owner copies a bot (see services/duplicate.ts for what is copied). */
  app.post("/bots/:id/duplicate", async (req, reply): Promise<DuplicateBotResponse> => {
    const user = requireUser(req);
    const input = parse(DuplicateBotRequestSchema, req.body ?? {});
    const res = await duplicateBot(ctx, user, paramId(req.params, "Boten"), input);
    reply.code(201);
    return res;
  });

  app.get("/bots/:id", async (req): Promise<BotResponse | BotPublicResponse> => {
    const user = requireUser(req);
    const bot = await loadBot(db, paramId(req.params, "Boten"));
    if (bot.ownerId === user.id) return { bot: await toBotView(db, bot) };
    const [owner] = await db.select({ name: users.name }).from(users).where(eq(users.id, bot.ownerId));
    return { publicBot: toBotPublic(bot, owner?.name ?? "") };
  });

  app.patch("/bots/:id", async (req): Promise<BotResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    const input = parse(UpdateBotRequestSchema, req.body);
    if (input.modelId && input.modelId !== bot.modelId) await assertUsableModel(db, input.modelId);
    await assertTierSettings(db, input);
    // One lock at a time: setting one clears the other.
    if (input.lockedTier) input.lockedModelId = null;
    if (input.lockedModelId) input.lockedTier = null;
    let updated: BotRow;
    try {
      updated = await db.transaction(async (tx) => {
        if (input.isPrimary) await tx.update(bots).set({ isPrimary: false }).where(eq(bots.ownerId, user.id));
        // L-06: every change of the instruction is a version (who, when; can be restored).
        const { instructions, ...rest } = input;
        if (instructions !== undefined) await setInstructions(tx, bot.id, instructions, { change: "updated", authorId: user.id });
        const [row] = await tx
          .update(bots)
          .set({ ...rest, ...(input.name ? { name: input.name.trim() } : {}), updatedAt: new Date() })
          .where(eq(bots.id, bot.id))
          .returning();
        return row!;
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict(`Du har redan en bot som heter "${input.name}".`);
      throw err;
    }
    // Changing the model only changes which model future runs use; memory and history stay.
    if (input.modelId && input.modelId !== bot.modelId) {
      await log(user, updated, "bot.model_changed", { from: bot.modelId, to: input.modelId });
    }
    await log(user, updated, "bot.updated", { fields: Object.keys(input) });
    await publishBot(ctx, bot.id);
    // Step E: an accepted instruction proposal can no longer be undone once the instruction changed.
    if (input.instructions !== undefined) await ctx.improvements.refreshUndo(bot.id);
    return { bot: await toBotView(db, updated) };
  });

  /** Owner or admin (admins may pause any bot, but never read it). */
  async function setPaused(req: FastifyRequest, paused: boolean) {
    const user = requireUser(req);
    const bot = await loadBot(db, paramId(req.params, "Boten"));
    if (bot.ownerId !== user.id && user.role !== "admin") throw forbidden("Bara ägaren eller en admin kan pausa boten.");
    await db.update(bots).set({ paused, updatedAt: new Date() }).where(eq(bots.id, bot.id));
    if (paused) await ctx.engine.stopBotRuns(bot.id, "paused");
    await log(user, bot, paused ? "bot.paused" : "bot.resumed", { byAdmin: bot.ownerId !== user.id });
    await setBotStatus(ctx, bot.id, "working"); // recomputed: queued turns count only while not paused
    return bot;
  }

  app.post("/bots/:id/pause", async (req): Promise<OkResponse> => {
    await setPaused(req, true);
    return { ok: true };
  });
  app.post("/bots/:id/resume", async (req): Promise<OkResponse> => {
    await setPaused(req, false);
    return { ok: true };
  });

  async function setArchived(user: UserRow, botId: string, archived: boolean): Promise<BotResponse> {
    const bot = await loadOwnedBot(db, botId, user);
    if (!archived && bot.archived) {
      const { botCapPerUser } = await getSettings(db);
      const active = await activeBotCount(db, user.id);
      if (active >= botCapPerUser) {
        throw new AppError(
          409,
          "bot_limit_reached",
          `${bot.name} kan inte återställas: du har redan ${active} aktiva bots, vilket är taket (${botCapPerUser}). Arkivera eller radera en annan bot först.`,
        );
      }
    }
    if (archived) await ctx.engine.stopBotRuns(bot.id, "user");
    const [row] = await db
      .update(bots)
      .set({ archived, ...(archived ? { isPrimary: false } : {}), updatedAt: new Date() })
      .where(eq(bots.id, bot.id))
      .returning();
    await log(user, bot, archived ? "bot.archived" : "bot.unarchived");
    await setBotStatus(ctx, bot.id, "working");
    return { bot: await toBotView(db, row!) };
  }

  app.post("/bots/:id/archive", async (req) => setArchived(requireUser(req), paramId(req.params, "Boten"), true));
  app.post("/bots/:id/unarchive", async (req) => setArchived(requireUser(req), paramId(req.params, "Boten"), false));

  /** Marks the bot's thread read up to now (sidebar unread count). */
  app.post("/bots/:id/read", async (req): Promise<BotResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    await markThreadRead(db, await privateThreadId(db, bot.id), user.id);
    await publishBot(ctx, bot.id);
    return { bot: await toBotView(db, bot) };
  });

  /** Deletes the bot, its thread, memory and rules. The activity log keeps its entries. */
  app.delete("/bots/:id", async (req): Promise<OkResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    const { confirmName } = parse(DeleteBotRequestSchema, req.body);
    if (confirmName.trim() !== bot.name) {
      throw badRequest(`Skriv botens namn exakt ("${bot.name}") för att bekräfta raderingen.`);
    }
    await ctx.engine.stopBotRuns(bot.id, "deleted");
    await db.transaction(async (tx) => {
      const own = await tx
        .select({ id: threads.id })
        .from(threadParticipants)
        .innerJoin(threads, eq(threads.id, threadParticipants.threadId))
        // Its DM and the threads of its exchanges with other bots (those exchanges go with the bot).
        .where(and(eq(threadParticipants.botId, bot.id), inArray(threads.type, ["private", "bot_to_bot"])));
      if (own.length)
        await tx.delete(threads).where(
          inArray(
            threads.id,
            own.map((t) => t.id),
          ),
        );
      await tx.delete(bots).where(eq(bots.id, bot.id)); // cascades: runs, memory (bot scope), rules, approvals
      await logActivity(tx, {
        actorType: "user",
        actorId: user.id,
        type: "bot.deleted",
        objectType: "bot",
        objectId: bot.id,
        botId: bot.id,
        ownerId: bot.ownerId,
        payload: { name: bot.name },
      });
    });
    ctx.realtime.toAll({ type: "bot.deleted", botId: bot.id, ownerId: bot.ownerId });
    return { ok: true };
  });

  app.get("/bots/:id/tools", async (req): Promise<BotToolsResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    return {
      tools: await ctx.gateway.listForBot(bot.id),
      connectors: await ctx.connectors.botConnectors(bot),
      toolLoading: await ctx.gateway.toolLoadingFor(bot.id, bot.ownerId),
    };
  });

  app.put("/bots/:id/tools/:tool", async (req): Promise<BotToolResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    const name = (req.params as { tool: string }).tool;
    const tool = await ctx.gateway.lookupTool(name);
    // search_tools follows the bot's toolLoading setting (PATCH /bots/:id), not a rule of its own.
    if (!tool || tool.onlyInToolSearch) throw notFound("Verktyget");
    const patch = parse(UpdateToolRuleRequestSchema, req.body);
    if (patch.rule && !ruleAllowed(tool, patch.rule)) {
      throw badRequest(
        tool.browser
          ? "Webbläsarens klick, skrivning och tangenter kan inte tillåtas överallt. Tillåt dem per sajt i stället (Tillåt alltid på den här sajten på ett godkännandekort)."
          : "Den regeln kan inte väljas för det här verktyget.",
      );
    }
    await ctx.gateway.setRule(bot.id, tool.name, patch);
    await log(user, bot, "bot.updated", { tool: tool.name, ...patch });
    return { tool: await ctx.gateway.describe(bot.id, tool) };
  });
}
