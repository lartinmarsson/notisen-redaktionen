import {
  AllowSlackExternalBotRequestSchema,
  ConnectSlackRequestSchema,
  DecideSlackRequestSchema,
  SaveSlackWorkspaceRequestSchema,
  type SlackInstallResponse,
  type SlackInstallStatusResponse,
  type SlackWorkspaceResponse,
  type SlackConnectionResponse,
  type SlackExternalBotResponse,
  type SlackExternalBotsResponse,
  type SlackWorkspaceBotsResponse,
  type SlackIdentityResponse,
  type SlackRequestResponse,
  type SlackThreadDetailResponse,
  type SlackThreadResponse,
  SlackThreadsQuerySchema,
  type SlackThreadsResponse,
  type SlackUnreadResponse,
  UpdateSlackConnectionRequestSchema,
  UpdateSlackIdentityRequestSchema,
} from "@redaktionen/shared";
import type { FastifyInstance } from "fastify";
import { requireAdmin, requireUser, sessionToken } from "../auth/sessions.js";
import type { AppContext } from "../context.js";
import { AppError } from "../lib/errors.js";
import { paramId, parse } from "../lib/validate.js";
import { loadOwnedBot } from "../services/bots.js";

/** M6 step B: the Slack bridge (X-01–X-09). Everything about a bot's Slack is owner only. */
export function registerSlackRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  app.get("/bots/:id/slack", async (req): Promise<SlackConnectionResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    return { connection: await ctx.slack.connection(bot) };
  });

  app.put("/bots/:id/slack", async (req): Promise<SlackConnectionResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    const body = parse(ConnectSlackRequestSchema, req.body);
    return { connection: await ctx.slack.connect(user, bot, body) };
  });

  app.patch("/bots/:id/slack", async (req): Promise<SlackConnectionResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    const body = parse(UpdateSlackConnectionRequestSchema, req.body);
    return { connection: await ctx.slack.setEnabled(user, bot, body.enabled) };
  });

  app.delete("/bots/:id/slack", async (req, reply) => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    await ctx.slack.remove(user, bot);
    return reply.code(204).send();
  });

  // ---------------------------------------------------------------- external bots (owner only, never a bot: L-08)

  app.get("/bots/:id/slack/external-bots", async (req): Promise<SlackExternalBotsResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    return ctx.slack.externalBots(bot);
  });

  app.get("/bots/:id/slack/workspace-bots", async (req): Promise<SlackWorkspaceBotsResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    return { bots: await ctx.slack.workspaceBots(bot) };
  });

  app.post("/bots/:id/slack/external-bots", async (req, reply) => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    const body = parse(AllowSlackExternalBotRequestSchema, req.body);
    const out: SlackExternalBotResponse = { externalBot: await ctx.slack.allowExternal(user, bot, body.slackUserId) };
    return reply.code(201).send(out);
  });

  app.delete("/bots/:id/slack/external-bots/:entryId", async (req, reply) => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    await ctx.slack.removeExternal(user, bot, paramId(req.params, "Den externa boten", "entryId"));
    return reply.code(204).send();
  });

  // ---------------------------------------------------------------- "Anslut": one button (owner only, never a bot)

  app.get("/bots/:id/slack/install", async (req): Promise<SlackInstallStatusResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    return { install: await ctx.slack.apps.status(bot) };
  });

  app.post("/bots/:id/slack/install", async (req): Promise<SlackInstallResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    const token = sessionToken(ctx, req);
    if (!token) throw new AppError(401, "unauthorized", "Du är inte inloggad.");
    return { authorizationUrl: await ctx.slack.apps.begin(user, bot, token) };
  });

  /** Slack sends the browser here after "Allow" (through the app's /api proxy); it ends on a page that closes itself. */
  app.get("/slack/oauth/callback", async (req, reply) => {
    const q = req.query as { state?: unknown; code?: unknown; error?: unknown };
    const s = (v: unknown) => (typeof v === "string" && v ? v : undefined);
    const out = await ctx.slack.apps.finish({ state: s(q.state), code: s(q.code), error: s(q.error) }, req.user, sessionToken(ctx, req));
    const target = new URL(ctx.slack.apps.doneUrl());
    target.searchParams.set("status", out.ok ? "ok" : "error");
    if (out.reason) target.searchParams.set("reason", out.reason);
    return reply.redirect(target.toString(), 302);
  });

  app.get("/admin/slack/workspace", async (req): Promise<SlackWorkspaceResponse> => {
    requireAdmin(req);
    return { workspace: await ctx.slack.apps.workspace() };
  });

  app.put("/admin/slack/workspace", async (req): Promise<SlackWorkspaceResponse> => {
    const admin = requireAdmin(req);
    const body = parse(SaveSlackWorkspaceRequestSchema, req.body);
    return { workspace: await ctx.slack.apps.saveWorkspace(admin, body) };
  });

  app.delete("/admin/slack/workspace", async (req, reply) => {
    const admin = requireAdmin(req);
    await ctx.slack.apps.removeWorkspace(admin);
    return reply.code(204).send();
  });

  app.get("/bots/:id/slack/threads", async (req): Promise<SlackThreadsResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    return ctx.slack.listThreads(bot, parse(SlackThreadsQuerySchema, req.query));
  });

  /** M7 step A2: marks the Slack conversation read (owner only); slack_thread.updated follows. */
  app.post("/slack/threads/:id/read", async (req): Promise<SlackThreadResponse> => {
    const user = requireUser(req);
    return { thread: await ctx.slack.markRead(user, paramId(req.params, "Slack-tråden")) };
  });

  app.get("/slack/threads/:id", async (req): Promise<SlackThreadDetailResponse> => {
    const user = requireUser(req);
    return ctx.slack.threadDetail(user, paramId(req.params, "Slack-tråden"));
  });

  app.post("/slack/requests/:id/decision", async (req): Promise<SlackRequestResponse> => {
    const user = requireUser(req);
    const body = parse(DecideSlackRequestSchema, req.body);
    return { request: await ctx.slack.decideRequest(user, paramId(req.params, "Frågan"), body.decision) };
  });

  app.get("/me/slack", async (req): Promise<SlackIdentityResponse> => {
    const user = requireUser(req);
    return { identity: await ctx.slack.identity(user.id) };
  });

  /** M7 step B: unread Slack messages per bot of yours (sidebar); realtime: slack_unread.updated. */
  app.get("/me/slack/unread", async (req): Promise<SlackUnreadResponse> => {
    const user = requireUser(req);
    return { bots: await ctx.slack.unreadByBot(user.id) };
  });

  app.put("/me/slack", async (req): Promise<SlackIdentityResponse> => {
    const user = requireUser(req);
    const body = parse(UpdateSlackIdentityRequestSchema, req.body);
    return { identity: await ctx.slack.setIdentity(user, user.id, body.slackMemberId) };
  });

  /** M7 step A2: an admin reads a person's Slack member id (to match the PUT below). */
  app.get("/admin/users/:id/slack", async (req): Promise<SlackIdentityResponse> => {
    requireAdmin(req);
    return { identity: await ctx.slack.identity(paramId(req.params, "Personen")) };
  });

  app.put("/admin/users/:id/slack", async (req): Promise<SlackIdentityResponse> => {
    const admin = requireAdmin(req);
    const body = parse(UpdateSlackIdentityRequestSchema, req.body);
    return { identity: await ctx.slack.setIdentity(admin, paramId(req.params, "Personen"), body.slackMemberId) };
  });
}
