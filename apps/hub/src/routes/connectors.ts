import {
  type AcceptConnectorToolsResponse,
  type AdminConnectorResponse,
  type AdminConnectorsResponse,
  type BotConnectorResponse,
  type BotConnectorsResponse,
  ConnectRequestSchema,
  type ConnectResponse,
  type ConnectorResponse,
  type ConnectorsResponse,
  type ConnectorToolResponse,
  type ConnectorToolsResponse,
  type ConnectorUsageResponse,
  CreateConnectorRequestSchema,
  type CreateConnectorResponse,
  type CreateConnectorSync,
  DuplicateConnectorRequestSchema,
  GoogleWorkspaceConnectSchema,
  type OkResponse,
  ReviewConnectorToolRequestSchema,
  type SyncConnectorResponse,
  UpdateBotConnectorRequestSchema,
  UpdateConnectionRequestSchema,
  UpdateConnectorRequestSchema,
} from "@redaktionen/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { defaultConnectorNet } from "../connectors/net.js";
import { authHint } from "../connectors/oauth.js";
import { requireAdmin, requireUser, sessionToken } from "../auth/sessions.js";
import type { AppContext } from "../context.js";
import { AppError, conflict } from "../lib/errors.js";
import { paramId, parse } from "../lib/validate.js";
import { loadOwnedBot } from "../services/bots.js";

export function registerConnectorRoutes(app: FastifyInstance, ctx: AppContext): void {
  const svc = ctx.connectors;

  // ------------------------------------------------------------------ admin
  app.post("/admin/connectors/auth-hint", async (req) => {
    requireAdmin(req);
    const { url } = parse(z.object({ url: z.url().max(2000) }).strict(), req.body);
    return { hint: await authHint(url, { ...defaultConnectorNet, ...ctx.config.connectors.net }) };
  });

  app.get("/admin/connectors", async (req): Promise<AdminConnectorsResponse> => {
    requireAdmin(req);
    return { connectors: await svc.listAdmin() };
  });

  app.post("/admin/connectors", async (req, reply): Promise<CreateConnectorResponse> => {
    const user = requireAdmin(req);
    const input = parse(CreateConnectorRequestSchema, req.body);
    let row = await svc.create(user, input);
    // Without per-person credentials the tools can be listed right away. The connector is
    // saved (201) either way; `sync` says how the first sync went.
    let sync: CreateConnectorSync | null = null;
    if (row.authMode === "none" || row.authMode === "shared_secret") {
      try {
        const out = await svc.sync(row.id, user.id, { type: "user", user });
        sync = { ok: true, error: null, added: out.added, changed: out.changed, removed: out.removed };
      } catch (err) {
        sync = { ok: false, error: (err as Error).message, added: [], changed: [], removed: [] };
      }
      row = await svc.load(row.id);
    }
    reply.code(201);
    return { connector: await svc.toAdmin(row), sync };
  });

  app.get("/admin/connectors/:id/usage", async (req): Promise<ConnectorUsageResponse> => {
    requireAdmin(req);
    return svc.usage(paramId(req.params, "Kopplingen"));
  });

  app.get("/admin/connectors/:id", async (req): Promise<AdminConnectorResponse> => {
    requireAdmin(req);
    return { connector: await svc.toAdmin(await svc.load(paramId(req.params, "Kopplingen"))) };
  });

  app.patch("/admin/connectors/:id", async (req): Promise<AdminConnectorResponse> => {
    const user = requireAdmin(req);
    const input = parse(UpdateConnectorRequestSchema, req.body);
    const row = await svc.update(user, paramId(req.params, "Kopplingen"), input);
    return { connector: await svc.toAdmin(row) };
  });

  /** One more account slot of the same app (same configuration and tool reviews) under its own name. */
  app.post("/admin/connectors/:id/duplicate", async (req, reply): Promise<AdminConnectorResponse> => {
    const user = requireAdmin(req);
    const { name } = parse(DuplicateConnectorRequestSchema, req.body);
    const row = await svc.duplicate(user, paramId(req.params, "Kopplingen"), name);
    reply.code(201);
    return { connector: await svc.toAdmin(row) };
  });

  app.delete("/admin/connectors/:id", async (req): Promise<OkResponse> => {
    const user = requireAdmin(req);
    await svc.remove(user, paramId(req.params, "Kopplingen"));
    return { ok: true };
  });

  /** Lists the server's tools with the admin's own credentials and stores them. */
  app.post("/admin/connectors/:id/sync", async (req): Promise<SyncConnectorResponse> => {
    const user = requireAdmin(req);
    const row = await svc.load(paramId(req.params, "Kopplingen"));
    if (row.authMode === "oauth" || row.authMode === "user_secret") {
      const st = await svc.statusFor(row, user.id);
      if (st.status !== "connected") {
        throw conflict(`Koppla ditt eget konto hos ${row.name} först: verktygen hämtas med dina uppgifter.`);
      }
    }
    const res = await svc.sync(row.id, user.id, { type: "user", user });
    return { ...res, connector: await svc.toAdmin(res.connector) };
  });

  app.get("/admin/connectors/:id/tools", async (req): Promise<ConnectorToolsResponse> => {
    requireAdmin(req);
    const row = await svc.load(paramId(req.params, "Kopplingen"));
    return { tools: await svc.listTools(row.id) };
  });

  app.patch("/admin/connectors/:id/tools/:toolId", async (req): Promise<ConnectorToolResponse> => {
    const user = requireAdmin(req);
    const id = paramId(req.params, "Kopplingen");
    const toolId = paramId(req.params, "Verktyget", "toolId");
    const input = parse(ReviewConnectorToolRequestSchema, req.body);
    return { tool: await svc.reviewTool(user, id, toolId, input) };
  });

  /** "Godta appens märkning": every unreviewed tool reviewed as the server labels it. */
  app.post("/admin/connectors/:id/tools/accept", async (req): Promise<AcceptConnectorToolsResponse> => {
    const user = requireAdmin(req);
    return svc.acceptSuggestions(user, paramId(req.params, "Kopplingen"));
  });

  // ------------------------------------------------------------------ each person

  /**
   * The OAuth provider redirects the browser here (through the app's /api proxy). The hub
   * finishes the exchange and sends the browser back to the app.
   */
  app.get("/connectors/oauth/callback", async (req, reply) => {
    const q = req.query as { state?: string; code?: string; error?: string };
    const out = await svc.finishOAuth(
      { state: str(q.state), code: str(q.code), error: str(q.error) },
      req.user,
      sessionToken(ctx, req),
    );
    const target = new URL(ctx.config.connectors.returnUrl);
    if (out.connectorId) target.searchParams.set("connector", out.connectorId);
    if (out.workspace) target.searchParams.set("workspace", "google");
    target.searchParams.set("connection", out.ok ? "connected" : "error");
    if (out.reason) target.searchParams.set("reason", out.reason);
    return reply.redirect(target.toString(), 302);
  });

  app.get("/connectors", async (req): Promise<ConnectorsResponse> => {
    const user = requireUser(req);
    return { connectors: await svc.listPersonal(user.id) };
  });

  app.get("/connectors/google-workspace", async (req) => svc.googleWorkspace(requireUser(req)));

  app.post("/connectors/google-workspace/connect", async (req) => {
    const user = requireUser(req);
    const token = sessionToken(ctx, req);
    if (!token) throw new AppError(401, "unauthorized", "Du är inte inloggad.");
    const input = parse(GoogleWorkspaceConnectSchema, req.body);
    return { authorizationUrl: await svc.startWorkspace(user, input, token) };
  });

  app.get("/connectors/:id", async (req): Promise<ConnectorResponse> => {
    const user = requireUser(req);
    return { connector: await svc.toPersonal(await svc.load(paramId(req.params, "Kopplingen")), user.id) };
  });

  app.post("/connectors/:id/connect", async (req): Promise<ConnectResponse> => {
    const user = requireUser(req);
    const id = paramId(req.params, "Kopplingen");
    const input = parse(ConnectRequestSchema, req.body ?? {});
    const token = sessionToken(ctx, req);
    if (!token) throw new AppError(401, "unauthorized", "Du är inte inloggad.");
    const authorizationUrl = await svc.connect(user, id, input.secret, token);
    return { connector: await svc.toPersonal(await svc.load(id), user.id), authorizationUrl };
  });

  /** Your own name for the account you connected ("Jobbet"). 409 when you have no connection of your own. */
  app.patch("/connectors/:id/connection", async (req): Promise<ConnectorResponse> => {
    const user = requireUser(req);
    const id = paramId(req.params, "Kopplingen");
    const { label } = parse(UpdateConnectionRequestSchema, req.body);
    await svc.setAccountLabel(user, id, label);
    return { connector: await svc.toPersonal(await svc.load(id), user.id) };
  });

  app.delete("/connectors/:id/connection", async (req): Promise<ConnectorResponse> => {
    const user = requireUser(req);
    const id = paramId(req.params, "Kopplingen");
    await svc.disconnect(user, id);
    return { connector: await svc.toPersonal(await svc.load(id), user.id) };
  });

  // ------------------------------------------------------------------ per bot (owner only)

  app.get("/bots/:id/connectors", async (req): Promise<BotConnectorsResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(ctx.db, paramId(req.params, "Boten"), user);
    return { connectors: await svc.botConnectors(bot) };
  });

  /**
   * Speed: the owner opens the bot's thread or starts writing; the hub opens the bot's connector sessions
   * in the background (see ConnectorService.warmBot). Answers at once; throttled; never fails visibly.
   */
  app.post("/bots/:id/warm", async (req, reply) => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(ctx.db, paramId(req.params, "Boten"), user);
    void svc.warmBot(bot).catch(() => undefined);
    return reply.code(204).send();
  });

  app.put("/bots/:id/connectors/:connectorId", async (req): Promise<BotConnectorResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(ctx.db, paramId(req.params, "Boten"), user);
    const connectorId = paramId(req.params, "Kopplingen", "connectorId");
    // Owner only (loadOwnedBot): the one place "Läsa och skriva utan att fråga" can be chosen (L-08).
    const { access, writeRule } = parse(UpdateBotConnectorRequestSchema, req.body);
    await svc.setAccess(user, bot, connectorId, access, writeRule ?? "ask");
    return { connector: await svc.botConnector(bot, await svc.load(connectorId)) };
  });
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.length <= 4096 ? v : undefined;
}
