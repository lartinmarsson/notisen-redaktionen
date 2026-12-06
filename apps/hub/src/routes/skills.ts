import {
  ACTIVE_RUN_STATUSES,
  CreateSkillRequestSchema,
  RestoreSkillRequestSchema,
  type RunSkillResponse,
  RunSkillRequestSchema,
  type SkillDraftResponse,
  type SkillResponse,
  type SkillsResponse,
  type SkillVersionsResponse,
  UpdateSkillRequestSchema,
} from "@redaktionen/shared";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { requireUser } from "../auth/sessions.js";
import type { AppContext } from "../context.js";
import { runs } from "../db/schema.js";
import { AppError, notFound } from "../lib/errors.js";
import { paramId, parse } from "../lib/validate.js";
import { loadBot, loadOwnedBot, publishBot } from "../services/bots.js";
import { draftFromRun } from "../skills/draft.js";

/**
 * R-09/R-10: a bot's skills. Owner only (U-04): every route loads the bot as the requester's own,
 * so a colleague gets 404 exactly as for any other private part of someone else's bot.
 */
export function registerSkillRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;
  const skillParam = (params: unknown) => paramId(params, "Färdigheten", "skillId");

  app.get("/bots/:id/skills", async (req): Promise<SkillsResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    return { skills: await ctx.skills.list(bot) };
  });

  app.post("/bots/:id/skills", async (req, reply): Promise<SkillResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    const input = parse(CreateSkillRequestSchema, req.body);
    const skill = await ctx.skills.create(bot, input, { author: "owner", actorId: user.id });
    reply.code(201);
    return { skill };
  });

  app.get("/bots/:id/skills/:skillId", async (req): Promise<SkillResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    const row = await ctx.skills.load(bot, skillParam(req.params));
    return { skill: await ctx.skills.view(bot, row) };
  });

  app.patch("/bots/:id/skills/:skillId", async (req): Promise<SkillResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    const row = await ctx.skills.load(bot, skillParam(req.params));
    const patch = parse(UpdateSkillRequestSchema, req.body);
    return { skill: await ctx.skills.update(bot, row, patch, user.id) };
  });

  app.delete("/bots/:id/skills/:skillId", async (req, reply) => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    const row = await ctx.skills.load(bot, skillParam(req.params));
    await ctx.skills.remove(bot, row, user.id);
    return reply.code(204).send();
  });

  app.get("/bots/:id/skills/:skillId/versions", async (req): Promise<SkillVersionsResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    const row = await ctx.skills.load(bot, skillParam(req.params));
    return { versions: await ctx.skills.versions(row.id) };
  });

  app.post("/bots/:id/skills/:skillId/restore", async (req): Promise<SkillResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    const row = await ctx.skills.load(bot, skillParam(req.params));
    const { version } = parse(RestoreSkillRequestSchema, req.body);
    return { skill: await ctx.skills.restore(bot, row, version, user.id) };
  });

  app.post("/bots/:id/skills/:skillId/run", async (req, reply): Promise<RunSkillResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    const row = await ctx.skills.load(bot, skillParam(req.params));
    if (!row.enabled) throw new AppError(409, "skill_disabled", `Färdigheten "${row.name}" är avstängd. Slå på den för att köra den.`);
    const { input } = parse(RunSkillRequestSchema, req.body ?? {});
    const result = await ctx.engine.handleUserMessage(user, bot, { text: input ?? `Kör färdigheten "${row.name}".`, skillId: row.id });
    await publishBot(ctx, bot.id);
    reply.code(201);
    return { messageId: result.message.id, runId: result.runId };
  });

  /** A draft from a finished run (not saved). Owner only. */
  app.post("/runs/:id/skill-draft", async (req): Promise<SkillDraftResponse> => {
    const user = requireUser(req);
    const [run] = await db
      .select()
      .from(runs)
      .where(eq(runs.id, paramId(req.params, "Uppdraget")));
    if (!run) throw notFound("Uppdraget");
    const bot = await loadBot(db, run.botId);
    if (bot.ownerId !== user.id) throw notFound("Uppdraget");
    if ((ACTIVE_RUN_STATUSES as readonly string[]).includes(run.status)) {
      throw new AppError(409, "conflict", "Uppdraget är inte klart än. Gör en färdighet av det när det är klart.");
    }
    return { draft: await draftFromRun(ctx, bot, run) };
  });
}
