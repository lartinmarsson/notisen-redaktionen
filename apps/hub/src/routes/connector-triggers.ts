import {
  type BotTriggerSourcesResponse,
  type ConnectorTriggerEventsResponse,
  type ConnectorTriggerKind,
  ConnectorTriggerKindSchema,
  type ConnectorTriggerPollResponse,
  type ConnectorTriggerPollsResponse,
  type ConnectorTriggerResponse,
  type ConnectorTriggersResponse,
  CreateConnectorTriggerRequestSchema,
  type OkResponse,
  PutTriggerSourceRequestSchema,
  RoutineRunsQuerySchema,
  TestTriggerSourceRequestSchema,
  type TestTriggerSourceResponse,
  type TriggerSourceResponse,
  type TriggerSourcesResponse,
  UpdateConnectorTriggerRequestSchema,
} from "@redaktionen/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { requireAdmin, requireUser } from "../auth/sessions.js";
import type { AppContext } from "../context.js";
import { notFound } from "../lib/errors.js";
import { paramId, parse } from "../lib/validate.js";
import { loadOwnedBot } from "../services/bots.js";

/**
 * M7 step C (R-08): connector triggers ("Nytt mejl", "Ny fil"). The owner's own triggers per bot, and the
 * admin's per-connector source (which tool to poll and where the items are), with "Testa".
 */
export function registerConnectorTriggerRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, connectorTriggers: svc } = ctx;
  const ownBot = (req: FastifyRequest) => loadOwnedBot(db, paramId(req.params, "Boten"), requireUser(req));
  const trigger = (req: FastifyRequest) => svc.load(paramId(req.params, "Bevakningen"), requireUser(req));
  const kindOf = (req: FastifyRequest): ConnectorTriggerKind => {
    const parsed = ConnectorTriggerKindSchema.safeParse((req.params as { kind?: unknown }).kind);
    if (!parsed.success) throw notFound("Källan");
    return parsed.data;
  };

  // ------------------------------------------------------------------ the owner's triggers

  app.get(
    "/bots/:id/connector-triggers",
    async (req): Promise<ConnectorTriggersResponse> => ({ triggers: await svc.listForBot((await ownBot(req)).id) }),
  );

  app.get("/bots/:id/connector-trigger-sources", async (req): Promise<BotTriggerSourcesResponse> => svc.sourcesForBot(await ownBot(req)));

  app.post("/bots/:id/connector-triggers", async (req, reply): Promise<ConnectorTriggerResponse> => {
    const bot = await ownBot(req);
    const input = parse(CreateConnectorTriggerRequestSchema, req.body);
    const created = await svc.create(bot, input);
    reply.code(201);
    return { trigger: created };
  });

  app.get("/connector-triggers/:id", async (req): Promise<ConnectorTriggerResponse> => ({ trigger: await svc.view(await trigger(req)) }));

  app.patch("/connector-triggers/:id", async (req): Promise<ConnectorTriggerResponse> => {
    const row = await trigger(req);
    return { trigger: await svc.update(row, parse(UpdateConnectorTriggerRequestSchema, req.body)) };
  });

  app.delete("/connector-triggers/:id", async (req): Promise<OkResponse> => {
    await svc.remove(await trigger(req));
    return { ok: true };
  });

  app.post(
    "/connector-triggers/:id/pause",
    async (req): Promise<ConnectorTriggerResponse> => ({ trigger: await svc.setPaused(await trigger(req), true) }),
  );
  app.post(
    "/connector-triggers/:id/resume",
    async (req): Promise<ConnectorTriggerResponse> => ({ trigger: await svc.setPaused(await trigger(req), false) }),
  );

  /** "Kör nu": polls now and answers with the poll and the trigger (fired runs start in the bot's thread). */
  app.post("/connector-triggers/:id/run", async (req): Promise<ConnectorTriggerPollResponse> => svc.pollNow(await trigger(req)));

  app.get("/connector-triggers/:id/events", async (req): Promise<ConnectorTriggerEventsResponse> => {
    const row = await trigger(req);
    const { limit } = parse(RoutineRunsQuerySchema, req.query);
    return { events: await svc.events(row.id, limit) };
  });

  app.get("/connector-triggers/:id/polls", async (req): Promise<ConnectorTriggerPollsResponse> => {
    const row = await trigger(req);
    const { limit } = parse(RoutineRunsQuerySchema, req.query);
    return { polls: await svc.polls(row.id, limit) };
  });

  // ------------------------------------------------------------------ admin: sources

  app.get("/admin/connectors/:id/trigger-sources", async (req): Promise<TriggerSourcesResponse> => {
    requireAdmin(req);
    const connector = await ctx.connectors.load(paramId(req.params, "Kopplingen"));
    return { sources: await svc.listSources(connector.id) };
  });

  app.put("/admin/connectors/:id/trigger-sources/:kind", async (req): Promise<TriggerSourceResponse> => {
    const user = requireAdmin(req);
    const kind = kindOf(req);
    const input = parse(PutTriggerSourceRequestSchema, req.body);
    return { source: await svc.putSource(user, paramId(req.params, "Kopplingen"), kind, input) };
  });

  app.delete("/admin/connectors/:id/trigger-sources/:kind", async (req): Promise<OkResponse> => {
    const user = requireAdmin(req);
    await svc.removeSource(user, paramId(req.params, "Kopplingen"), kindOf(req));
    return { ok: true };
  });

  /** "Testa": the first five items as plain data, with the admin's own connection. Never given to a model. */
  app.post("/admin/connectors/:id/trigger-sources/:kind/test", async (req): Promise<TestTriggerSourceResponse> => {
    const user = requireAdmin(req);
    const kind = kindOf(req);
    const input = parse(TestTriggerSourceRequestSchema, req.body ?? {});
    return svc.testSource(user, paramId(req.params, "Kopplingen"), kind, input);
  });
}
