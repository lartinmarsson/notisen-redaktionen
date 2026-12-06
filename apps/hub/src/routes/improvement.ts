import {
  AcceptImprovementRequestSchema,
  type BotMetricsResponse,
  type BotResponse,
  DismissImprovementRequestSchema,
  type ImprovementResponse,
  ImprovementsQuerySchema,
  type ImprovementsResponse,
  type InstructionVersionsResponse,
  MetricsQuerySchema,
  type ReflectionResponse,
  type ReflectionSettingsResponse,
  ReflectionsQuerySchema,
  type ReflectionsResponse,
  RestoreInstructionsRequestSchema,
  type ReviewSettings,
  type ReviewSettingsResponse,
  SnoozeImprovementRequestSchema,
  type ToolWishesResponse,
  type ToolWishResponse,
  UpdateReflectionSettingsRequestSchema,
  UpdateReviewSettingsRequestSchema,
} from "@redaktionen/shared";
import { and, eq, isNull, ne } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { requireAdmin, requireUser } from "../auth/sessions.js";
import type { AppContext } from "../context.js";
import type { DbOrTx } from "../db/client.js";
import { models, providers, users } from "../db/schema.js";
import { DEMO_REVIEW_MODEL_NAME } from "../db/seed.js";
import { badRequest } from "../lib/errors.js";
import { botMetrics } from "../improvement/metrics.js";
import { instructionVersions } from "../improvement/instructions.js";
import { paramId, parse } from "../lib/validate.js";
import { logActivity } from "../services/activity.js";
import { assertUsableModel, loadOwnedBot, toBotView } from "../services/bots.js";
import type { UserRow } from "../services/serialize.js";
import { getSettings } from "../services/settings.js";

async function modelInfo(db: DbOrTx, id: string | null): Promise<{ name: string | null; provider: string | null }> {
  if (!id) return { name: null, provider: null };
  const [row] = await db
    .select({ name: models.displayName, provider: providers.name })
    .from(models)
    .innerJoin(providers, eq(providers.id, models.providerId))
    .where(eq(models.id, id));
  return { name: row?.name ?? null, provider: row?.provider ?? null };
}

/** M6 step C: the seeded demo reviewer (it only ever reviews the demo model's answers). */
export async function isDemoReviewer(db: DbOrTx, modelId: string | null): Promise<boolean> {
  if (!modelId) return false;
  const [row] = await db
    .select({ id: models.id })
    .from(models)
    .innerJoin(providers, eq(providers.id, models.providerId))
    .where(and(eq(models.id, modelId), eq(models.name, DEMO_REVIEW_MODEL_NAME), eq(providers.kind, "mock")));
  return !!row;
}

/** An enabled model on an enabled provider that is not a built-in mock (demo, test) one. */
export async function realModelExists(db: DbOrTx): Promise<boolean> {
  const [row] = await db
    .select({ id: models.id })
    .from(models)
    .innerJoin(providers, eq(providers.id, models.providerId))
    .where(and(eq(models.enabled, true), eq(providers.enabled, true), ne(providers.kind, "mock")))
    .limit(1);
  return !!row;
}

export const DEMO_REVIEWER_REFUSED =
  "Demogranskaren granskar bara demomodellens svar och kan inte väljas när det finns riktiga modeller. Välj en riktig modell från en annan tillverkare.";

/** An explicit choice of the demo reviewer (own or the admin's default) is refused while a real model exists. */
export async function assertReviewerChoice(db: DbOrTx, modelId: string | null): Promise<void> {
  if ((await isDemoReviewer(db, modelId)) && (await realModelExists(db))) throw badRequest(DEMO_REVIEWER_REFUSED);
}

export async function reviewSettingsOf(db: DbOrTx, user: Pick<UserRow, "id">): Promise<ReviewSettings> {
  const [u] = await db.select({ reviewModelId: users.reviewModelId }).from(users).where(eq(users.id, user.id));
  const own = u?.reviewModelId ?? null;
  let def = (await getSettings(db)).defaultReviewModelId;
  // M6 step C: the demo reviewer is not presented as the default when a real model exists (it would not review its answers).
  if ((await isDemoReviewer(db, def)) && (await realModelExists(db))) def = null;
  const [o, d] = await Promise.all([modelInfo(db, own), modelInfo(db, def)]);
  return {
    reviewModelId: own,
    reviewModelName: o.name,
    reviewProviderName: o.provider,
    defaultReviewModelId: def,
    defaultReviewModelName: d.name,
    defaultReviewProviderName: d.provider,
  };
}

/** The admin changed the default review model: everyone's review settings changed. */
export async function publishReviewSettingsToAll(ctx: AppContext): Promise<void> {
  for (const u of await ctx.db.select({ id: users.id }).from(users).where(isNull(users.deactivatedAt))) {
    ctx.realtime.toUser(u.id, { type: "review_settings.updated", settings: await reviewSettingsOf(ctx.db, u) });
  }
}

/**
 * Milestone 6 step A: the independent review's settings (L-02), the weekly reflection (L-04),
 * improvement proposals (L-05, L-06, L-08), the instruction's versions (L-06), tool wishes and metrics
 * (L-07). Everything about a bot is owner only (404 for anyone else, as for other private parts).
 */
export function registerImprovementRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;
  const botParam = (params: unknown) => paramId(params, "Boten");

  // ------------------------------------------------------------------ the review model (L-02)

  app.get("/review/settings", async (req): Promise<ReviewSettingsResponse> => {
    const user = requireUser(req);
    return { settings: await reviewSettingsOf(db, user) };
  });

  app.put("/review/settings", async (req): Promise<ReviewSettingsResponse> => {
    const user = requireUser(req);
    const input = parse(UpdateReviewSettingsRequestSchema, req.body);
    if (input.reviewModelId) await assertUsableModel(db, input.reviewModelId);
    await assertReviewerChoice(db, input.reviewModelId);
    await db.update(users).set({ reviewModelId: input.reviewModelId }).where(eq(users.id, user.id));
    await logActivity(db, {
      actorType: "user",
      actorId: user.id,
      type: "review.settings_updated",
      objectType: "user",
      objectId: user.id,
      ownerId: user.id,
      payload: { reviewModelId: input.reviewModelId },
    });
    const settings = await reviewSettingsOf(db, user);
    ctx.realtime.toUser(user.id, { type: "review_settings.updated", settings });
    return { settings };
  });

  // ------------------------------------------------------------------ the weekly reflection (L-04)

  app.get("/bots/:id/reflection", async (req): Promise<ReflectionSettingsResponse> => {
    const bot = await loadOwnedBot(db, botParam(req.params), requireUser(req));
    return { settings: ctx.reflections.settings(bot) };
  });

  app.patch("/bots/:id/reflection", async (req): Promise<ReflectionSettingsResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, botParam(req.params), user);
    const input = parse(UpdateReflectionSettingsRequestSchema, req.body);
    return { settings: await ctx.reflections.update(bot, user, input) };
  });

  app.post("/bots/:id/reflection/run", async (req, reply): Promise<ReflectionResponse> => {
    const bot = await loadOwnedBot(db, botParam(req.params), requireUser(req));
    const reflection = await ctx.reflections.start(bot, { manual: true });
    reply.code(202);
    return { reflection };
  });

  app.get("/bots/:id/reflections", async (req): Promise<ReflectionsResponse> => {
    const bot = await loadOwnedBot(db, botParam(req.params), requireUser(req));
    const q = parse(ReflectionsQuerySchema, req.query);
    return { reflections: await ctx.reflections.history(bot, q.limit) };
  });

  // ------------------------------------------------------------------ improvement proposals (L-05, L-06, L-08)

  app.get("/bots/:id/improvements", async (req): Promise<ImprovementsResponse> => {
    const bot = await loadOwnedBot(db, botParam(req.params), requireUser(req));
    const q = parse(ImprovementsQuerySchema, req.query);
    return { proposals: await ctx.improvements.list(bot, q) };
  });

  const proposalParam = (params: unknown) => paramId(params, "Förslaget");

  app.get("/improvements/:id", async (req): Promise<ImprovementResponse> => {
    const row = await ctx.improvements.load(proposalParam(req.params), requireUser(req));
    return { proposal: await ctx.improvements.view(row) };
  });

  app.post("/improvements/:id/accept", async (req): Promise<ImprovementResponse> => {
    const user = requireUser(req);
    const row = await ctx.improvements.load(proposalParam(req.params), user);
    const input = parse(AcceptImprovementRequestSchema, req.body ?? {});
    return { proposal: await ctx.improvements.accept(row, user, input) };
  });

  app.post("/improvements/:id/dismiss", async (req): Promise<ImprovementResponse> => {
    const user = requireUser(req);
    const row = await ctx.improvements.load(proposalParam(req.params), user);
    const input = parse(DismissImprovementRequestSchema, req.body ?? {});
    return { proposal: await ctx.improvements.dismiss(row, user, input.reason ?? null) };
  });

  app.post("/improvements/:id/snooze", async (req): Promise<ImprovementResponse> => {
    const user = requireUser(req);
    const row = await ctx.improvements.load(proposalParam(req.params), user);
    const input = parse(SnoozeImprovementRequestSchema, req.body ?? {});
    return { proposal: await ctx.improvements.snooze(row, user, input.until) };
  });

  app.post("/improvements/:id/undo", async (req): Promise<ImprovementResponse> => {
    const user = requireUser(req);
    const row = await ctx.improvements.load(proposalParam(req.params), user);
    return { proposal: await ctx.improvements.undo(row, user) };
  });

  // ------------------------------------------------------------------ the instruction's versions (L-06)

  app.get("/bots/:id/instructions/versions", async (req): Promise<InstructionVersionsResponse> => {
    const bot = await loadOwnedBot(db, botParam(req.params), requireUser(req));
    return { versions: await instructionVersions(db, bot) };
  });

  app.post("/bots/:id/instructions/restore", async (req): Promise<BotResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, botParam(req.params), user);
    const input = parse(RestoreInstructionsRequestSchema, req.body);
    const updated = await ctx.improvements.restoreInstructions(bot, user, input.version);
    return { bot: await toBotView(db, updated) };
  });

  // ------------------------------------------------------------------ tool wishes (admins)

  app.get("/admin/tool-wishes", async (req): Promise<ToolWishesResponse> => {
    requireAdmin(req);
    return { wishes: await ctx.improvements.wishes() };
  });

  app.post("/admin/tool-wishes/:id/done", async (req): Promise<ToolWishResponse> => {
    const admin = requireAdmin(req);
    return { wish: await ctx.improvements.markWishDone(paramId(req.params, "Önskemålet"), admin) };
  });

  // ------------------------------------------------------------------ metrics (L-07)

  app.get("/bots/:id/metrics", async (req): Promise<BotMetricsResponse> => {
    const bot = await loadOwnedBot(db, botParam(req.params), requireUser(req));
    const q = parse(MetricsQuerySchema, req.query);
    return { metrics: await botMetrics(db, bot.id, q.days, ctx.clock.now()) };
  });
}
