import { z } from "zod";
import { IdSchema, JsonObjectSchema, TimestampSchema } from "./common.js";
import { ActionCategorySchema, ToolClassSchema } from "./tools.js";

export const RunTriggerSchema = z.enum(["message"]);
export type RunTrigger = z.infer<typeof RunTriggerSchema>;

export const RunStatusSchema = z.enum([
  "queued",
  "running",
  "waiting_approval",
  "completed",
  "failed",
  "stopped",
]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const ACTIVE_RUN_STATUSES = ["queued", "running", "waiting_approval"] as const;

export const ToolCallOutcomeSchema = z.enum([
  /** Executing right now. */
  "running",
  /** Parked until the owner decides. */
  "pending_approval",
  "ok",
  "error",
  /** The owner declined. */
  "denied",
  /** Refused by the gateway (blocked rule, disabled tool, never-allowed category, memory rule). */
  "refused",
  /** Run stopped while the tool was pending or running. */
  "aborted",
]);
export type ToolCallOutcome = z.infer<typeof ToolCallOutcomeSchema>;

export const ToolCallSchema = z.object({
  id: IdSchema,
  runId: IdSchema,
  botId: IdSchema,
  tool: z.string(),
  toolClass: ToolClassSchema,
  categories: z.array(ActionCategorySchema),
  /** Arguments as called; values that look like secrets are replaced by "[dold]". */
  arguments: JsonObjectSchema,
  outcome: ToolCallOutcomeSchema,
  error: z.string().nullable(),
  durationMs: z.number().int().nullable(),
  approvalId: IdSchema.nullable(),
  /** Set for connector tools. */
  connectorId: IdSchema.nullable(),
  createdAt: TimestampSchema,
  finishedAt: TimestampSchema.nullable(),
});
export type ToolCall = z.infer<typeof ToolCallSchema>;

export const RunSchema = z.object({
  id: IdSchema,
  botId: IdSchema,
  threadId: IdSchema,
  trigger: RunTriggerSchema,
  triggerMessageId: IdSchema.nullable(),
  status: RunStatusSchema,
  /** Short Swedish status line, e.g. "Hämtar sidan …". */
  statusLine: z.string().nullable(),
  /** Swedish error text when status is "failed". */
  error: z.string().nullable(),
  modelId: IdSchema.nullable(),
  modelName: z.string().nullable(),
  steps: z.number().int(),
  tokensIn: z.number().int(),
  tokensOut: z.number().int(),
  costUsd: z.number(),
  /** True when the provider did not report usage and tokens were estimated. */
  costEstimated: z.boolean(),
  startedAt: TimestampSchema.nullable(),
  endedAt: TimestampSchema.nullable(),
  createdAt: TimestampSchema,
  /**
   * Moves forward on every change to the run, strictly increasing at millisecond resolution.
   * A copy with an older updatedAt than one already held is stale and can be discarded.
   */
  updatedAt: TimestampSchema,
});
export type Run = z.infer<typeof RunSchema>;

/** GET /bots/:id/runs?limit= */
export const RunsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export const RunsResponseSchema = z.object({ runs: z.array(RunSchema) });
export type RunsResponse = z.infer<typeof RunsResponseSchema>;

/** GET /runs/:id */
export const RunDetailResponseSchema = z.object({
  run: RunSchema,
  toolCalls: z.array(ToolCallSchema),
});
export type RunDetailResponse = z.infer<typeof RunDetailResponseSchema>;

/** POST /runs/:id/stop */
export const StopRunResponseSchema = z.object({ run: RunSchema });
export type StopRunResponse = z.infer<typeof StopRunResponseSchema>;
