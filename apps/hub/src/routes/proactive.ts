import {
  AcceptSuggestionRequestSchema,
  type BoardTriggerEventsResponse,
  type BoardTriggerResponse,
  type BoardTriggersResponse,
  BotNotificationSettingsRequestSchema,
  type BriefResponse,
  type BriefsResponse,
  CreateBoardTriggerRequestSchema,
  CreateSuggestionRuleRequestSchema,
  DismissSuggestionRequestSchema,
  type DismissSuggestionResponse,
  MarkNotificationsReadRequestSchema,
  type NotificationSettingsResponse,
  NotificationsQuerySchema,
  type NotificationsResponse,
  type OkResponse,
  RoutineRunsQuerySchema,
  type ScanRunsResponse,
  type ScanSettingsResponse,
  SnoozeSuggestionRequestSchema,
  type StartScanResponse,
  type SuggestionResponse,
  type SuggestionRoutineResponse,
  type SuggestionRuleResponse,
  type SuggestionRulesResponse,
  SuggestionsQuerySchema,
  type SuggestionsResponse,
  type UnreadCountResponse,
  UpdateBoardTriggerRequestSchema,
  UpdateNotificationSettingsRequestSchema,
  UpdateScanSettingsRequestSchema,
} from "@redaktionen/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { requireUser } from "../auth/sessions.js";
import type { AppContext } from "../context.js";
import { paramId, parse } from "../lib/validate.js";
import { loadOwnedBot } from "../services/bots.js";

/**
 * Milestone 4 step B: scans (P-01–P-03, P-09), suggestions (P-04–P-07), notifications and quiet
 * hours (N-01, N-02, P-10), the morning brief (P-08) and board triggers (R-08). Owner only.
 */
export function registerProactiveRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, scans, suggestions, notifications, briefs, boardTriggers } = ctx;
  const ownBot = (req: FastifyRequest) => loadOwnedBot(db, paramId(req.params, "Boten"), requireUser(req));

  // ------------------------------------------------------------------ scans

  app.get("/bots/:id/scan", async (req): Promise<ScanSettingsResponse> => ({ scan: await scans.settings(await ownBot(req)) }));

  app.patch("/bots/:id/scan", async (req): Promise<ScanSettingsResponse> => {
    const user = requireUser(req);
    const bot = await ownBot(req);
    return { scan: await scans.update(bot, user, parse(UpdateScanSettingsRequestSchema, req.body)) };
  });

  app.post("/bots/:id/scan/run", async (req, reply): Promise<StartScanResponse> => {
    const bot = await ownBot(req);
    reply.code(202);
    return scans.start(bot, { manual: true });
  });

  app.get("/bots/:id/scans", async (req): Promise<ScanRunsResponse> => {
    const bot = await ownBot(req);
    const { limit } = parse(RoutineRunsQuerySchema, req.query);
    return { scans: await scans.history(bot, limit) };
  });

  // ------------------------------------------------------------------ suggestions

  app.get("/bots/:id/suggestions", async (req): Promise<SuggestionsResponse> => {
    const user = requireUser(req);
    const bot = await ownBot(req);
    return suggestions.list({ botId: bot.id, ownerId: user.id }, parse(SuggestionsQuerySchema, req.query));
  });

  app.get("/suggestions", async (req): Promise<SuggestionsResponse> => {
    const user = requireUser(req);
    return suggestions.list({ ownerId: user.id }, parse(SuggestionsQuerySchema, req.query));
  });

  const suggestion = (req: FastifyRequest) => suggestions.load(paramId(req.params, "Förslaget"), requireUser(req));

  app.get("/suggestions/:id", async (req): Promise<SuggestionResponse> => ({ suggestion: await suggestions.view(await suggestion(req)) }));

  app.post("/suggestions/:id/accept", async (req): Promise<SuggestionResponse> => {
    const row = await suggestion(req);
    const { tier } = parse(AcceptSuggestionRequestSchema, req.body ?? {});
    return { suggestion: await suggestions.accept(row, requireUser(req), tier) };
  });

  app.post("/suggestions/:id/dismiss", async (req): Promise<DismissSuggestionResponse> => {
    const row = await suggestion(req);
    return suggestions.dismiss(row, requireUser(req), parse(DismissSuggestionRequestSchema, req.body ?? {}));
  });

  app.post("/suggestions/:id/snooze", async (req): Promise<SuggestionResponse> => {
    const row = await suggestion(req);
    const { until } = parse(SnoozeSuggestionRequestSchema, req.body ?? {});
    return { suggestion: await suggestions.snooze(row, requireUser(req), until) };
  });

  app.post("/suggestions/:id/routine", async (req): Promise<SuggestionRoutineResponse> => suggestions.toRoutine(await suggestion(req)));

  // "Föreslå inte sånt här" rules
  app.get(
    "/bots/:id/suggestion-rules",
    async (req): Promise<SuggestionRulesResponse> => ({ rules: await suggestions.rules((await ownBot(req)).id) }),
  );

  app.post("/bots/:id/suggestion-rules", async (req, reply): Promise<SuggestionRuleResponse> => {
    const user = requireUser(req);
    const bot = await ownBot(req);
    const { text } = parse(CreateSuggestionRuleRequestSchema, req.body);
    reply.code(201);
    return { rule: suggestions.toRule(await suggestions.insertRule(user, bot.id, text, null)) };
  });

  const rule = (req: FastifyRequest) => suggestions.loadRule(paramId(req.params, "Regeln"), requireUser(req));

  app.patch("/suggestion-rules/:id", async (req): Promise<SuggestionRuleResponse> => {
    const row = await rule(req);
    const { text } = parse(CreateSuggestionRuleRequestSchema, req.body);
    return { rule: await suggestions.updateRule(row, text) };
  });

  app.delete("/suggestion-rules/:id", async (req): Promise<OkResponse> => {
    await suggestions.removeRule(await rule(req));
    return { ok: true };
  });

  // ------------------------------------------------------------------ notifications

  app.get(
    "/notifications",
    async (req): Promise<NotificationsResponse> => notifications.list(requireUser(req), parse(NotificationsQuerySchema, req.query)),
  );

  app.get(
    "/notifications/unread-count",
    async (req): Promise<UnreadCountResponse> => ({ unreadCount: await notifications.unreadCount(requireUser(req).id) }),
  );

  app.post("/notifications/read", async (req): Promise<UnreadCountResponse> => {
    const { ids } = parse(MarkNotificationsReadRequestSchema, req.body ?? {});
    return { unreadCount: await notifications.markRead(requireUser(req), ids) };
  });

  app.get(
    "/notifications/settings",
    async (req): Promise<NotificationSettingsResponse> => ({ settings: await notifications.settings(requireUser(req)) }),
  );

  app.patch(
    "/notifications/settings",
    async (req): Promise<NotificationSettingsResponse> => ({
      settings: await notifications.updateSettings(requireUser(req), parse(UpdateNotificationSettingsRequestSchema, req.body)),
    }),
  );

  app.put("/notifications/settings/bots/:id", async (req): Promise<NotificationSettingsResponse> => {
    const user = requireUser(req);
    const bot = await ownBot(req);
    const { kinds } = parse(BotNotificationSettingsRequestSchema, req.body);
    return { settings: await notifications.setBotKinds(user, bot, kinds) };
  });

  // ------------------------------------------------------------------ the morning brief

  app.get("/briefs", async (req): Promise<BriefsResponse> => {
    const { limit } = parse(RoutineRunsQuerySchema, req.query);
    return { briefs: await briefs.list(requireUser(req), limit) };
  });

  app.post("/briefs/run", async (req, reply): Promise<BriefResponse> => {
    const brief = await briefs.run(requireUser(req), { manual: true });
    reply.code(202);
    return { brief };
  });

  // ------------------------------------------------------------------ board triggers

  app.get(
    "/bots/:id/board-triggers",
    async (req): Promise<BoardTriggersResponse> => ({ triggers: await boardTriggers.listForBot((await ownBot(req)).id) }),
  );

  app.post("/bots/:id/board-triggers", async (req, reply): Promise<BoardTriggerResponse> => {
    const bot = await ownBot(req);
    const input = parse(CreateBoardTriggerRequestSchema, req.body);
    reply.code(201);
    return { trigger: await boardTriggers.create(bot, input) };
  });

  const trigger = (req: FastifyRequest) => boardTriggers.load(paramId(req.params, "Tavelbevakningen"), requireUser(req));

  app.get("/board-triggers/:id", async (req): Promise<BoardTriggerResponse> => ({ trigger: boardTriggers.toTrigger(await trigger(req)) }));

  app.patch("/board-triggers/:id", async (req): Promise<BoardTriggerResponse> => {
    const row = await trigger(req);
    return { trigger: await boardTriggers.update(row, parse(UpdateBoardTriggerRequestSchema, req.body)) };
  });

  app.delete("/board-triggers/:id", async (req): Promise<OkResponse> => {
    await boardTriggers.remove(await trigger(req));
    return { ok: true };
  });

  app.post(
    "/board-triggers/:id/pause",
    async (req): Promise<BoardTriggerResponse> => ({ trigger: await boardTriggers.setPaused(await trigger(req), true) }),
  );
  app.post(
    "/board-triggers/:id/resume",
    async (req): Promise<BoardTriggerResponse> => ({ trigger: await boardTriggers.setPaused(await trigger(req), false) }),
  );

  app.get("/board-triggers/:id/events", async (req): Promise<BoardTriggerEventsResponse> => {
    const row = await trigger(req);
    const { limit } = parse(RoutineRunsQuerySchema, req.query);
    return { events: await boardTriggers.events(row.id, limit) };
  });
}
