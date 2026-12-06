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

export const ModelSchema = z.object({
  id: IdSchema,
  providerId: IdSchema,
  providerName: z.string(),
  name: z.string(),
  displayName: z.string(),
  inputPricePerMTok: z.number(),
  outputPricePerMTok: z.number(),
  enabled: z.boolean(),
  /**
   * The model takes images (vision). Browser screenshots (browser_screenshot) reach the model as
   * images only then; otherwise it gets text only. Default false.
   */
  supportsImages: z.boolean(),
});
export type Model = z.infer<typeof ModelSchema>;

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
  supportsImages: z.boolean().optional(),
});
export type CreateModelRequest = z.infer<typeof CreateModelRequestSchema>;

/** PATCH /admin/models/:id */
export const UpdateModelRequestSchema = z.object({
  displayName: z.string().trim().min(1).max(100).optional(),
  inputPricePerMTok: z.number().min(0).optional(),
  outputPricePerMTok: z.number().min(0).optional(),
  enabled: z.boolean().optional(),
  supportsImages: z.boolean().optional(),
});
export type UpdateModelRequest = z.infer<typeof UpdateModelRequestSchema>;
export const ModelResponseSchema = z.object({ model: ModelSchema });
export type ModelResponse = z.infer<typeof ModelResponseSchema>;
