import {
  ConnectSlackRequestSchema,
  DecideSlackRequestSchema,
  type SlackConnectionResponse,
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
import { requireAdmin, requireUser } from "../auth/sessions.js";
import type { AppContext } from "../context.js";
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
