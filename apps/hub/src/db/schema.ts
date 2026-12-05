import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type {
  ActionCategory,
  ActorType,
  ApprovalReason,
  ApprovalStatus,
  Avatar,
  BotStatus,
  FeedbackRating,
  MemoryScope,
  MessageStatus,
  ProviderKind,
  Role,
  RunStatus,
  SenderType,
  ToolCallOutcome,
  ToolClass,
  ToolRule,
} from "@redaktionen/shared";
import type { RunState } from "../engine/state.js";

const id = () => uuid("id").primaryKey().defaultRandom();
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => ts("created_at").notNull().defaultNow();
const updatedAt = () => ts("updated_at").notNull().defaultNow();
const money = (name: string) => numeric(name, { precision: 14, scale: 6, mode: "number" });

export const users = pgTable("users", {
  id: id(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  role: text("role").$type<Role>().notNull().default("member"),
  lastLoginAt: ts("last_login_at"),
  createdAt: createdAt(),
});

export const sessions = pgTable(
  "sessions",
  {
    id: id(),
    tokenHash: text("token_hash").notNull().unique(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: ts("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

/** Small key/value store for admin settings. */
export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: updatedAt(),
});

export const providers = pgTable("providers", {
  id: id(),
  name: text("name").notNull().unique(),
  kind: text("kind").$type<ProviderKind>().notNull(),
  baseUrl: text("base_url"),
  /** AES-256-GCM, see lib/crypto.ts. */
  apiKeyEncrypted: text("api_key_encrypted"),
  enabled: boolean("enabled").notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const models = pgTable(
  "models",
  {
    id: id(),
    providerId: uuid("provider_id")
      .notNull()
      .references(() => providers.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    displayName: text("display_name").notNull(),
    inputPricePerMTok: money("input_price_per_mtok").notNull().default(0),
    outputPricePerMTok: money("output_price_per_mtok").notNull().default(0),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("models_provider_name_uq").on(t.providerId, t.name)],
);

export const bots = pgTable(
  "bots",
  {
    id: id(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    label: text("label"),
    area: text("area"),
    instructions: text("instructions"),
    avatar: jsonb("avatar").$type<Avatar>().notNull(),
    modelId: uuid("model_id").references(() => models.id, { onDelete: "set null" }),
    status: text("status").$type<BotStatus>().notNull().default("idle"),
    errorMessage: text("error_message"),
    paused: boolean("paused").notNull().default(false),
    archived: boolean("archived").notNull().default(false),
    pinned: boolean("pinned").notNull().default(false),
    hidden: boolean("hidden").notNull().default(false),
    isPrimary: boolean("is_primary").notNull().default(false),
    notifications: boolean("notifications").notNull().default(true),
    dailyBudgetUsd: money("daily_budget_usd"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("bots_owner_name_uq").on(t.ownerId, sql`lower(${t.name})`),
    uniqueIndex("bots_one_primary_uq").on(t.ownerId).where(sql`${t.isPrimary}`),
  ],
);

/** private: one owner + one bot. group / bot_to_bot are reserved for milestone 2. */
export const threads = pgTable("threads", {
  id: id(),
  type: text("type").$type<"private" | "group" | "bot_to_bot">().notNull(),
  title: text("title"),
  createdAt: createdAt(),
});

export const threadParticipants = pgTable(
  "thread_participants",
  {
    id: id(),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    botId: uuid("bot_id").references(() => bots.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("thread_participants_thread_idx").on(t.threadId),
    index("thread_participants_bot_idx").on(t.botId),
    index("thread_participants_user_idx").on(t.userId),
  ],
);

/** Per thread and user: everything up to lastReadAt has been read. */
export const threadReads = pgTable(
  "thread_reads",
  {
    threadId: uuid("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    lastReadAt: ts("last_read_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.threadId, t.userId] })],
);

export const runs = pgTable(
  "runs",
  {
    id: id(),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    trigger: text("trigger").$type<"message">().notNull(),
    triggerMessageId: uuid("trigger_message_id"),
    status: text("status").$type<RunStatus>().notNull(),
    statusLine: text("status_line"),
    error: text("error"),
    modelId: uuid("model_id").references(() => models.id, { onDelete: "set null" }),
    modelName: text("model_name"),
    steps: integer("steps").notNull().default(0),
    tokensIn: integer("tokens_in").notNull().default(0),
    tokensOut: integer("tokens_out").notNull().default(0),
    costUsd: money("cost_usd").notNull().default(0),
    costEstimated: boolean("cost_estimated").notNull().default(false),
    /** Persisted loop state so a parked run can resume after a restart. */
    state: jsonb("state").$type<RunState>(),
    startedAt: ts("started_at"),
    endedAt: ts("ended_at"),
    createdAt: createdAt(),
    /** Bumped by a trigger on every UPDATE (strictly increasing, see migration 0003). */
    updatedAt: updatedAt(),
  },
  (t) => [
    index("runs_bot_created_idx").on(t.botId, t.createdAt),
    // Never two active runs in one thread.
    uniqueIndex("runs_one_active_per_thread_uq")
      .on(t.threadId)
      .where(sql`${t.status} in ('queued', 'running', 'waiting_approval')`),
  ],
);

export const messages = pgTable(
  "messages",
  {
    id: id(),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    senderType: text("sender_type").$type<SenderType>().notNull(),
    senderUserId: uuid("sender_user_id").references(() => users.id, { onDelete: "set null" }),
    senderBotId: uuid("sender_bot_id").references(() => bots.id, { onDelete: "set null" }),
    text: text("text").notNull(),
    replyToId: uuid("reply_to_id"),
    runId: uuid("run_id").references(() => runs.id, { onDelete: "set null" }),
    status: text("status").$type<MessageStatus>().notNull().default("complete"),
    /** A user message handed to a run that was already active. */
    steered: boolean("steered").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("messages_thread_created_idx").on(t.threadId, t.createdAt),
    index("messages_thread_created_id_idx").on(t.threadId, t.createdAt, t.id),
    index("messages_run_idx").on(t.runId),
    index("messages_fts_idx").using("gin", sql`to_tsvector('swedish', ${t.text})`),
  ],
);

export const messageFeedback = pgTable(
  "message_feedback",
  {
    id: id(),
    messageId: uuid("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    rating: text("rating").$type<FeedbackRating>().notNull(),
    comment: text("comment"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("message_feedback_uq").on(t.messageId, t.userId)],
);

export const toolRules = pgTable(
  "tool_rules",
  {
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    tool: text("tool").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    rule: text("rule").$type<ToolRule>(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.botId, t.tool] })],
);

export const approvals = pgTable(
  "approvals",
  {
    id: id(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    threadId: uuid("thread_id").notNull(),
    toolCallId: uuid("tool_call_id").notNull(),
    tool: text("tool").notNull(),
    categories: jsonb("categories").$type<ActionCategory[]>().notNull(),
    summary: text("summary").notNull(),
    /** rule: the bot's rule asked; external_content: memory write in a run that read outside content. */
    reason: text("reason").$type<ApprovalReason>().notNull().default("rule"),
    arguments: jsonb("arguments").$type<Record<string, unknown>>().notNull(),
    editedArguments: jsonb("edited_arguments").$type<Record<string, unknown>>(),
    status: text("status").$type<ApprovalStatus>().notNull().default("pending"),
    resolutionNote: text("resolution_note"),
    decidedBy: uuid("decided_by").references(() => users.id, { onDelete: "set null" }),
    decidedAt: ts("decided_at"),
    expiresAt: ts("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("approvals_owner_status_idx").on(t.ownerId, t.status),
    index("approvals_run_idx").on(t.runId),
  ],
);

export const toolCalls = pgTable(
  "tool_calls",
  {
    id: id(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    /** The id the model gave the call (used to match the tool result). */
    modelCallId: text("model_call_id").notNull(),
    tool: text("tool").notNull(),
    toolClass: text("tool_class").$type<ToolClass>().notNull(),
    categories: jsonb("categories").$type<ActionCategory[]>().notNull(),
    /** Redacted copy of the arguments. */
    arguments: jsonb("arguments").$type<Record<string, unknown>>().notNull(),
    outcome: text("outcome").$type<ToolCallOutcome>().notNull(),
    error: text("error"),
    durationMs: integer("duration_ms"),
    approvalId: uuid("approval_id"),
    createdAt: createdAt(),
    finishedAt: ts("finished_at"),
  },
  (t) => [index("tool_calls_run_idx").on(t.runId)],
);

export const memoryNotes = pgTable(
  "memory_notes",
  {
    id: id(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    scope: text("scope").$type<MemoryScope>().notNull(),
    /** Set for scope "bot"; deleting the bot deletes its notes. */
    botId: uuid("bot_id").references(() => bots.id, { onDelete: "cascade" }),
    createdByBotId: uuid("created_by_bot_id").references(() => bots.id, { onDelete: "set null" }),
    text: text("text").notNull(),
    sourceMessageId: uuid("source_message_id").references(() => messages.id, {
      onDelete: "set null",
    }),
    replacesId: uuid("replaces_id"),
    replacedById: uuid("replaced_by_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("memory_notes_owner_idx").on(t.ownerId, t.scope)],
);

/** Append-only: UPDATE, DELETE and TRUNCATE are rejected by triggers (see migrations). */
export const events = pgTable(
  "events",
  {
    id: id(),
    createdAt: createdAt(),
    actorType: text("actor_type").$type<ActorType>().notNull(),
    actorId: uuid("actor_id"),
    type: text("type").notNull(),
    objectType: text("object_type"),
    objectId: uuid("object_id"),
    /** No foreign keys: entries outlive deleted bots. */
    botId: uuid("bot_id"),
    ownerId: uuid("owner_id"),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [
    index("events_bot_created_idx").on(t.botId, t.createdAt),
    index("events_created_idx").on(t.createdAt),
    // Keyset paging by (created_at, id).
    index("events_created_id_idx").on(t.createdAt, t.id),
  ],
);

export const outbox = pgTable("outbox", {
  id: id(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  botId: uuid("bot_id"),
  runId: uuid("run_id"),
  to: text("to").notNull(),
  subject: text("subject").notNull(),
  body: text("body").notNull(),
  transport: text("transport").notNull(),
  createdAt: createdAt(),
});
