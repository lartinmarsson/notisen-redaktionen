import type { Settings, SettingsResponse } from "@redaktionen/shared";
import { SettingsSchema } from "@redaktionen/shared";
import { sql } from "drizzle-orm";
import type { DbOrTx } from "../db/client.js";
import { settings } from "../db/schema.js";

export const DEFAULT_SETTINGS: Settings = {
  botCapPerUser: 20,
  emergencyStop: false,
  defaultModelId: null,
  defaultFallbackModelId: null,
  defaultReviewModelId: null,
  imageModelId: null,
};

export async function getSettings(db: DbOrTx): Promise<Settings> {
  const rows = await db.select().from(settings);
  const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const r of rows) if (r.key in DEFAULT_SETTINGS) merged[r.key] = r.value;
  return SettingsSchema.parse(merged);
}

export async function updateSettings(db: DbOrTx, patch: Partial<Settings>): Promise<Settings> {
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    // A null setting ("none chosen") is stored as JSON null (the column is NOT NULL).
    const stored = value === null ? sql`'null'::jsonb` : value;
    await db
      .insert(settings)
      .values({ key, value: stored })
      .onConflictDoUpdate({ target: settings.key, set: { value: stored, updatedAt: sql`now()` } });
  }
  return getSettings(db);
}

/** The /settings and /admin/settings body; admins also see the hub's connector configuration. */
export function settingsResponse(
  config: { authMode: SettingsResponse["authMode"]; connectors: { commandsEnabled: boolean; oauthRedirectUri: string } },
  user: { role: string },
  current: Settings,
): SettingsResponse {
  return {
    settings: current,
    authMode: config.authMode,
    ...(user.role === "admin"
      ? { connectorCommandsEnabled: config.connectors.commandsEnabled, oauthRedirectUri: config.connectors.oauthRedirectUri }
      : {}),
  };
}
