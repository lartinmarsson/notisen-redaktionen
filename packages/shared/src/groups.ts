import { z } from "zod";
import { IdSchema, TimestampSchema } from "./common.js";
import { MessageSchema } from "./messages.js";

// ---------------------------------------------------------------------------------------------
// Group chats (gruppchatt, milestone 3). A group is a thread with one person (who created it)
// and 2–6 of that person's own bots. The data model keeps members per bot (with each bot's
// owner) so colleagues' bots can be allowed later.

export const GROUP_MIN_BOTS = 2;
export const GROUP_MAX_BOTS = 6;
/** S-09: at most this many turns in a row started by a bot before they wait for the person. */
export const GROUP_MAX_BOT_TURNS = 6;

export const GroupMemberSchema = z.object({
  botId: IdSchema,
  name: z.string(),
  /** The bot's owner (today always the group's owner). */
  ownerId: IdSchema,
  addedAt: TimestampSchema,
});
export type GroupMember = z.infer<typeof GroupMemberSchema>;

export const GroupSchema = z.object({
  id: IdSchema,
  /** The group's thread (messages, runs and approval cards carry it). */
  threadId: IdSchema,
  ownerId: IdSchema,
  name: z.string(),
  /** False while the name is the one suggested from the members' names (it follows them). */
  nameIsCustom: z.boolean(),
  /** In the order they were added; the first is the routing fallback. */
  members: z.array(GroupMemberSchema),
  archived: z.boolean(),
  unreadCount: z.number().int(),
  /** The turn running now (one at a time per group), or null. */
  activeRunId: IdSchema.nullable(),
  activeBotId: IdSchema.nullable(),
  /** Bots whose turns wait, in order. */
  queuedBotIds: z.array(IdSchema),
  /** Turns in a row started by a bot since the person last wrote (max GROUP_MAX_BOT_TURNS). */
  botTurnsInRow: z.number().int(),
  /** Epoch milliseconds when the hub began reading live state. Turn changes do not edit the group row. */
  observedAt: z.number().optional(),
  lastMessageAt: TimestampSchema.nullable(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type Group = z.infer<typeof GroupSchema>;

/** GET /groups?archived=true|false (default: all) — the logged-in person's groups, latest activity first. */
export const GroupsQuerySchema = z.object({
  archived: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
});
export const GroupsResponseSchema = z.object({ groups: z.array(GroupSchema) });
export type GroupsResponse = z.infer<typeof GroupsResponseSchema>;
export const GroupResponseSchema = z.object({ group: GroupSchema });
export type GroupResponse = z.infer<typeof GroupResponseSchema>;

const BotIdsSchema = z
  .array(IdSchema)
  .min(GROUP_MIN_BOTS, `En grupp har minst ${GROUP_MIN_BOTS} bots.`)
  .max(GROUP_MAX_BOTS, `En grupp har högst ${GROUP_MAX_BOTS} bots.`);

/** POST /groups — your own, non-archived bots. Without a name, one is suggested from the bots' names. */
export const CreateGroupRequestSchema = z.object({
  botIds: BotIdsSchema,
  name: z.string().trim().min(1).max(100).optional(),
});
export type CreateGroupRequest = z.infer<typeof CreateGroupRequestSchema>;

/** PATCH /groups/:id — name null goes back to the suggested name. */
export const UpdateGroupRequestSchema = z.object({
  name: z.string().trim().min(1).max(100).nullable().optional(),
  archived: z.boolean().optional(),
});
export type UpdateGroupRequest = z.infer<typeof UpdateGroupRequestSchema>;

/** POST /groups/:id/members — add one of your own bots (the group stays at most 6). */
export const AddGroupMemberRequestSchema = z.object({ botId: IdSchema });
export type AddGroupMemberRequest = z.infer<typeof AddGroupMemberRequestSchema>;

/**
 * POST /groups/:id/messages (same body as a DM message). The hub decides who answers:
 * `addressing` on the returned message says whom and why (it may be filled in a moment
 * later for routing; the update comes as group.message.completed).
 * runId: the turn now handling the message (started, or steered), or null if it waits in the queue.
 */
export const SendGroupMessageResponseSchema = z.object({
  message: MessageSchema,
  runId: IdSchema.nullable(),
  steered: z.boolean(),
  group: GroupSchema,
});
export type SendGroupMessageResponse = z.infer<typeof SendGroupMessageResponseSchema>;
