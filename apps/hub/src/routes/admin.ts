import { searchPause } from "../gateway/tools/web-search.js";
import {
  ActivityQuerySchema,
  type ActivityResponse,
  type AdminUserResponse,
  type AdminUsersResponse,
  CreateUserRequestSchema,
  UpdateUserRequestSchema,
  CreateModelRequestSchema,
  CreateProviderRequestSchema,
  EmergencyStopRequestSchema,
  proxyChatFamily,
  type ModelResponse,
  type ModelsResponse,
  type OkResponse,
  type ProviderResponse,
  type ProvidersResponse,
  type SettingsResponse,
  type SyncModelsResponse,
  UpdateModelRequestSchema,
  UpdateProviderRequestSchema,
  UpdateSettingsRequestSchema,
} from "@redaktionen/shared";
import { and, asc, count, desc, eq, gte, lte, ne, sum } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAdmin } from "../auth/sessions.js";
import { stockholmParts, stockholmTime } from "../automation/schedule.js";
import { assertReviewerChoice, publishReviewSettingsToAll } from "./improvement.js";
import type { AppContext } from "../context.js";
import { bots, models, providers, runs } from "../db/schema.js";
import { badRequest, conflict, notFound } from "../lib/errors.js";
import { paramId, parse } from "../lib/validate.js";
import { type ActivityEntry, listActivity, logActivity } from "../services/activity.js";
import { assertUsableModel, isUniqueViolation } from "../services/bots.js";
import { quotaRoutingIds, readModelQuota, setQuotaRouting } from "../services/model-quota.js";
import { createModel, encryptKey, listModels, loadProvider, syncModels, updateModel } from "../services/providers.js";
import { toActivityEvent, toProvider, type UserRow } from "../services/serialize.js";
import { getSettings, settingsResponse, updateSettings } from "../services/settings.js";
import { createUser, listAdminUsers, publishUserChange, toAdminUser, updateUser } from "../services/users.js";

export function registerAdminRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;
  const audit = (user: UserRow, type: ActivityEntry["type"], objectType: string | null, objectId: string | null, payload = {}) =>
    logActivity(db, { actorType: "user", actorId: user.id, type, objectType, objectId, payload });

  app.get("/admin/model-cooldowns", async (req, reply) => {
    requireAdmin(req);
    reply.header("Cache-Control", "no-store");
    const quota = await readModelQuota(ctx.config.dataDir);
    const search = searchPause(ctx.config);
    return { cooldowns: ctx.engine.modelCooldowns(), ...(quota ? { quota } : {}), ...(search ? { search } : {}),
      plan: ctx.engine.modelQuotaPlan() };
  });

  app.get("/admin/quota-routing", async (req, reply) => {
    const user = requireAdmin(req);
    reply.header("Cache-Control", "no-store");
    const own = await db.select({ id: bots.id, ownerId: bots.ownerId }).from(bots)
      .where(and(eq(bots.ownerId, user.id), eq(bots.archived, false)));
    return { enabledBotIds: await quotaRoutingIds(db, own) };
  });

  app.patch("/admin/quota-routing/:id", async (req): Promise<OkResponse> => {
    const user = requireAdmin(req);
    const id = paramId(req.params, "Boten");
    const { enabled } = parse(z.strictObject({ enabled: z.boolean() }), req.body);
    await db.transaction(async tx => {
      const [bot] = await tx.select({ id: bots.id, ownerId: bots.ownerId }).from(bots)
        .where(and(eq(bots.id, id), eq(bots.ownerId, user.id), eq(bots.archived, false))).for("update");
      if (!bot) throw notFound("Boten");
      await setQuotaRouting(tx, bot, enabled);
      await logActivity(tx, { actorType: "user", actorId: user.id, type: "settings.updated",
        objectType: "bot", objectId: bot.id, botId: bot.id, ownerId: user.id, payload: { quotaRouting: enabled } });
    });
    return { ok: true };
  });

  app.get("/admin/usage", async (req, reply) => {
    requireAdmin(req);
    reply.header("Cache-Control", "no-store");
    const { days } = parse(z.strictObject({ days: z.enum(["1", "7", "30"]).transform(Number) }), req.query);
    const now = ctx.clock.now();
    const { year, month, day } = stockholmParts(now);
    // Count calendar days across DST. Attribute each run to its creation day, as for the daily budget.
    const since = stockholmTime(year, month, day - (days - 1), 0, 0);
    const costUsd = sum(runs.costUsd).mapWith(Number);
    const rows = await db.select({
      botId: bots.id, name: bots.name, runs: count(),
      tokensIn: sum(runs.tokensIn).mapWith(Number), tokensOut: sum(runs.tokensOut).mapWith(Number),
      costUsd, fallbacks: count(runs.fallbackFromModelName),
    }).from(runs)
      .innerJoin(bots, eq(bots.id, runs.botId))
      .where(and(gte(runs.createdAt, since), lte(runs.createdAt, now), ne(runs.status, "queued")))
      .groupBy(bots.id, bots.name)
      .orderBy(desc(costUsd), asc(bots.name), asc(bots.id));
    return { days, since: since.toISOString(), bots: rows };
  });

  app.get("/admin/settings", async (req): Promise<SettingsResponse> => {
    const user = requireAdmin(req);
    return settingsResponse(ctx.config, user, await getSettings(db));
  });

  app.patch("/admin/settings", async (req): Promise<SettingsResponse> => {
    const user = requireAdmin(req);
    const patch = parse(UpdateSettingsRequestSchema, req.body);
    if (patch.defaultModelId) await assertUsableModel(db, patch.defaultModelId);
    if (patch.defaultFallbackModelId) {
      const usable = await listModels(db, { onlyUsable: true, purpose: "chat" });
      const model = usable.find(m => m.id === patch.defaultFallbackModelId);
      if (!model || !proxyChatFamily(model) || (await loadProvider(db, model.providerId)).kind !== "openai-compatible") {
        throw badRequest("Välj en aktiv chattmodell från Claude eller GPT via CLIProxy som gemensam reserv.");
      }
    }
    // L-02: the default review model must exist and be enabled.
    if (patch.defaultReviewModelId) await assertUsableModel(db, patch.defaultReviewModelId);
    if (patch.defaultReviewModelId) await assertReviewerChoice(db, patch.defaultReviewModelId);
    if (patch.imageModelId) await assertUsableModel(db, patch.imageModelId, "image");
    const settings = await updateSettings(db, patch);
    await audit(user, "settings.updated", "settings", null, { fields: Object.keys(patch) });
    if (patch.defaultReviewModelId !== undefined) await publishReviewSettingsToAll(ctx);
    return settingsResponse(ctx.config, user, settings);
  });

  /** Emergency stop: aborts every active run and blocks new ones until cleared. */
  app.post("/admin/emergency-stop", async (req): Promise<SettingsResponse> => {
    const user = requireAdmin(req);
    const { active } = parse(EmergencyStopRequestSchema, req.body);
    const settings = await updateSettings(db, { emergencyStop: active });
    await audit(user, active ? "emergency_stop.activated" : "emergency_stop.cleared", "settings", null);
    if (active) await ctx.engine.emergencyStopAll();
    ctx.realtime.toAll({ type: "system.emergency_stop", active });
    return settingsResponse(ctx.config, user, settings);
  });

  // M7: the people who may sign in.
  app.get("/admin/users", async (req): Promise<AdminUsersResponse> => {
    requireAdmin(req);
    return { users: await listAdminUsers(db) };
  });

  app.post("/admin/users", async (req, reply): Promise<AdminUserResponse> => {
    const admin = requireAdmin(req);
    const input = parse(CreateUserRequestSchema, req.body);
    const row = await createUser(db, input, admin);
    await publishUserChange(ctx, row);
    reply.code(201);
    return { user: await toAdminUser(db, row) };
  });

  app.patch("/admin/users/:id", async (req): Promise<AdminUserResponse> => {
    const admin = requireAdmin(req);
    const id = paramId(req.params, "Personen");
    const patch = parse(UpdateUserRequestSchema, req.body);
    const row = await updateUser(ctx, admin, id, patch);
    return { user: await toAdminUser(db, row) };
  });

  app.get("/admin/providers", async (req): Promise<ProvidersResponse> => {
    requireAdmin(req);
    const rows = await db.select().from(providers).orderBy(asc(providers.name));
    return { providers: rows.map(toProvider) };
  });

  app.post("/admin/providers", async (req, reply): Promise<ProviderResponse> => {
    const user = requireAdmin(req);
    const input = parse(CreateProviderRequestSchema, req.body);
    try {
      const [row] = await db
        .insert(providers)
        .values({
          name: input.name,
          kind: "openai-compatible",
          baseUrl: input.baseUrl,
          apiKeyEncrypted: encryptKey(ctx, input.apiKey) ?? null,
          enabled: input.enabled ?? true,
        })
        .returning();
      await audit(user, "provider.created", "provider", row!.id, { name: row!.name });
      reply.code(201);
      return { provider: toProvider(row!) };
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict(`Det finns redan en leverantör som heter "${input.name}".`);
      throw err;
    }
  });

  app.patch("/admin/providers/:id", async (req): Promise<ProviderResponse> => {
    const user = requireAdmin(req);
    const provider = await loadProvider(db, paramId(req.params, "Leverantören"));
    const input = parse(UpdateProviderRequestSchema, req.body);
    const key = encryptKey(ctx, input.apiKey);
    const [row] = await db
      .update(providers)
      .set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.baseUrl !== undefined ? { baseUrl: input.baseUrl } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...(key !== undefined ? { apiKeyEncrypted: key } : {}),
        updatedAt: new Date(),
      })
      .where(eq(providers.id, provider.id))
      .returning();
    await audit(user, "provider.updated", "provider", provider.id, {
      fields: Object.keys(input).map((k) => (k === "apiKey" ? "apiKey(ändrad)" : k)),
    });
    return { provider: toProvider(row!) };
  });

  app.delete("/admin/providers/:id", async (req): Promise<OkResponse> => {
    const user = requireAdmin(req);
    const provider = await loadProvider(db, paramId(req.params, "Leverantören"));
    await db.delete(providers).where(eq(providers.id, provider.id)); // bots on its models get no model
    await audit(user, "provider.deleted", "provider", provider.id, { name: provider.name });
    return { ok: true };
  });

  app.post("/admin/providers/:id/sync-models", async (req): Promise<SyncModelsResponse> => {
    const user = requireAdmin(req);
    const id = paramId(req.params, "Leverantören");
    // A misspelled filter must never silently import the entire catalog.
    const { family } = parse(z.strictObject({ family: z.literal("claude").optional() }), req.query);
    const result = await syncModels(ctx, id, family);
    await audit(user, "provider.models_synced", "provider", id, { added: result.added, ...(family ? { family } : {}) });
    return result;
  });

  app.get("/admin/models", async (req): Promise<ModelsResponse> => {
    requireAdmin(req);
    return { models: await listModels(db, { onlyUsable: false }) };
  });

  app.post("/admin/models", async (req, reply): Promise<ModelResponse> => {
    const user = requireAdmin(req);
    const model = await createModel(db, parse(CreateModelRequestSchema, req.body));
    await audit(user, "model.created", "model", model.id, { name: model.name });
    reply.code(201);
    return { model };
  });

  app.patch("/admin/models/:id", async (req): Promise<ModelResponse> => {
    const user = requireAdmin(req);
    const model = await updateModel(db, paramId(req.params, "Modellen"), parse(UpdateModelRequestSchema, req.body));
    await audit(user, "model.updated", "model", model.id);
    return { model };
  });

  app.delete("/admin/models/:id", async (req): Promise<OkResponse> => {
    const user = requireAdmin(req);
    const id = paramId(req.params, "Modellen");
    const [row] = await db.delete(models).where(eq(models.id, id)).returning();
    if (!row) throw notFound("Modellen");
    await audit(user, "model.deleted", "model", id, { name: row.name });
    return { ok: true };
  });

  /** All activity. Payloads never contain message text, memory or tool arguments. */
  app.get("/admin/events", async (req): Promise<ActivityResponse> => {
    requireAdmin(req);
    const q = parse(ActivityQuerySchema, req.query);
    const { rows, nextCursor } = await listActivity(db, q);
    return { events: rows.map(toActivityEvent), nextCursor };
  });
}
