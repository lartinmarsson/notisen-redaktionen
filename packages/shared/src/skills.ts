import { z } from "zod";
import { GroupNameSchema, IdSchema, TimestampSchema } from "./common.js";
import { RunStatusSchema } from "./runs.js";

/**
 * Skills (R-09, R-10, milestone 5): a saved way for one bot to do a task – name, a one-line
 * description (the bot uses it to decide when the skill fits), ordered steps, requirements on the
 * result, and tools that always ask while the skill is in use. A skill only makes a run stricter:
 * nothing in it grants a tool, a permission or budget (L-08). Only the bot's owner sees and
 * manages its skills (U-04). Every change is a new version; earlier versions are kept (L-06).
 */

const SkillText = (max: number) => z.string().trim().min(1).max(max);

export const SkillFieldsSchema = z.object({
  /** Unique per bot (case-insensitive). */
  name: SkillText(100),
  /** One line: when the skill fits. */
  description: SkillText(300),
  /** Ordered steps, at least one. */
  steps: z.array(SkillText(2000)).min(1).max(30),
  /** Requirements on the result; checked by the self-check, which is on for runs using the skill. */
  requirements: z.array(SkillText(1000)).max(20),
  /** Tool names that always ask (a card every call) while the skill is in use. */
  askTools: z.array(SkillText(200)).max(50),
});
export type SkillFields = z.infer<typeof SkillFieldsSchema>;

export const SkillStatsSchema = z.object({
  /** Runs that used the skill (attached from the start or with use_skill). */
  runCount: z.number().int(),
  lastRunAt: TimestampSchema.nullable(),
  /** How the latest of those runs ended (or where it is now). */
  lastRunStatus: RunStatusSchema.nullable(),
});
export type SkillStats = z.infer<typeof SkillStatsSchema>;

export const SkillSchema = SkillFieldsSchema.extend({
  id: IdSchema,
  botId: IdSchema,
  enabled: z.boolean(),
  /** The current version (1 for a new skill; every change and every restore adds one). */
  version: z.number().int(),
  /**
   * Names in askTools that are not tools this bot has (unknown, or a connector tool the bot cannot
   * use). They are kept as written but have no effect.
   */
  askToolsUnknown: z.array(z.string()),
  stats: SkillStatsSchema,
  /** The owner's own group (GroupNameSchema); null = none. Not versioned. */
  group: z.string().nullable(),
  /** M6 (L-02): a run using the skill is important and gets the independent review. Not versioned. */
  important: z.boolean(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type Skill = z.infer<typeof SkillSchema>;

/** created: the first version; updated: a change; restored: an old version made current again. */
export const SkillVersionChangeSchema = z.enum(["created", "updated", "restored"]);
export type SkillVersionChange = z.infer<typeof SkillVersionChangeSchema>;

export const SkillVersionSchema = SkillFieldsSchema.extend({
  version: z.number().int(),
  enabled: z.boolean(),
  change: SkillVersionChangeSchema,
  /** For "restored": the version that was made current. */
  restoredFrom: z.number().int().nullable(),
  /** owner: written by the owner; bot: proposed with propose_skill and approved by the owner. */
  author: z.enum(["owner", "bot"]),
  createdAt: TimestampSchema,
});
export type SkillVersion = z.infer<typeof SkillVersionSchema>;

/** POST /bots/:id/skills — 201 { skill }; 409 code "skill_name_taken". */
export const CreateSkillRequestSchema = SkillFieldsSchema.extend({
  requirements: SkillFieldsSchema.shape.requirements.optional(),
  askTools: SkillFieldsSchema.shape.askTools.optional(),
  enabled: z.boolean().optional(),
  /** The owner's own group; null or "" = none. */
  group: GroupNameSchema.optional(),
  /** M6 (L-02): runs using the skill get the independent review. Default false. */
  important: z.boolean().optional(),
});
export type CreateSkillRequest = z.infer<typeof CreateSkillRequestSchema>;

/** PATCH /bots/:id/skills/:skillId — any field; a real change adds a version. */
export const UpdateSkillRequestSchema = SkillFieldsSchema.partial().extend({
  enabled: z.boolean().optional(),
  /** Changing only the group adds no version. */
  group: GroupNameSchema.optional(),
  /** Like the group: changing it adds no version. */
  important: z.boolean().optional(),
});
export type UpdateSkillRequest = z.infer<typeof UpdateSkillRequestSchema>;

/** POST /bots/:id/skills/:skillId/restore — makes that version current, as a new version. */
export const RestoreSkillRequestSchema = z.object({ version: z.number().int().min(1) });
export type RestoreSkillRequest = z.infer<typeof RestoreSkillRequestSchema>;

export const SkillsResponseSchema = z.object({ skills: z.array(SkillSchema) });
export type SkillsResponse = z.infer<typeof SkillsResponseSchema>;
export const SkillResponseSchema = z.object({ skill: SkillSchema });
export type SkillResponse = z.infer<typeof SkillResponseSchema>;
/** GET /bots/:id/skills/:skillId/versions — newest first. */
export const SkillVersionsResponseSchema = z.object({ versions: z.array(SkillVersionSchema) });
export type SkillVersionsResponse = z.infer<typeof SkillVersionsResponseSchema>;

/**
 * POST /runs/:id/skill-draft — a draft from a finished run, not saved: name, description, steps
 * and requirements written by the bot's Lätt model from the run's task and tool calls; askTools
 * proposed by the hub from the writing or approval-category tools the run used. The owner edits it
 * and saves with POST /bots/:id/skills.
 * source: model (the Lätt model wrote it), demo (the demo model's fixed draft), fallback (the model
 * gave nothing usable; the hub's own draft from the task and tool calls).
 */
export const SkillDraftSchema = SkillFieldsSchema.extend({ source: z.enum(["model", "demo", "fallback"]) });
export type SkillDraft = z.infer<typeof SkillDraftSchema>;
export const SkillDraftResponseSchema = z.object({ draft: SkillDraftSchema });
export type SkillDraftResponse = z.infer<typeof SkillDraftResponseSchema>;

/**
 * POST /bots/:id/skills/:skillId/run — starts a run in the bot's own thread with the skill attached
 * from the start. `input` is the person's message for it (default: "Kör färdigheten …"); a system
 * line names the skill. 201 { messageId, runId }; 409 code "bot_busy" while a run is active in the
 * thread; 409 "skill_disabled" for a disabled skill.
 */
export const RunSkillRequestSchema = z.object({ input: z.string().trim().min(1).max(20000).optional() });
export type RunSkillRequest = z.infer<typeof RunSkillRequestSchema>;
/** runId is null when no run could start (budget, emergency stop, no model): the message says why, as for any message. */
export const RunSkillResponseSchema = z.object({ messageId: IdSchema, runId: IdSchema.nullable() });
export type RunSkillResponse = z.infer<typeof RunSkillResponseSchema>;
