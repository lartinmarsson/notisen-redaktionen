import { z } from "zod";
import { IdSchema, TimestampSchema } from "./common.js";

// ---------------------------------------------------------------------------------------------
// The board (anslagstavlan, S-10, S-11): one board for the whole team.

/** finding: something worth knowing ("fynd"). question: something someone wants help with. */
export const BoardPostKindSchema = z.enum(["finding", "question"]);
export type BoardPostKind = z.infer<typeof BoardPostKindSchema>;

export const BoardPostStatusSchema = z.enum(["open", "taken", "done"]);
export type BoardPostStatus = z.infer<typeof BoardPostStatusSchema>;

/** Who wrote or took something: a bot (with its owner) or a person (bot fields null). */
export const BoardActorSchema = z.object({
  type: z.enum(["bot", "user"]),
  botId: IdSchema.nullable(),
  botName: z.string().nullable(),
  /** The person, or the bot's owner. */
  userId: IdSchema,
  userName: z.string(),
});
export type BoardActor = z.infer<typeof BoardActorSchema>;

export const BoardPostSchema = z.object({
  id: IdSchema,
  title: z.string(),
  body: z.string(),
  /** Free text; a bot's post defaults to the bot's area. Matched against bots' areas later (S-11). */
  area: z.string().nullable(),
  kind: BoardPostKindSchema,
  status: BoardPostStatusSchema,
  author: BoardActorSchema,
  /** Who took it (status taken or done); null while open. */
  takenBy: BoardActorSchema.nullable(),
  /** Short result when set to done. */
  result: z.string().nullable(),
  /**
   * Written by a bot in a task that had received outside content (web page, file, another
   * bot's text …): show it as such (G-07).
   */
  tainted: z.boolean(),
  commentCount: z.number().int(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
  takenAt: TimestampSchema.nullable(),
  doneAt: TimestampSchema.nullable(),
});
export type BoardPost = z.infer<typeof BoardPostSchema>;

export const BoardCommentSchema = z.object({
  id: IdSchema,
  postId: IdSchema,
  author: BoardActorSchema,
  text: z.string(),
  tainted: z.boolean(),
  createdAt: TimestampSchema,
});
export type BoardComment = z.infer<typeof BoardCommentSchema>;

/** GET /board?area=&status=&kind=&q=&limit=&before= — newest first; everyone in the team sees everything. */
export const BoardQuerySchema = z.object({
  /** Case-insensitive substring of the area. */
  area: z.string().trim().max(200).optional(),
  status: BoardPostStatusSchema.optional(),
  kind: BoardPostKindSchema.optional(),
  /** Text in title or body (case-insensitive substring). */
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  /** createdAt of the last post on the previous page. */
  before: TimestampSchema.optional(),
});
export type BoardQuery = z.infer<typeof BoardQuerySchema>;
export const BoardPostsResponseSchema = z.object({ posts: z.array(BoardPostSchema), nextBefore: TimestampSchema.nullable() });
export type BoardPostsResponse = z.infer<typeof BoardPostsResponseSchema>;

/** GET /board/:id */
export const BoardPostResponseSchema = z.object({ post: BoardPostSchema, comments: z.array(BoardCommentSchema) });
export type BoardPostResponse = z.infer<typeof BoardPostResponseSchema>;

/** POST /board */
export const CreateBoardPostRequestSchema = z.object({
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().max(10000).default(""),
  area: z.string().trim().max(200).nullable().optional(),
  kind: BoardPostKindSchema.default("finding"),
});
export type CreateBoardPostRequest = z.infer<typeof CreateBoardPostRequestSchema>;

/** POST /board/:id/comments */
export const CreateBoardCommentRequestSchema = z.object({ text: z.string().trim().min(1).max(5000) });
export type CreateBoardCommentRequest = z.infer<typeof CreateBoardCommentRequestSchema>;
export const BoardCommentResponseSchema = z.object({ comment: BoardCommentSchema });
export type BoardCommentResponse = z.infer<typeof BoardCommentResponseSchema>;

/**
 * PATCH /board/:id. taken: taken by you; open: no longer taken; done: with an optional short result.
 * Anyone may take an open post. Every other change: the person who wrote it (or the owner of
 * the bot that wrote it), whoever took it (or the owner of the bot that took it), or an admin;
 * others get 403.
 */
export const UpdateBoardPostRequestSchema = z.object({
  status: BoardPostStatusSchema,
  result: z.string().trim().max(2000).nullable().optional(),
});
export type UpdateBoardPostRequest = z.infer<typeof UpdateBoardPostRequestSchema>;

/**
 * POST /board/:id/assign — give the post to one of your own bots. It is added to the bot's
 * thread as a message (kind board_post) and starts a task there (queued if the thread is busy).
 * The post becomes taken by that bot.
 */
export const AssignBoardPostRequestSchema = z.object({ botId: IdSchema });
export type AssignBoardPostRequest = z.infer<typeof AssignBoardPostRequestSchema>;
export const AssignBoardPostResponseSchema = z.object({
  post: BoardPostSchema,
  /** The message added to the bot's thread. */
  messageId: IdSchema,
  /** The run started, or null when it waits for the thread to be free. */
  runId: IdSchema.nullable(),
});
export type AssignBoardPostResponse = z.infer<typeof AssignBoardPostResponseSchema>;
