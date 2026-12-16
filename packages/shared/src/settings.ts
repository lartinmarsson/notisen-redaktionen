import { z } from "zod";
import { IdSchema } from "./common.js";

export const SettingsSchema = z.object({
  botCapPerUser: z.number().int().min(1).max(1000),
  emergencyStop: z.boolean(),
  /** Model used for new bots (including the default "Redaktören") when none is given. */
  defaultModelId: IdSchema.nullable(),
  /** Shared GPT/Claude reserve via CLIProxy. Null disables both directions. */
  defaultFallbackModelId: IdSchema.nullable().default(null),
  /**
   * M6 (L-02): the review model for people who have not chosen their own (GET/PUT /review/settings). It must come
   * from another provider than the model that wrote an answer, or that answer is not reviewed ("not_available").
   */
  defaultReviewModelId: IdSchema.nullable(),
  /** The model the create_image tool uses (purpose "image"). null: bots cannot make pictures and are not offered the tool. */
  imageModelId: IdSchema.nullable(),
});
export type Settings = z.infer<typeof SettingsSchema>;

/**
 * How people log in. "dev": pick a user from the list at GET /auth/dev-users (local only).
 * "google": OpenID Connect with Google (M7, U-01); see GET /auth/config.
 */
export const AuthModeSchema = z.enum(["dev", "google"]);
export type AuthMode = z.infer<typeof AuthModeSchema>;

/** GET /settings (any user), GET/PATCH /admin/settings (admin). */
export const SettingsResponseSchema = z.object({
  settings: SettingsSchema,
  /** The hub's login mode, so the app need not probe /auth/dev-users. */
  authMode: AuthModeSchema,
  /** Admins only: whether command (stdio) connectors may be created (CONNECTOR_COMMANDS_ENABLED). */
  connectorCommandsEnabled: z.boolean().optional(),
  /** Admins only: the OAuth redirect URL the hub uses — the one to register with providers. */
  oauthRedirectUri: z.string().optional(),
});
export type SettingsResponse = z.infer<typeof SettingsResponseSchema>;

export const UpdateSettingsRequestSchema = z.object({
  botCapPerUser: z.number().int().min(1).max(1000).optional(),
  defaultModelId: IdSchema.nullable().optional(),
  defaultFallbackModelId: IdSchema.nullable().optional(),
  defaultReviewModelId: IdSchema.nullable().optional(),
  imageModelId: IdSchema.nullable().optional(),
});
export type UpdateSettingsRequest = z.infer<typeof UpdateSettingsRequestSchema>;

/** POST /admin/emergency-stop */
export const EmergencyStopRequestSchema = z.object({ active: z.boolean() });
export type EmergencyStopRequest = z.infer<typeof EmergencyStopRequestSchema>;
