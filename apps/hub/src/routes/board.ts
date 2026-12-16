import {
  AssignBoardPostRequestSchema,
  type AssignBoardPostResponse,
  type BoardCommentResponse,
  type BoardPostResponse,
  type BoardPostsResponse,
  BoardQuerySchema,
  CreateBoardCommentRequestSchema,
  CreateBoardPostRequestSchema,
  CreateBoardTaskRequestSchema,
  VerifyBoardTaskRequestSchema,
  type OkResponse,
  UpdateBoardPostRequestSchema,
} from "@redaktionen/shared";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { requireUser } from "../auth/sessions.js";
import { bots } from "../db/schema.js";
import { badRequest, conflict, forbidden, notFound } from "../lib/errors.js";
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

  /** A task ("ärende") for one of your own bots; the verifier (optional) is another of your own bots. */
  app.post("/board/tasks", async (req, reply): Promise<BoardPostResponse> => {
    const user = requireUser(req);
    const body = parse(CreateBoardTaskRequestSchema, req.body);
    const own = async (id: string, role: string) => {
      const [bot] = await ctx.db.select().from(bots).where(eq(bots.id, id));
      if (!bot) throw notFound("Boten");
      if (bot.ownerId !== user.id) throw forbidden(`Du kan bara välja dina egna bots som ${role}.`);
      if (bot.archived) throw conflict(`${bot.name} är arkiverad.`);
      return bot;
    };
    const assignee = await own(body.assigneeBotId, "ansvarig");
    if (!assignee.modelId) throw conflict(`${assignee.name} har ingen modell vald och kan inte arbeta.`);
    const verifier = body.verifierBotId ? await own(body.verifierBotId, "kontrollant") : null;
    if (verifier?.id === assignee.id) throw badRequest("Kontrollanten får inte vara samma bot som den ansvariga.");
    const { post, reused } = await ctx.board.createTask(
      { type: "user", user },
      {
        title: body.title,
        articleId: body.articleId,
        body: body.body,
        area: body.area ?? null,
        expected: body.expected,
        priority: body.priority,
        deadline: body.deadline ? new Date(body.deadline) : null,
        affects: body.affects?.trim() || null,
        assignee,
        verifier,
        chain: [],
      },
    );
    if (reused) return ctx.board.get(post.id);
    reply.code(201);
    return { post, comments: [] };
  });

  app.post("/board/:id/verify", async (req): Promise<BoardPostResponse> => {
    const user = requireUser(req);
    const body = parse(VerifyBoardTaskRequestSchema, req.body);
    const id = paramId(req.params, "Inlägget");
    await ctx.board.verifyTask({ type: "user", user }, id, { approve: body.approve, reason: body.reason ?? null });
    return ctx.board.get(id);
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
