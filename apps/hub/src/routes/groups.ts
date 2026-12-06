import {
  AddGroupMemberRequestSchema,
  CreateGroupRequestSchema,
  type GroupResponse,
  GroupsQuerySchema,
  type GroupsResponse,
  MessagesQuerySchema,
  type MessagesResponse,
  type OkResponse,
  SearchMessagesQuerySchema,
  type SearchMessagesResponse,
  SendMessageRequestSchema,
  type SendGroupMessageResponse,
  UpdateGroupRequestSchema,
} from "@redaktionen/shared";
import type { FastifyInstance } from "fastify";
import { requireUser } from "../auth/sessions.js";
import type { AppContext } from "../context.js";
import { badRequest } from "../lib/errors.js";
import { paramId, parse } from "../lib/validate.js";
import { listMessages, searchMessages } from "../services/messages.js";
import { toMessage } from "../services/serialize.js";

/** Group chats: the person's own groups only; anyone else gets 404. */
export function registerGroupRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  app.get("/groups", async (req): Promise<GroupsResponse> => {
    const user = requireUser(req);
    const q = parse(GroupsQuerySchema, req.query);
    return { groups: await ctx.groups.list(user, q.archived) };
  });

  app.post("/groups", async (req, reply): Promise<GroupResponse> => {
    const user = requireUser(req);
    const body = parse(CreateGroupRequestSchema, req.body);
    reply.code(201);
    return { group: await ctx.groups.create(user, body) };
  });

  app.get("/groups/:id", async (req): Promise<GroupResponse> => {
    const user = requireUser(req);
    return { group: await ctx.groups.view(await ctx.groups.load(user, paramId(req.params, "Gruppen"))) };
  });

  app.patch("/groups/:id", async (req): Promise<GroupResponse> => {
    const user = requireUser(req);
    const body = parse(UpdateGroupRequestSchema, req.body);
    return { group: await ctx.groups.update(user, paramId(req.params, "Gruppen"), body) };
  });

  /** Deletes the group with its thread (messages, turns, cards). */
  app.delete("/groups/:id", async (req): Promise<OkResponse> => {
    const user = requireUser(req);
    await ctx.groups.remove(user, paramId(req.params, "Gruppen"));
    return { ok: true };
  });

  app.post("/groups/:id/members", async (req, reply): Promise<GroupResponse> => {
    const user = requireUser(req);
    const body = parse(AddGroupMemberRequestSchema, req.body);
    reply.code(201);
    return { group: await ctx.groups.addMember(user, paramId(req.params, "Gruppen"), body.botId) };
  });

  app.delete("/groups/:id/members/:botId", async (req): Promise<GroupResponse> => {
    const user = requireUser(req);
    return {
      group: await ctx.groups.removeMember(user, paramId(req.params, "Gruppen"), paramId(req.params, "Boten", "botId")),
    };
  });

  /**
   * Same page shape and timeline as GET /bots/:id/messages; runs also include every turn a message
   * on the page started (several bots can answer one message).
   */
  app.get("/groups/:id/messages", async (req): Promise<MessagesResponse> => {
    const user = requireUser(req);
    const group = await ctx.groups.load(user, paramId(req.params, "Gruppen"));
    return listMessages(db, group.threadId, user.id, parse(MessagesQuerySchema, req.query), true);
  });

  app.get("/groups/:id/messages/search", async (req): Promise<SearchMessagesResponse> => {
    const user = requireUser(req);
    const group = await ctx.groups.load(user, paramId(req.params, "Gruppen"));
    const q = parse(SearchMessagesQuerySchema, req.query);
    return { messages: await searchMessages(db, group.threadId, user.id, q.q, q.limit) };
  });

  app.post("/groups/:id/messages", async (req, reply): Promise<SendGroupMessageResponse> => {
    const user = requireUser(req);
    const input = parse(SendMessageRequestSchema, req.body);
    // V-07: a file path means the sender's own workspace, which the others in a group cannot open.
    if (input.files?.length) throw badRequest("Filer kan bara bifogas i din egen tråd med en bot, inte i en grupp.");
    const out = await ctx.groups.send(user, paramId(req.params, "Gruppen"), input);
    reply.code(201);
    return { message: toMessage(out.message), runId: out.runId, steered: out.steered, group: out.group };
  });

  /** Marks everything in the group as read (unreadCount). */
  app.post("/groups/:id/read", async (req): Promise<GroupResponse> => {
    const user = requireUser(req);
    return { group: await ctx.groups.markRead(user, paramId(req.params, "Gruppen")) };
  });

  /** Stops the running turn and empties the queue. */
  app.post("/groups/:id/stop", async (req): Promise<GroupResponse> => {
    const user = requireUser(req);
    return { group: await ctx.groups.stop(user, paramId(req.params, "Gruppen")) };
  });
}
