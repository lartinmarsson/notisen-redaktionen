import {
  AssignBoardPostRequestSchema,
  type AssignBoardPostResponse,
  type BoardCommentResponse,
  type BoardPostResponse,
  type BoardPostsResponse,
  BoardQuerySchema,
  CreateBoardCommentRequestSchema,
  CreateBoardPostRequestSchema,
  type OkResponse,
  UpdateBoardPostRequestSchema,
} from "@redaktionen/shared";
import type { FastifyInstance } from "fastify";
import { requireUser } from "../auth/sessions.js";
import type { AppContext } from "../context.js";
import { paramId, parse } from "../lib/validate.js";

/** The team's board (S-10, S-11): everyone sees and may comment on every post. */
export function registerBoardRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get("/board", async (req): Promise<BoardPostsResponse> => {
    requireUser(req);
    return ctx.board.list(parse(BoardQuerySchema, req.query));
  });

  app.get("/board/:id", async (req): Promise<BoardPostResponse> => {
    requireUser(req);
    return ctx.board.get(paramId(req.params, "Inlägget"));
  });

  app.post("/board", async (req, reply): Promise<BoardPostResponse> => {
    const user = requireUser(req);
    const body = parse(CreateBoardPostRequestSchema, req.body);
    const post = await ctx.board.create({ type: "user", user }, body);
    reply.code(201);
    return { post, comments: [] };
  });

  app.post("/board/:id/comments", async (req, reply): Promise<BoardCommentResponse> => {
    const user = requireUser(req);
    const body = parse(CreateBoardCommentRequestSchema, req.body);
    const comment = await ctx.board.comment({ type: "user", user }, paramId(req.params, "Inlägget"), body.text);
    reply.code(201);
    return { comment };
  });

  app.patch("/board/:id", async (req): Promise<BoardPostResponse> => {
    const user = requireUser(req);
    const body = parse(UpdateBoardPostRequestSchema, req.body);
    const id = paramId(req.params, "Inlägget");
    await ctx.board.setStatus(user, id, body.status, body.result);
    return ctx.board.get(id);
  });

  /** The person who posted it, the posting bot's owner, or an admin (else 403). */
  app.delete("/board/:id", async (req): Promise<OkResponse> => {
    const user = requireUser(req);
    await ctx.board.remove(user, paramId(req.params, "Inlägget"));
    return { ok: true };
  });

  app.post("/board/:id/assign", async (req): Promise<AssignBoardPostResponse> => {
    const user = requireUser(req);
    const body = parse(AssignBoardPostRequestSchema, req.body);
    return ctx.board.assign(user, paramId(req.params, "Inlägget"), body.botId);
  });
}
