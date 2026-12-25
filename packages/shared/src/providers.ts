import { z } from "zod";
import { IdSchema, TimestampSchema } from "./common.js";

export const ProviderKindSchema = z.enum(["openai-compatible", "mock"]);
export type ProviderKind = z.infer<typeof ProviderKindSchema>;

/** API keys are never returned, only whether one is set. */
export const ProviderSchema = z.object({
  id: IdSchema,
  name: z.string(),
  kind: ProviderKindSchema,
  baseUrl: z.string().nullable(),
  hasApiKey: z.boolean(),
  enabled: z.boolean(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type Provider = z.infer<typeof ProviderSchema>;

/**
 * What a model is for. "chat": answers in threads (a bot's model, tiers, review). "image": makes pictures
 * (the create_image tool; chosen by an admin as the image model) and is never offered as a bot's model.
 */
export const ModelPurposeSchema = z.enum(["chat", "image"]);
export type ModelPurpose = z.infer<typeof ModelPurposeSchema>;

/** Speed: how much a model thinks before it answers (the provider's reasoning_effort). */
export const ReasoningEffortSchema = z.enum(["minimal", "low", "medium", "high"]);
export type ReasoningEffort = z.infer<typeof ReasoningEffortSchema>;

export const ModelSchema = z.object({
  id: IdSchema,
  providerId: IdSchema,
  providerName: z.string(),
  name: z.string(),
  displayName: z.string(),
  inputPricePerMTok: z.number(),
  outputPricePerMTok: z.number(),
  enabled: z.boolean(),
  purpose: ModelPurposeSchema,
  /**
   * The model takes images (vision). Browser screenshots (browser_screenshot) reach the model as
   * images only then; otherwise it gets text only. Default false.
   */
  supportsImages: z.boolean(),
  /**
   * The model's maker (e.g. "Anthropic", "OpenAI", "xAI", "Google"): what the admin entered, or the hub's guess
   * from the model's name when none was entered (`vendorGuessed`). null: unknown. The independent review (L-02)
   * compares makers; the hub cannot verify it.
   */
  vendor: z.string().nullable(),
  /** True when `vendor` is the hub's guess from the name, not set by an admin. */
  vendorGuessed: z.boolean(),
  /**
   * M6 step C: prompt caching for this model, default off. Only sent to OpenRouter (top-level automatic
   * caching, `cache_control: {type: "ephemeral"}`); other providers never get the field.
   */
  promptCaching: z.boolean(),
  /** M6 step C: price per million cached input tokens (null = the ordinary input price). */
  cachedInputPricePerMTok: z.number().nullable(),
  /**
   * Speed: how much the model thinks before answering, sent as reasoning_effort. null: the provider's
   * default (nothing sent). Not every model takes it; one that refuses gets the call again without it.
   */
  reasoningEffort: ReasoningEffortSchema.nullable(),
});
export type Model = z.infer<typeof ModelSchema>;

export function isCliProxy(name: string): boolean {
  return /^cli[ _-]?proxy(?:[ _-]?api)?$/i.test(name.trim());
}

/** Match model IDs returned by the proxy, not editable display names. */
export function isClaudeChatModel(name: string): boolean {
  return /^(?:anthropic\/)?claude-(?:(?:sonnet|haiku|opus|fable)-\d+(?:[.-]\d+)*|\d+(?:[.-]\d+)*-(?:sonnet|haiku|opus)(?:-\d+)?)(?:-latest)?$/i.test(name);
}

/** Local Swedish hours. A plan affects new work only, never persisted bot settings. */
export const QUOTA_REVIEW_HOURS = [6, 11, 16, 21] as const;
export interface ModelQuotaPlan {
  reason: "normal" | "week" | "fiveHour" | "protect" | "reserve" | "unknown";
  checkedAt: string;
  nextCheckAt: string;
}

export function proxyChatFamily(model: Model | undefined): "GPT" | "Claude" | undefined {
  if (!model?.enabled || model.purpose !== "chat" || !isCliProxy(model.providerName)) return;
  const maker = model.vendor?.toLowerCase();
  if (maker === "openai" && /^(?:openai\/)?(?:gpt|codex)(?:-|$)/i.test(model.name)) return "GPT";
  if (maker === "anthropic" && isClaudeChatModel(model.name)) return "Claude";
}

/** Only cross families on the same connection. If a tier already uses the
 * reserve's family, the other side of the configured pair can back it up.
 * No active reserve means no automatic switching in either direction. */
export function sharedProxyFallback(primary: Model | undefined, reserve: Model | undefined, standard?: Model): Model | undefined {
  const family = proxyChatFamily(primary);
  const backup = proxyChatFamily(reserve);
  if (!primary || !reserve || !family || !backup || primary.providerId !== reserve.providerId) return;
  const target = family === backup ? standard : reserve;
  const other = proxyChatFamily(target);
  if (target && other && other !== family && target.providerId === primary.providerId && target.id !== primary.id) return target;
}

/** Quota routing may only start on the bot's own equally capable Claude reserve. */
export function quotaPairAllowed(from: Model | undefined, to: Model | undefined): boolean {
  return !!from && !!to && proxyChatFamily(from) === "GPT" && sharedProxyFallback(from, to)?.id === to.id &&
    (!from.supportsImages || to.supportsImages);
}

/** Preserve custom names and include the date when distinct snapshots are listed. */
export function modelDisplayName(model: Model): string {
  if (model.name !== model.displayName || !isClaudeChatModel(model.name)) return model.displayName;
  const parts = model.name.toLowerCase().replace(/^anthropic\//, "").split("-").slice(1);
  const family = parts.find(p => /^[a-z]+$/.test(p))!;
  const version = parts.filter(p => /^\d/.test(p) && p.length < 8).join(".");
  const date = parts.find(p => /^\d{8}$/.test(p) || p === "latest");
  return `Claude ${family[0]!.toUpperCase()}${family.slice(1)} ${version}${date ? " · " + date : ""}`;
}

/** Makers the hub knows (its guesses use these spellings). An admin may enter any other name. */
export const KNOWN_MODEL_VENDORS = [
  "Anthropic",
  "OpenAI",
  "xAI",
  "Google",
  "Mistral",
  "Meta",
  "DeepSeek",
  "Alibaba",
  "Cohere",
  "Microsoft",
  "Moonshot",
  "Zhipu",
  "Amazon",
] as const;

/** An admin's maker: a short name; null = unknown (also stops the hub's guess). */
export const ModelVendorSchema = z.string().trim().min(1).max(40).nullable();

/** GET /models — enabled models on enabled providers (for choosing a bot's model). */
export const ModelsResponseSchema = z.object({ models: z.array(ModelSchema) });
export type ModelsResponse = z.infer<typeof ModelsResponseSchema>;

/** GET /admin/providers */
export const ProvidersResponseSchema = z.object({ providers: z.array(ProviderSchema) });
export type ProvidersResponse = z.infer<typeof ProvidersResponseSchema>;
export const ProviderResponseSchema = z.object({ provider: ProviderSchema });
export type ProviderResponse = z.infer<typeof ProviderResponseSchema>;

const BaseUrlSchema = z.url({ protocol: /^https?$/ });

/** POST /admin/providers (kind is always openai-compatible; the mock provider is built in). */
export const CreateProviderRequestSchema = z.object({
  name: z.string().trim().min(1).max(60),
  baseUrl: BaseUrlSchema,
  apiKey: z.string().min(1).nullable().optional(),
  enabled: z.boolean().optional(),
});
export type CreateProviderRequest = z.infer<typeof CreateProviderRequestSchema>;

/** PATCH /admin/providers/:id — apiKey: string sets, null clears, omitted keeps. */
export const UpdateProviderRequestSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  baseUrl: BaseUrlSchema.optional(),
  apiKey: z.string().min(1).nullable().optional(),
  enabled: z.boolean().optional(),
});
export type UpdateProviderRequest = z.infer<typeof UpdateProviderRequestSchema>;

/** POST /admin/providers/:id/sync-models */
export const SyncModelsResponseSchema = z.object({
  added: z.number().int(),
  existing: z.number().int(),
  models: z.array(ModelSchema),
});
export type SyncModelsResponse = z.infer<typeof SyncModelsResponseSchema>;

/** GET /admin/models — all models, including disabled. */
export const AdminModelsResponseSchema = ModelsResponseSchema;

/** POST /admin/models */
export const CreateModelRequestSchema = z.object({
  providerId: IdSchema,
  name: z.string().trim().min(1).max(200),
  displayName: z.string().trim().min(1).max(100).optional(),
  inputPricePerMTok: z.number().min(0).optional(),
  outputPricePerMTok: z.number().min(0).optional(),
  enabled: z.boolean().optional(),
  /** Omitted: the hub guesses from the name (e.g. "gpt-image-…" is an image model). */
  purpose: ModelPurposeSchema.optional(),
  supportsImages: z.boolean().optional(),
  /** Omitted: the hub guesses from the name. null: unknown. */
  vendor: ModelVendorSchema.optional(),
  promptCaching: z.boolean().optional(),
  cachedInputPricePerMTok: z.number().min(0).nullable().optional(),
  /** null: the provider's default. */
  reasoningEffort: ReasoningEffortSchema.nullable().optional(),
});
export type CreateModelRequest = z.infer<typeof CreateModelRequestSchema>;

/** PATCH /admin/models/:id */
export const UpdateModelRequestSchema = z.object({
  displayName: z.string().trim().min(1).max(100).optional(),
  inputPricePerMTok: z.number().min(0).optional(),
  outputPricePerMTok: z.number().min(0).optional(),
  enabled: z.boolean().optional(),
  purpose: ModelPurposeSchema.optional(),
  supportsImages: z.boolean().optional(),
  /** A name sets the maker; null = unknown; "auto" = back to the hub's guess from the name. */
  vendor: z.union([ModelVendorSchema, z.literal("auto")]).optional(),
  promptCaching: z.boolean().optional(),
  cachedInputPricePerMTok: z.number().min(0).nullable().optional(),
  /** null: back to the provider's default. */
  reasoningEffort: ReasoningEffortSchema.nullable().optional(),
});
export type UpdateModelRequest = z.infer<typeof UpdateModelRequestSchema>;
export const ModelResponseSchema = z.object({ model: ModelSchema });
export type ModelResponse = z.infer<typeof ModelResponseSchema>;
