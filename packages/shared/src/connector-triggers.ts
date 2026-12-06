import { z } from "zod";
import { GroupNameSchema, IdSchema, JsonObjectSchema, TimestampSchema } from "./common.js";
import { AutomationRunStatusSchema, AutomationSkipReasonSchema, SelfCheckStatusSchema, SlackChannelIdSchema } from "./automation.js";

// ------------------------------------------------------------------ connector triggers (R-08: new mail, new file)

/**
 * R-08: "Nytt mejl" (mail) or "Ny fil" (file) through one of the bot's connectors, with the owner's own
 * connection (S-05). The hub polls a read-only connector tool (never more often than every 15 minutes, R-02),
 * turns its result into items with ids and fires the owner's task for new, matching items.
 */
export const ConnectorTriggerKindSchema = z.enum(["mail", "file"]);
export type ConnectorTriggerKind = z.infer<typeof ConnectorTriggerKindSchema>;

/** batch (default): one run per poll with all new items; each: one run per item. */
export const ConnectorTriggerModeSchema = z.enum(["batch", "each"]);
export type ConnectorTriggerMode = z.infer<typeof ConnectorTriggerModeSchema>;

export const CONNECTOR_TRIGGER_MIN_INTERVAL_MINUTES = 15;
export const CONNECTOR_TRIGGER_MAX_INTERVAL_MINUTES = 1440;
/** Most items fired by one poll; more new items are recorded as skipped (over_limit). */
export const CONNECTOR_TRIGGER_MAX_ITEMS_PER_POLL = 20;
/** Most items fired per trigger in 24 hours (also the loop guard's rate cap). */
export const CONNECTOR_TRIGGER_MAX_ITEMS_PER_DAY = 100;
/** Most connector triggers per bot. */
export const CONNECTOR_TRIGGER_MAX_PER_BOT = 20;

/**
 * What the owner writes; all optional, all must match (case-insensitive "contains"). Applied by the hub
 * after the items are extracted (and, in step 2's presets, also in the connector's own query).
 * - from: the sender (mail); subject: in the title; words: any of them in the title, sender or snippet;
 * - folder: in the item's folder (files; mail label/folder where the source gives one);
 * - namePattern: the title (file name) matches this pattern, `*` any characters, `?` one ("*.pdf", "faktura*");
 * - hasAttachment (M8 step B, mail): true only mail with attachments, false only mail without, null either. An item
 *   whose source does not say (no `attachments` path in the mapping) never matches true or false;
 * - fileTypes (M8 step B, files): any of them matches — a group (FILE_TYPE_GROUPS: "pdf", "document" …), a mime
 *   type ("application/pdf", "image/*") or an extension (".docx"). Matched against the item's mime type (the
 *   mapping's `mime` path) and the extension of its name.
 * The two M8 fields are optional in requests and stored filters from before; responses always have them.
 */
export const FILE_TYPE_GROUPS = {
  pdf: { label: "PDF", mimes: ["application/pdf"], extensions: [".pdf"] },
  document: {
    label: "Dokument",
    mimes: [
      "application/msword",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.oasis.opendocument.text",
      "application/rtf",
      "application/vnd.google-apps.document",
    ],
    extensions: [".doc", ".docx", ".odt", ".rtf", ".pages"],
  },
  spreadsheet: {
    label: "Kalkylark",
    mimes: [
      "application/vnd.ms-excel",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/vnd.oasis.opendocument.spreadsheet",
      "text/csv",
      "application/vnd.google-apps.spreadsheet",
    ],
    extensions: [".xls", ".xlsx", ".ods", ".csv", ".numbers"],
  },
  presentation: {
    label: "Presentation",
    mimes: [
      "application/vnd.ms-powerpoint",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "application/vnd.oasis.opendocument.presentation",
      "application/vnd.google-apps.presentation",
    ],
    extensions: [".ppt", ".pptx", ".odp", ".key"],
  },
  image: { label: "Bild", mimes: ["image/*"], extensions: [".png", ".jpg", ".jpeg", ".gif", ".webp", ".heic", ".tif", ".tiff", ".bmp", ".svg"] },
  text: { label: "Text", mimes: ["text/plain", "text/markdown"], extensions: [".txt", ".md"] },
  archive: {
    label: "Arkiv",
    mimes: ["application/zip", "application/x-7z-compressed", "application/x-tar", "application/gzip"],
    extensions: [".zip", ".7z", ".tar", ".gz", ".rar"],
  },
  audio: { label: "Ljud", mimes: ["audio/*"], extensions: [".mp3", ".m4a", ".wav", ".ogg", ".flac"] },
  video: { label: "Video", mimes: ["video/*"], extensions: [".mp4", ".mov", ".avi", ".mkv", ".webm"] },
} as const satisfies Record<string, { label: string; mimes: readonly string[]; extensions: readonly string[] }>;
export type FileTypeGroup = keyof typeof FILE_TYPE_GROUPS;
export const FileTypeGroupSchema = z.enum(Object.keys(FILE_TYPE_GROUPS) as [FileTypeGroup, ...FileTypeGroup[]]);

/** One entry of `fileTypes`: a group id, a mime type (`type/sub`, `type/*`) or an extension (`.pdf`). */
export const FileTypeFilterSchema = z
  .string()
  .trim()
  .toLowerCase()
  .refine(
    (v) => v in FILE_TYPE_GROUPS || /^[a-z0-9][a-z0-9.+-]*\/(\*|[a-z0-9][a-z0-9.+-]*)$/.test(v) || /^\.[a-z0-9]{1,10}$/.test(v),
    "Ange en filtypsgrupp (till exempel pdf eller document), en mime-typ (application/pdf, image/*) eller en filändelse (.docx).",
  );

export const ConnectorTriggerFilterSchema = z.object({
  from: z.string().trim().max(200).nullable(),
  subject: z.string().trim().max(200).nullable(),
  words: z.array(z.string().trim().min(1).max(100)).max(20),
  folder: z.string().trim().max(300).nullable(),
  namePattern: z.string().trim().max(200).nullable(),
  hasAttachment: z.boolean().nullable().optional(),
  fileTypes: z.array(FileTypeFilterSchema).max(10).optional(),
});
export type ConnectorTriggerFilter = z.infer<typeof ConnectorTriggerFilterSchema>;

/**
 * owner: paused by the owner; failures: three failed polls or runs in a row (R-05); not_pollable: the source's
 * tool can no longer be polled (not reviewed as a read tool, changed since review, needs approval, blocked for
 * the bot, the bot lost access, the admin removed the source) — `pauseNote` says which, in Swedish.
 */
export const ConnectorTriggerPausedReasonSchema = z.enum(["owner", "failures", "not_pollable"]);
export type ConnectorTriggerPausedReason = z.infer<typeof ConnectorTriggerPausedReasonSchema>;

/**
 * One poll's outcome. ok: polled (items may or may not have fired); baseline: the first poll (or after a long
 * pause / reactivation) recorded what is already there without firing; needs_auth: the owner must sign in again
 * (not a failure; it polls again when connected); refused: the tool may not be polled (the trigger pauses);
 * failed: the call or the extraction failed (counts towards R-05).
 */
export const ConnectorTriggerPollOutcomeSchema = z.enum(["ok", "baseline", "needs_auth", "refused", "failed"]);
export type ConnectorTriggerPollOutcome = z.infer<typeof ConnectorTriggerPollOutcomeSchema>;

/**
 * M8 step B: why a trigger polls nothing right now, computed when it is read (null: it polls on schedule).
 * Checked in this order: owner_deactivated (the owner is deactivated), bot_archived, bot_paused, bot_blocked (the
 * emergency stop, no model, or the daily budget: GET /bots/:id says which), trigger_paused (the trigger itself is
 * paused: `pausedReason` says by whom or why). Not pushed when only the bot or the owner changes: the app
 * refetches the triggers on `bot.updated` / `user.changed` when it shows them.
 */
export const ConnectorTriggerInactiveReasonSchema = z.enum(["owner_deactivated", "bot_archived", "bot_paused", "bot_blocked", "trigger_paused"]);
export type ConnectorTriggerInactiveReason = z.infer<typeof ConnectorTriggerInactiveReasonSchema>;

export const ConnectorTriggerSchema = z.object({
  id: IdSchema,
  botId: IdSchema,
  connectorId: IdSchema,
  connectorName: z.string(),
  kind: ConnectorTriggerKindSchema,
  name: z.string(),
  /** The owner's task (trusted). The items are untrusted data (G-07). */
  task: z.string(),
  filter: ConnectorTriggerFilterSchema,
  mode: ConnectorTriggerModeSchema,
  intervalMinutes: z.number().int(),
  paused: z.boolean(),
  pausedReason: ConnectorTriggerPausedReasonSchema.nullable(),
  /** Swedish: why it paused (failures: the last error; not_pollable: what is wrong). */
  pauseNote: z.string().nullable(),
  consecutiveFailures: z.number().int(),
  /** M8 step B: why nothing is polled now (see ConnectorTriggerInactiveReasonSchema); null when it polls. */
  inactiveReason: ConnectorTriggerInactiveReasonSchema.nullable(),
  lastPollAt: TimestampSchema.nullable(),
  lastPollOutcome: ConnectorTriggerPollOutcomeSchema.nullable(),
  /** Swedish, the last failed poll's message; null after a good poll. */
  lastError: z.string().nullable(),
  nextPollAt: TimestampSchema.nullable(),
  /**
   * "Bevakar från …": items that were there before this time never fire. Set by the first poll, and again after
   * reactivation of the owner or a pause longer than a day. null until the first poll.
   */
  watchingSince: TimestampSchema.nullable(),
  lastEventAt: TimestampSchema.nullable(),
  skillId: IdSchema.nullable(),
  group: z.string().nullable(),
  slackChannelId: z.string().nullable(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type ConnectorTrigger = z.infer<typeof ConnectorTriggerSchema>;

/** POST /bots/:id/connector-triggers — the connector must have a source of that kind and the bot access to it. */
export const CreateConnectorTriggerRequestSchema = z.object({
  connectorId: IdSchema,
  kind: ConnectorTriggerKindSchema,
  name: z.string().trim().min(1).max(100),
  task: z.string().trim().min(1).max(4000),
  filter: ConnectorTriggerFilterSchema.partial().optional(),
  mode: ConnectorTriggerModeSchema.optional(),
  intervalMinutes: z.number().int().min(CONNECTOR_TRIGGER_MIN_INTERVAL_MINUTES).max(CONNECTOR_TRIGGER_MAX_INTERVAL_MINUTES).optional(),
  skillId: IdSchema.nullable().optional(),
  group: GroupNameSchema.optional(),
  slackChannelId: SlackChannelIdSchema.nullable().optional(),
});
export type CreateConnectorTriggerRequest = z.infer<typeof CreateConnectorTriggerRequestSchema>;
/** PATCH /connector-triggers/:id — the connector and kind cannot change. */
export const UpdateConnectorTriggerRequestSchema = CreateConnectorTriggerRequestSchema.omit({ connectorId: true, kind: true }).partial();
export type UpdateConnectorTriggerRequest = z.infer<typeof UpdateConnectorTriggerRequestSchema>;

export const ConnectorTriggerResponseSchema = z.object({ trigger: ConnectorTriggerSchema });
export type ConnectorTriggerResponse = z.infer<typeof ConnectorTriggerResponseSchema>;
export const ConnectorTriggersResponseSchema = z.object({ triggers: z.array(ConnectorTriggerSchema) });
export type ConnectorTriggersResponse = z.infer<typeof ConnectorTriggersResponseSchema>;

/** One extracted item, as the trigger's history shows it (the bot sees the same, marked as untrusted data). */
export const ConnectorTriggerItemSchema = z.object({
  externalId: z.string(),
  title: z.string().nullable(),
  from: z.string().nullable(),
  time: TimestampSchema.nullable(),
  link: z.string().nullable(),
});
export type ConnectorTriggerItem = z.infer<typeof ConnectorTriggerItemSchema>;

/**
 * One run (batch: all items of a poll; each: one item), or skipped. Skip reasons used here: loop (an item a
 * write of this trigger's own runs produced), over_limit (more than 20 per poll or 100 a day), and the
 * bot-block reasons.
 */
export const ConnectorTriggerEventSchema = z.object({
  id: IdSchema,
  triggerId: IdSchema,
  botId: IdSchema,
  items: z.array(ConnectorTriggerItemSchema),
  status: AutomationRunStatusSchema,
  skipReason: AutomationSkipReasonSchema.nullable(),
  runId: IdSchema.nullable(),
  costUsd: z.number(),
  result: z.string().nullable(),
  error: z.string().nullable(),
  deliveryError: z.string().nullable(),
  checkStatus: SelfCheckStatusSchema.nullable(),
  createdAt: TimestampSchema,
  startedAt: TimestampSchema.nullable(),
  endedAt: TimestampSchema.nullable(),
});
export type ConnectorTriggerEvent = z.infer<typeof ConnectorTriggerEventSchema>;
export const ConnectorTriggerEventsResponseSchema = z.object({ events: z.array(ConnectorTriggerEventSchema) });
export type ConnectorTriggerEventsResponse = z.infer<typeof ConnectorTriggerEventsResponseSchema>;

/**
 * The append-only poll log (trigger_polls): counts and an error code only — never the tool's arguments or
 * result. `skipped` counts items by reason: filtered (did not match), loop, over_limit, no_id (no id in the result).
 */
export const ConnectorTriggerPollSchema = z.object({
  id: IdSchema,
  triggerId: IdSchema,
  botId: IdSchema,
  connectorId: IdSchema,
  /** The connector's own tool name. */
  tool: z.string(),
  outcome: ConnectorTriggerPollOutcomeSchema,
  manual: z.boolean(),
  seen: z.number().int(),
  new: z.number().int(),
  fired: z.number().int(),
  skipped: z.record(z.string(), z.number().int()),
  errorCode: z.string().nullable(),
  durationMs: z.number().int(),
  createdAt: TimestampSchema,
});
export type ConnectorTriggerPoll = z.infer<typeof ConnectorTriggerPollSchema>;
export const ConnectorTriggerPollsResponseSchema = z.object({ polls: z.array(ConnectorTriggerPollSchema) });
export type ConnectorTriggerPollsResponse = z.infer<typeof ConnectorTriggerPollsResponseSchema>;
/** POST /connector-triggers/:id/run ("Kör nu"): polls now; the schedule is unchanged. */
export const ConnectorTriggerPollResponseSchema = z.object({ poll: ConnectorTriggerPollSchema, trigger: ConnectorTriggerSchema });
export type ConnectorTriggerPollResponse = z.infer<typeof ConnectorTriggerPollResponseSchema>;

// ------------------------------------------------------------------ sources (admin, per connector and kind)

/**
 * A dotted path into JSON: `messages`, `result.files`, `payload.headers[0].value`; "" or "$" is the value itself.
 * `items` points at the array of items in the tool's result (structuredContent, else the text parsed as JSON);
 * the others are read from each item. Only `items` and `id` are required.
 */
export const TriggerSourcePathsSchema = z.object({
  items: z.string().trim().max(200),
  id: z.string().trim().min(1).max(200),
  title: z.string().trim().max(200).nullable().optional(),
  from: z.string().trim().max(200).nullable().optional(),
  time: z.string().trim().max(200).nullable().optional(),
  link: z.string().trim().max(200).nullable().optional(),
  snippet: z.string().trim().max(200).nullable().optional(),
  folder: z.string().trim().max(200).nullable().optional(),
  /**
   * M8 step B (mail): whether the item has attachments — a boolean, a count, or a list (non-empty = yes). Needed
   * for the `hasAttachment` filter.
   */
  attachments: z.string().trim().max(200).nullable().optional(),
  /** M8 step B (files): the item's mime type; `fileTypes` also matches the name's extension without it. */
  mime: z.string().trim().max(200).nullable().optional(),
});
export type TriggerSourcePaths = z.infer<typeof TriggerSourcePathsSchema>;

/**
 * How the hub polls one connector for one kind: the tool (the server's own name; it must be reviewed as a read
 * tool with no categories), its arguments, and where the items are. String arguments may hold placeholders:
 * `{{since}}` (ISO time to look back to), `{{sinceUnix}}` (seconds), `{{sinceDate}}` (YYYY-MM-DD),
 * `{{folder}}` (the trigger's folder filter), `{{query}}` (the trigger's words, space-separated). `preset`
 * names a built-in mapping (step 2: Gmail, Drive); null = this generic mapping.
 */
export const TriggerSourceSchema = z.object({
  connectorId: IdSchema,
  kind: ConnectorTriggerKindSchema,
  tool: z.string(),
  arguments: JsonObjectSchema,
  paths: TriggerSourcePathsSchema,
  preset: z.string().nullable(),
  updatedAt: TimestampSchema,
});
export type TriggerSource = z.infer<typeof TriggerSourceSchema>;

/** PUT /admin/connectors/:id/trigger-sources/:kind */
export const PutTriggerSourceRequestSchema = z.object({
  tool: z.string().trim().min(1).max(128),
  arguments: JsonObjectSchema.optional(),
  paths: TriggerSourcePathsSchema,
});
export type PutTriggerSourceRequest = z.infer<typeof PutTriggerSourceRequestSchema>;
export const TriggerSourceResponseSchema = z.object({ source: TriggerSourceSchema });
export type TriggerSourceResponse = z.infer<typeof TriggerSourceResponseSchema>;
/** GET /admin/connectors/:id/trigger-sources */
export const TriggerSourcesResponseSchema = z.object({ sources: z.array(TriggerSourceSchema) });
export type TriggerSourcesResponse = z.infer<typeof TriggerSourcesResponseSchema>;

/**
 * POST /admin/connectors/:id/trigger-sources/:kind/test ("Testa") — with a body: tests that mapping unsaved;
 * without: the saved one. Called with the admin's own connection. Plain data for the admin (never given to a model).
 */
export const TestTriggerSourceRequestSchema = PutTriggerSourceRequestSchema.partial();
export type TestTriggerSourceRequest = z.infer<typeof TestTriggerSourceRequestSchema>;
export const TestTriggerSourceResponseSchema = z.object({
  /** The first five extracted items. */
  items: z.array(
    ConnectorTriggerItemSchema.extend({
      snippet: z.string().nullable(),
      folder: z.string().nullable(),
      /** M8 step B: null when the mapping has no `attachments` / `mime` path. */
      hasAttachment: z.boolean().nullable().optional(),
      mime: z.string().nullable().optional(),
    }),
  ),
  /** Items found in the result (with and without id). */
  total: z.number().int(),
  /** Items without an id (they would never fire). */
  withoutId: z.number().int(),
  /** Swedish; null when the call and extraction worked. */
  error: z.string().nullable(),
  errorCode: z.string().nullable(),
});
export type TestTriggerSourceResponse = z.infer<typeof TestTriggerSourceResponseSchema>;

/** GET /bots/:id/connector-trigger-sources — what the owner can choose for this bot: connectors it may read, with a source. */
export const BotTriggerSourcesResponseSchema = z.object({
  sources: z.array(z.object({ connectorId: IdSchema, connectorName: z.string(), kind: ConnectorTriggerKindSchema })),
});
export type BotTriggerSourcesResponse = z.infer<typeof BotTriggerSourcesResponseSchema>;
