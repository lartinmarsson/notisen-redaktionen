import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import Fastify, { type FastifyInstance } from "fastify";
import { registerDevAuthRoutes, registerSessionRoutes } from "./auth/dev.js";
import { registerDeviceRoutes } from "./auth/device.js";
import { registerAuthConfigRoute, registerGoogleAuthRoutes } from "./auth/google.js";
import type { OidcClient } from "./auth/oidc.js";
import { registerSecurityHooks, requestLogSerializers } from "./security.js";
import { sessionToken, userFromToken } from "./auth/sessions.js";
import type { Config } from "./config.js";
import { within } from "./lib/time.js";
import type { AppContext } from "./context.js";
import { BoardService } from "./collab/board.js";
import { ExchangeService } from "./collab/exchanges.js";
import { GroupService } from "./collab/groups.js";
import { ConnectorService } from "./connectors/service.js";
import { createDatabase, type Database } from "./db/client.js";
import { createEmailTransport } from "./email/transport.js";
import { RunEngine } from "./engine/engine.js";
import { ToolGateway } from "./gateway/gateway.js";
import { ToolRegistry } from "./gateway/registry.js";
import { builtinTools } from "./gateway/tools/index.js";
import { gmailAttachmentsTool } from "./gateway/tools/gmail-attachments.js";
import type { RegisteredTool } from "./gateway/types.js";
import { AppError } from "./lib/errors.js";
import { type ProviderOverride, ProviderRegistry } from "./providers/registry.js";
import { RealtimeHub } from "./realtime/hub.js";
import { registerRealtimeRoutes } from "./realtime/routes.js";
import { registerAdminRoutes } from "./routes/admin.js";
import { registerApprovalRoutes } from "./routes/approvals.js";
import { registerBoardRoutes } from "./routes/board.js";
import { registerGroupRoutes } from "./routes/groups.js";
import { registerSectionRoutes } from "./routes/sections.js";
import { registerBotRoutes } from "./routes/bots.js";
import { registerCollaborationRoutes } from "./routes/collaboration.js";
import { registerConnectorRoutes } from "./routes/connectors.js";
import { registerMemoryRoutes } from "./routes/memory.js";
import { registerMessageRoutes } from "./routes/messages.js";
import { registerRunRoutes } from "./routes/runs.js";
import { registerSystemRoutes } from "./routes/system.js";
import { registerAutomationRoutes } from "./routes/automation.js";
import { RoutineService } from "./automation/routines.js";
import { WebhookService } from "./automation/webhooks.js";
import { type Clock, systemClock } from "./lib/clock.js";
import { BoardTriggerService } from "./proactive/board-triggers.js";
import { ConnectorTriggerService } from "./automation/connector-triggers.js";
import { BriefService } from "./proactive/brief.js";
import { NotificationService } from "./proactive/notifications.js";
import { ProactiveScheduler } from "./proactive/scheduler.js";
import { ScanService } from "./proactive/scan.js";
import { SuggestionService } from "./proactive/suggestions.js";
import { registerProactiveRoutes } from "./routes/proactive.js";

import { BrowserLoginService } from "./browser/logins.js";
import { BrowserProfileService } from "./browser/profile.js";
import { RetentionService } from "./services/retention.js";
import { AutoMemoryService } from "./services/auto-memory.js";
import { hubAddressOf, PlaywrightBrowserService } from "./browser/service.js";
import { VaultService } from "./browser/vault.js";
import { SkillService } from "./skills/service.js";
import { ImprovementService } from "./improvement/proposals.js";
import { ReflectionService } from "./improvement/reflection.js";
import { registerImprovementRoutes } from "./routes/improvement.js";
import { registerWorkspaceRoutes } from "./routes/workspace.js";
import { registerVoiceRoutes } from "./routes/voice.js";
import { registerSkillRoutes } from "./routes/skills.js";
import { registerBrowserRoutes } from "./routes/browser.js";
import { SlackService } from "./slack/service.js";
import { registerSlackRoutes } from "./routes/slack.js";
import { registerConnectorTriggerRoutes } from "./routes/connector-triggers.js";
import { registerTeamRoutes } from "./routes/team.js";
import { SubstituteService } from "./team/substitutes.js";
import { TransferService } from "./team/transfer.js";
import { PushService } from "./push/service.js";
import { registerPushRoutes } from "./routes/push.js";
export interface BuildOptions {
  config: Config;
  /** Substitute model providers (tests use a scripted model). */
  providerOverride?: ProviderOverride;
  /** Extra tools registered next to the built-in ones (tests). */
  extraTools?: RegisteredTool[];
  logger?: boolean;
  /** The scheduler's and webhook checks' clock (tests control it). */
  clock?: Clock;
  /** M7: a substitute OpenID client for Google sign-in (tests). */
  oidcClient?: OidcClient;
}

export interface Hub {
  app: FastifyInstance;
  ctx: AppContext;
  database: Database;
}

export async function buildApp(opts: BuildOptions): Promise<Hub> {
  const { config } = opts;
  const database = createDatabase(config.databaseUrl);
  const ctx = {
    config,
    db: database.db,
    realtime: new RealtimeHub(),
    providers: new ProviderRegistry(config.secretsKey, opts.providerOverride),
    tools: new ToolRegistry([...builtinTools(), ...(config.gmailRestAttachments ? [gmailAttachmentsTool] : []), ...(opts.extraTools ?? [])]),
    email: createEmailTransport(config.emailTransport, database.db),
    clock: opts.clock ?? systemClock,
  } as AppContext;
  ctx.gateway = new ToolGateway(ctx);
  ctx.connectors = new ConnectorService(ctx);
  ctx.engine = new RunEngine(ctx);
  ctx.exchanges = new ExchangeService(ctx);
  ctx.board = new BoardService(ctx);
  ctx.groups = new GroupService(ctx);
  ctx.routines = new RoutineService(ctx);
  ctx.webhooks = new WebhookService(ctx);
  ctx.scans = new ScanService(ctx);
  ctx.suggestions = new SuggestionService(ctx);
  ctx.notifications = new NotificationService(ctx);
  ctx.push = new PushService(ctx);
  ctx.notifications.addChannel(ctx.push);
  ctx.briefs = new BriefService(ctx);
  ctx.boardTriggers = new BoardTriggerService(ctx);
  ctx.connectorTriggers = new ConnectorTriggerService(ctx);
  ctx.proactive = new ProactiveScheduler(ctx);
  ctx.browserLogins = new BrowserLoginService(ctx);
  ctx.browserProfile = new BrowserProfileService(ctx);
  ctx.retention = new RetentionService(ctx);
  ctx.autoMemory = new AutoMemoryService(ctx);
  ctx.vault = new VaultService(ctx);
  ctx.skills = new SkillService(ctx);
  ctx.reflections = new ReflectionService(ctx);
  ctx.improvements = new ImprovementService(ctx);
  ctx.slack = new SlackService(ctx);
  ctx.substitutes = new SubstituteService(ctx);
  ctx.transfers = new TransferService(ctx);
  ctx.realtime.setInboxCounter((userId) => ctx.exchanges.inboxCount(userId));

  const app = Fastify({
    // M7: request logs carry the path without the query string (sign-in codes and states never reach a log).
    logger: opts.logger ? { level: config.logLevel, serializers: requestLogSerializers } : false,
    bodyLimit: 2 * 1024 * 1024,
    // M7: X-Forwarded-For/-Proto only from the configured proxies (TRUST_PROXY), else the connection's address.
    trustProxy: config.trustProxy === false ? false : config.trustProxy,
  });
  ctx.browser = new PlaywrightBrowserService(ctx, hubAddressOf(app, config));
  await app.register(cors, { origin: config.webOrigin, credentials: true, methods: ["GET", "POST", "PATCH", "PUT", "DELETE"] });
  await app.register(cookie);
  await app.register(websocket, {
    // Shutdown: say goodbye (1001) and cut the socket shortly after. The default waits for every
    // client's close handshake (up to 30 s), which kept the hub alive when a client did not answer.
    preClose(done) {
      const server = (this as unknown as FastifyInstance).websocketServer;
      for (const client of server.clients) {
        try {
          client.close(1001, "Hubben startas om");
        } catch {
          // already closing
        }
      }
      const cut = setTimeout(() => {
        for (const client of server.clients) client.terminate();
      }, 300);
      cut.unref();
      server.close(() => undefined);
      done();
    },
  });

  registerSecurityHooks(app, ctx);
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (req) => {
    req.user = await userFromToken(ctx, sessionToken(ctx, req));
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) {
      return reply.code(err.statusCode).send({
        error: {
          code: err.code,
          message: err.message,
          ...(err.fields ? { fields: err.fields } : {}),
          ...(err.nameConflicts ? { nameConflicts: err.nameConflicts } : {}),
        },
      });
    }
    const e = err as { statusCode?: number; code?: string; message?: string };
    if (e.code === "FST_ERR_CTP_BODY_TOO_LARGE" && req.url.startsWith("/workspace/file")) {
      const mb = Math.round((config.workspace.uploadMaxBytes / 1024 / 1024) * 10) / 10;
      return reply.code(413).send({ error: { code: "file_too_large", message: `Filen är för stor. Största tillåtna storlek är ${mb} MB.` } });
    }
    if (e.statusCode && e.statusCode < 500) {
      // Fastify's own client errors (bad JSON, body too large, …).
      const message =
        e.code === "FST_ERR_CTP_INVALID_JSON_BODY" || e.code === "FST_ERR_CTP_EMPTY_JSON_BODY"
          ? "Ogiltig JSON i förfrågan."
          : e.code === "FST_ERR_CTP_BODY_TOO_LARGE"
            ? "Förfrågan är för stor."
            : "Ogiltig förfrågan.";
      return reply.code(e.statusCode).send({ error: { code: "bad_request", message } });
    }
    req.log.error(err);
    return reply.code(500).send({ error: { code: "internal_error", message: "Något gick fel i hubben." } });
  });
  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: { code: "not_found", message: "Sidan eller resursen hittades inte." } }));

  registerSystemRoutes(app, ctx);
  registerAuthConfigRoute(app, ctx);
  if (config.authMode === "dev") registerDevAuthRoutes(app, ctx);
  if (config.authMode === "google" && config.google) registerGoogleAuthRoutes(app, ctx, config.google, opts.oidcClient);
  registerSessionRoutes(app, ctx);
  registerDeviceRoutes(app, ctx);
  registerBotRoutes(app, ctx);
  registerMessageRoutes(app, ctx);
  registerRunRoutes(app, ctx);
  registerApprovalRoutes(app, ctx);
  registerMemoryRoutes(app, ctx);
  registerAdminRoutes(app, ctx);
  registerConnectorRoutes(app, ctx);
  registerCollaborationRoutes(app, ctx);
  registerBoardRoutes(app, ctx);
  registerGroupRoutes(app, ctx);
  registerSectionRoutes(app, ctx);
  registerAutomationRoutes(app, ctx);
  registerProactiveRoutes(app, ctx);
  registerRealtimeRoutes(app, ctx);
  registerBrowserRoutes(app, ctx);
  registerWorkspaceRoutes(app, ctx);
  registerVoiceRoutes(app, ctx);
  registerSkillRoutes(app, ctx);
  registerImprovementRoutes(app, ctx);
  registerSlackRoutes(app, ctx);
  registerConnectorTriggerRoutes(app, ctx);
  registerTeamRoutes(app, ctx);
  registerPushRoutes(app, ctx);

  app.addHook("onReady", async () => {
    await ctx.proactive.init();
    await ctx.engine.recover();
    ctx.engine.startExpiryTimer();
    // Routines due while the hub was down: one catch-up run if less than an hour late (R-02).
    await ctx.routines.tick();
    if (config.schedulerIntervalMs > 0) await ctx.proactive.tick();
    ctx.routines.startTimer();
    await ctx.slack.init();
    if (config.schedulerIntervalMs > 0) ctx.connectors.startDiscovery();
    // N-01: the VAPID pair is read (or generated once) at start, so a broken key shows in the log at once.
    await ctx.push.keys().catch((err: unknown) => console.error("web push disabled:", err instanceof Error ? err.message : String(err)));
  });
  // Shutdown in order: stop taking new work (Fastify answers 503 from now on), end what runs in
  // this process (bounded), close MCP sessions (bounded), then the database.
  app.addHook("preClose", async () => {
    await ctx.connectors.stopDiscovery();
    await ctx.routines.shutdown();
    await ctx.connectorTriggers.shutdown();
    await ctx.slack.shutdown();
    await ctx.proactive.shutdown();
    await ctx.autoMemory.shutdown();
    await ctx.engine.shutdown();
    await ctx.browser.shutdown();
    await within(ctx.push.idle(), 2000);
  });
  app.addHook("onClose", async () => {
    await ctx.connectors.pool.shutdown();
    await within(database.close(), 2000);
  });

  return { app, ctx, database };
}
