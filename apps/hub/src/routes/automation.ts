import {
  AutomationsQuerySchema,
  type AutomationsResponse,
  CreateRoutineRequestSchema,
  CreateWebhookRequestSchema,
  type FollowupsResponse,
  type OkResponse,
  ParseRoutineRequestSchema,
  type ParseRoutineResponse,
  PreviewRoutineRequestSchema,
  type PreviewRoutineResponse,
  type RoutineResponse,
  type RoutineRunResponse,
  RoutineRunsQuerySchema,
  type RoutineRunsResponse,
  type RoutinesResponse,
  TestWebhookRequestSchema,
  UpdateRoutineRequestSchema,
  UpdateWebhookRequestSchema,
  type WebhookEventResponse,
  type WebhookEventsResponse,
  type WebhookResponse,
  type WebhookSecretResponse,
  type WebhooksResponse,
} from "@redaktionen/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { requireUser } from "../auth/sessions.js";
import { listFollowups, loadOwnFollowup, removeFollowup } from "../automation/followups.js";
import { automationsFor } from "../automation/overview.js";
import { WEBHOOK_MAX_BODY_BYTES } from "../automation/webhooks.js";
import type { AppContext } from "../context.js";
import { AppError, notFound } from "../lib/errors.js";
import { RateLimiter } from "../lib/rate-limit.js";
import { paramId, parse } from "../lib/validate.js";
import { loadOwnedBot } from "../services/bots.js";
import { SlackWatches, WatchInput } from "../slack/watch.js";

/** Routines (R-01–R-05) and webhook triggers (R-06, R-07). Owner only, except POST /hooks/:id. */
export function registerAutomationRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, routines, webhooks } = ctx;

  // ------------------------------------------------------------------ everything automatic (M5 step C)

  app.get("/automations", async (req): Promise<AutomationsResponse> => {
    const user = requireUser(req);
    const { days } = parse(AutomationsQuerySchema, req.query);
    return automationsFor(ctx, user, days);
  });

  // ------------------------------------------------------------------ routines

  app.post("/bots/:id/routines/parse", async (req): Promise<ParseRoutineResponse> => {
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), requireUser(req));
    const { text } = parse(ParseRoutineRequestSchema, req.body);
    return { proposal: await routines.propose(bot, text) };
  });

  app.post("/bots/:id/routines/preview", async (req): Promise<PreviewRoutineResponse> => {
    await loadOwnedBot(db, paramId(req.params, "Boten"), requireUser(req));
    return routines.preview(parse(PreviewRoutineRequestSchema, req.body).schedule);
  });

  app.get("/bots/:id/routines", async (req): Promise<RoutinesResponse> => {
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), requireUser(req));
    return { routines: await routines.listForBot(bot.id) };
  });

  app.post("/bots/:id/routines", async (req, reply): Promise<RoutineResponse> => {
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), requireUser(req));
    const input = parse(CreateRoutineRequestSchema, req.body);
    reply.code(201);
    return { routine: await routines.create(bot, input) };
  });

  const routine = (req: FastifyRequest) => routines.load(paramId(req.params, "Rutinen"), requireUser(req));
  const watches = new SlackWatches(ctx);
  app.addHook("onReady", () => watches.init());
  app.addHook("preClose", () => watches.shutdown());
  app.get("/routines/:id/slack-watch", async req => watches.view(await routine(req)));
  app.post("/routines/:id/slack-watch", { bodyLimit: 1600 }, async req =>
    watches.set(await routine(req), parse(WatchInput, req.body)));
  app.delete("/routines/:id/slack-watch", async req => watches.set(await routine(req), null));

  app.get("/routines/:id", async (req): Promise<RoutineResponse> => ({ routine: routines.toRoutine(await routine(req)) }));

  app.patch("/routines/:id", async (req): Promise<RoutineResponse> => {
    const row = await routine(req);
    return { routine: await routines.update(row, parse(UpdateRoutineRequestSchema, req.body)) };
  });

  app.delete("/routines/:id", async (req): Promise<OkResponse> => {
    await routines.remove(await routine(req));
    return { ok: true };
  });

  app.post("/routines/:id/pause", async (req): Promise<RoutineResponse> => ({ routine: await routines.setPaused(await routine(req), true) }));
  app.post("/routines/:id/resume", async (req): Promise<RoutineResponse> => ({ routine: await routines.setPaused(await routine(req), false) }));

  app.post("/routines/:id/run", async (req, reply): Promise<RoutineRunResponse> => {
    const run = await routines.runNow(await routine(req));
    reply.code(202);
    return { run };
  });

  app.get("/routines/:id/runs", async (req): Promise<RoutineRunsResponse> => {
    const row = await routine(req);
    const { limit } = parse(RoutineRunsQuerySchema, req.query);
    return { runs: await routines.history(row.id, limit) };
  });

  // ------------------------------------------------------------------ follow-ups (schedule_followup)

  app.get("/bots/:id/followups", async (req): Promise<FollowupsResponse> => {
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), requireUser(req));
    return { followups: await listFollowups(ctx, bot.id) };
  });

  /** The owner removes a pending follow-up; one that has started (or is gone) is 404. */
  app.delete("/followups/:id", async (req): Promise<OkResponse> => {
    const user = requireUser(req);
    const row = await loadOwnFollowup(ctx, paramId(req.params, "Uppföljningen"), user.id);
    if (!row || !(await removeFollowup(ctx, row, "user"))) throw notFound("Uppföljningen");
    return { ok: true };
  });

  // ------------------------------------------------------------------ webhook triggers

  app.get("/bots/:id/webhooks", async (req): Promise<WebhooksResponse> => {
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), requireUser(req));
    return { webhooks: await webhooks.listForBot(bot.id) };
  });

  app.post("/bots/:id/webhooks", async (req, reply): Promise<WebhookSecretResponse> => {
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), requireUser(req));
    const input = parse(CreateWebhookRequestSchema, req.body);
    reply.code(201);
    return webhooks.create(bot, input);
  });

  const webhook = (req: FastifyRequest) => webhooks.load(paramId(req.params, "Webhooken"), requireUser(req));

  app.get("/webhooks/:id", async (req): Promise<WebhookResponse> => ({ webhook: webhooks.toWebhook(await webhook(req)) }));
  app.patch("/webhooks/:id", async (req): Promise<WebhookResponse> => {
    const row = await webhook(req);
    return { webhook: await webhooks.update(row, parse(UpdateWebhookRequestSchema, req.body)) };
  });
  app.delete("/webhooks/:id", async (req): Promise<OkResponse> => {
    await webhooks.remove(await webhook(req));
    return { ok: true };
  });
  app.post("/webhooks/:id/rotate", async (req): Promise<WebhookSecretResponse> => webhooks.rotate(await webhook(req)));
  app.post("/webhooks/:id/pause", async (req): Promise<WebhookResponse> => ({ webhook: await webhooks.setPaused(await webhook(req), true) }));
  app.post("/webhooks/:id/resume", async (req): Promise<WebhookResponse> => ({ webhook: await webhooks.setPaused(await webhook(req), false) }));
  app.post("/webhooks/:id/test", async (req, reply): Promise<WebhookEventResponse> => {
    const row = await webhook(req);
    const { payload } = parse(TestWebhookRequestSchema, req.body);
    reply.code(202);
    return { event: await webhooks.test(row, payload) };
  });
  app.get("/webhooks/:id/events", async (req): Promise<WebhookEventsResponse> => {
    const row = await webhook(req);
    const { limit } = parse(RoutineRunsQuerySchema, req.query);
    return { events: await webhooks.events(row.id, limit) };
  });

  // The public endpoint: the raw body is needed for the signature, whatever its content type.
  // M7: per address and per hook, checked before the body is read; the per-hook maxPerHour still applies after.
  const perIp = new RateLimiter(ctx.config.webhookRateLimitPerMin);
  const perHook = new RateLimiter(ctx.config.webhookRateLimitPerMin);
  void app.register(async (scope) => {
    scope.addHook("onRequest", async (req) => {
      const id = String((req.params as { id?: string }).id ?? "");
      if (!perIp.hit(`ip:${req.ip}`) || !perHook.hit(`hook:${id}`)) {
        throw new AppError(429, "rate_limited", "För många anrop. Vänta en stund och försök igen.");
      }
    });
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", { parseAs: "buffer", bodyLimit: WEBHOOK_MAX_BODY_BYTES }, (_req, body, done) => done(null, body));
    scope.post("/hooks/:id", { bodyLimit: WEBHOOK_MAX_BODY_BYTES }, async (req, reply) => {
      const id = String((req.params as { id?: string }).id ?? "");
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const out = await webhooks.receive(id, req.headers, raw);
      return reply.code(out.statusCode).send(out.body);
    });
  });
}
