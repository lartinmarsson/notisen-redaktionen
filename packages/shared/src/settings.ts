import { z } from "zod";
import { IdSchema } from "./common.js";

export const SettingsSchema = z.object({
  botCapPerUser: z.number().int().min(1).max(1000),
  emergencyStop: z.boolean(),
  /** Model used for new bots (including the default "Redaktören") when none is given. */
  defaultModelId: IdSchema.nullable(),
});
export type Settings = z.infer<typeof SettingsSchema>;

/** GET /settings (any user), GET/PATCH /admin/settings (admin). */
export const SettingsResponseSchema = z.object({ settings: SettingsSchema });
export type SettingsResponse = z.infer<typeof SettingsResponseSchema>;

export const UpdateSettingsRequestSchema = z.object({
  botCapPerUser: z.number().int().min(1).max(1000).optional(),
  defaultModelId: IdSchema.nullable().optional(),
});
export type UpdateSettingsRequest = z.infer<typeof UpdateSettingsRequestSchema>;

/** POST /admin/emergency-stop */
export const EmergencyStopRequestSchema = z.object({ active: z.boolean() });
export type EmergencyStopRequest = z.infer<typeof EmergencyStopRequestSchema>;
