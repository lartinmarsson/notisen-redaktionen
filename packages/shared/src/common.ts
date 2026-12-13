import { z } from "zod";

/** All ids are UUIDs. */
export const IdSchema = z.uuid();
export type Id = z.infer<typeof IdSchema>;

/** All timestamps are ISO 8601 strings in UTC (e.g. "2026-12-05T21:30:00.000Z"). */
export const TimestampSchema = z.iso.datetime({ offset: true });

/**
 * The owner's own grouping of routines, webhooks, board triggers and skills: a short name (trimmed,
 * at most 60 characters). null (or an empty string) = no group. There is no group list of its
 * own: the app derives the groups from the values.
 */
export const GroupNameSchema = z.string().trim().max(60).nullable();
export type Timestamp = z.infer<typeof TimestampSchema>;

/** Arbitrary JSON object (tool arguments, event payloads). */
export const JsonObjectSchema = z.record(z.string(), z.unknown());
export type JsonObject = z.infer<typeof JsonObjectSchema>;

export const ErrorCodeSchema = z.enum([
  "bad_request",
  "validation_error",
  "unauthorized",
  "forbidden",
  "not_found",
  "conflict",
  "bot_limit_reached",
  "bot_paused",
  "emergency_stop",
  "budget_exceeded",
  "provider_error",
  "internal_error",
  /** POST /bots/:id/routines/parse: the text could not be read as a routine (422). */
  "routine_unparseable",
  /** POST /bots/:id/routines: the bot already has 50 routines (409). */
  "routine_limit",
  /** POST /webhooks/:id/test: the trigger is paused (409). */
  "webhook_paused",
  /** POST /hooks/:id: more events this hour than the trigger's maxPerHour (429). */
  "rate_limited",
  /** POST /bots/:id/skills (PATCH, restore): another skill of the bot has that name (409). */
  "skill_name_taken",
  /** POST /bots/:id/skills/:id/run: the skill is turned off (409). */
  "skill_disabled",
  /** POST /bots/:id/skills/:id/run: a run is already active in the bot's thread (409). */
  "bot_busy",
  /** PUT /workspace/file: the file is larger than WORKSPACE_UPLOAD_MAX_BYTES (413). */
  "file_too_large",
  /**
   * POST /suggestions/:id/routine: the suggested action says nothing about when (no time, day or interval found,
   * and the Lätt model found none either) (422). The app asks for a time and uses POST /bots/:id/routines/parse
   * or /preview. Other unreadable text is still "routine_unparseable".
   */
  "suggestion_no_schedule",
  /**
   * PUT /workspace/file: your workspace would exceed WORKSPACE_MAX_TOTAL_BYTES (default 1 GB, all your bots
   * together) (413). Swedish message with the use and the limit.
   */
  "workspace_full",
  /**
   * M6: POST /improvements/:id/accept: what the proposal changes has changed since it was made (the instruction,
   * the skill's version, the skill was deleted) (409). Make a new proposal or change it yourself.
   */
  "proposal_outdated",
  /** M6: POST /improvements/:id/undo: the thing was changed again since the proposal was applied (409). */
  "undo_conflict",
  /** M6 step B: Slack did not accept the bot token (PUT /bots/:id/slack). */
  "slack_auth_failed",
  /** M6 step B: the Slack app is already connected to another bot. */
  "slack_app_in_use",
  /** M6 step B: delivery to Slack chosen for a bot without a Slack connection. */
  "slack_not_connected",
  /** "Anslut": the admin's Slack workspace token is missing or Slack rejected it (or creating the app failed). */
  "slack_workspace_failed",
  /** M7 step B: POST/PATCH /admin/users: another person has that e-mail (any case) (409). */
  "user_email_taken",
  /** M7 step B: PATCH /admin/users/:id: an admin cannot deactivate themselves (409). */
  "user_self_deactivate",
  /** M7 step B: PATCH /admin/users/:id: an admin cannot remove their own admin role (409). */
  "user_self_demote",
  /** M7 step B: PATCH /admin/users/:id: the change would leave no active admin (409). */
  "user_last_admin",
  /**
   * M8 step A: POST /admin/users/:id/bots/transfer: the receiver already has a bot with the name of one being moved
   * (409). `error.nameConflicts` lists them with a suggested name; send `renames` to resolve.
   */
  "bot_name_taken",
  /** M8 step A: POST /admin/users/:id/bots/transfer: the receiver is deactivated (409). */
  "transfer_target_inactive",
  /**
   * M8 step A (G-04): a substitute tried something only the owner may do: "Tillåt alltid" (rules stay the owner's),
   * or a card that never goes to a substitute (browser, vault and memory cards) (403).
   */
  "substitute_owner_only",
]);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

/** Every error response has this body. `message` is Swedish and meant for display. */
export const ErrorBodySchema = z.object({
  error: z.object({
    code: ErrorCodeSchema,
    message: z.string(),
    /**
     * For validation errors on tool arguments: one entry per problem. `path` is the field as
     * a JSON pointer ("" for the whole object, "/to", "/items/0/name"); `message` is Swedish.
     */
    fields: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
    /** M8 step A, `bot_name_taken` only: the bots whose names the receiver already uses, each with a free name. */
    nameConflicts: z.array(z.object({ botId: IdSchema, name: z.string(), suggestedName: z.string() })).optional(),
  }),
});
export type ErrorBody = z.infer<typeof ErrorBodySchema>;

export const OkResponseSchema = z.object({ ok: z.literal(true) });
export type OkResponse = z.infer<typeof OkResponseSchema>;

export const HealthResponseSchema = z.object({
  status: z.literal("ok"),
  database: z.enum(["ok", "error"]),
  time: TimestampSchema,
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
