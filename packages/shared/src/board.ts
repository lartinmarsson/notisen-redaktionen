import { z } from "zod";
import { IdSchema, TimestampSchema } from "./common.js";

// ---------------------------------------------------------------------------------------------
// The board (anslagstavlan, S-10, S-11): one board for the whole team.

/**
 * finding: something worth knowing ("fynd"). question: something someone wants help with.
 * task: an "ärende" with a responsible bot, "Klart när", evidence and a check by someone else.
 */
export const BoardPostKindSchema = z.enum(["finding", "question", "task"]);
export type BoardPostKind = z.infer<typeof BoardPostKindSchema>;

/** The kinds a plain post (POST /board, board_post) may have; tasks are created with POST /board/tasks or task_create. */
export const BoardNoteKindSchema = z.enum(["finding", "question"]);
export type BoardNoteKind = z.infer<typeof BoardNoteKindSchema>;

/** review: only tasks — the responsible bot has handed in evidence and waits for the check ("Väntar på kontroll"). */
export const BoardPostStatusSchema = z.enum(["open", "taken", "review", "done"]);
export type BoardPostStatus = z.infer<typeof BoardPostStatusSchema>;

export const TaskPrioritySchema = z.enum(["low", "normal", "high", "urgent"]);
export type TaskPriority = z.infer<typeof TaskPrioritySchema>;

/**
 * Why a task counts as stuck ("Fastnat"): deadline passed and not done; rejected three times or more
 * (no more automatic runs start); or waiting for the check for more than 24 hours.
 */
export const TaskStuckReasonSchema = z.enum(["deadline", "rejected", "review_wait"]);
export type TaskStuckReason = z.infer<typeof TaskStuckReasonSchema>;

/** After this many rejections no more automatic runs start for a task; it is stuck until a person acts. */
export const TASK_MAX_REJECTIONS = 3;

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

/** The task part of a post (kind "task"); the responsible bot is the post's takenBy. */
export const BoardTaskSchema = z.object({
  /** Public article number or UUID. Unrelated tasks and older posts have no article. */
  articleId: z.string().optional(),
  /** Running number, shown as #12. */
  number: z.number().int(),
  priority: TaskPrioritySchema,
  deadline: TimestampSchema.nullable(),
  /** Affected sites or systems (free text). */
  affects: z.string().nullable(),
  /** "Klart när": how to see that it is solved. */
  expected: z.string(),
  /**
   * The bot that checks the work (never the responsible bot). Null: the person who created the task
   * (or the creating bot's owner) checks it in the app.
   */
  verifier: BoardActorSchema.nullable(),
  /** What the responsible bot handed in last (task_submit). */
  evidence: z.string().nullable(),
  submittedAt: TimestampSchema.nullable(),
  /** Times the check said no. */
  reopenCount: z.number().int(),
  /** Set when the task is stuck ("Fastnat"); null otherwise. */
  stuck: TaskStuckReasonSchema.nullable(),
});
export type BoardTask = z.infer<typeof BoardTaskSchema>;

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
  /** Set on tasks (kind "task"), null on other posts. */
  task: BoardTaskSchema.nullable(),
});
export type BoardPost = z.infer<typeof BoardPostSchema>;

/** comment: an ordinary comment. On tasks also: evidence (handed in), approved, rejected (the reason is the text). */
export const BoardCommentKindSchema = z.enum(["comment", "evidence", "approved", "rejected"]);
export type BoardCommentKind = z.infer<typeof BoardCommentKindSchema>;

export const BoardCommentSchema = z.object({
  id: IdSchema,
  postId: IdSchema,
  kind: BoardCommentKindSchema,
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
  kind: BoardNoteKindSchema.default("finding"),
});
export type CreateBoardPostRequest = z.infer<typeof CreateBoardPostRequestSchema>;

/**
 * POST /board/tasks — a person creates a task ("ärende") for one of their own bots. The task goes to the
 * bot's thread and starts a run there (queued if the thread is busy). verifierBotId: another of your own
 * bots that checks the work; leave it out and you check it yourself in the app. Response: BoardPostResponse (201).
 */
export const CreateBoardTaskRequestSchema = z.object({
  articleId: z.string().trim().min(1).max(64).optional(),
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().max(10000).default(""),
  expected: z.string().trim().min(1).max(2000),
  assigneeBotId: IdSchema,
  verifierBotId: IdSchema.nullable().optional(),
  priority: TaskPrioritySchema.default("normal"),
  deadline: TimestampSchema.nullable().optional(),
  affects: z.string().trim().max(500).nullable().optional(),
  area: z.string().trim().max(200).nullable().optional(),
});
export type CreateBoardTaskRequest = z.infer<typeof CreateBoardTaskRequestSchema>;

/**
 * POST /board/:id/verify — a person checks a task that waits for the check (status review). Allowed when the
 * task has no verifier bot and you created it (or own the bot that did), or you are an admin. approve: done;
 * otherwise back to the responsible bot with the reason (a new run, unless it has been rejected three times).
 * Response: BoardPostResponse.
 */
export const VerifyBoardTaskRequestSchema = z
  .object({ approve: z.boolean(), reason: z.string().trim().max(2000).optional() })
  .refine((v) => v.approve || !!v.reason, { message: "Skriv varför ärendet underkänns.", path: ["reason"] });
export type VerifyBoardTaskRequest = z.infer<typeof VerifyBoardTaskRequestSchema>;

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
