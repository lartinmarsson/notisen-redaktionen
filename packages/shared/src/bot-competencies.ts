import { z } from "zod";

/** Reusable ways of working, independent of tools, connected accounts and schedules. */
export const BotCompetencySchema = z.enum(["editor", "inbox", "reporter", "monitor", "operations"]);
export type BotCompetency = z.infer<typeof BotCompetencySchema>;
export const BotCompetenciesSchema = z.array(BotCompetencySchema)
  .max(BotCompetencySchema.options.length)
  .refine((roles) => new Set(roles).size === roles.length, "Välj varje kompetens högst en gång.");

/** Older watches have one role. Keep the primary field readable by existing clients. */
type WatchRoles = { role: BotCompetency | "general"; additionalRoles?: BotCompetency[] };

export function watchCompetencies(watch?: WatchRoles | null): BotCompetency[] {
  if (!watch || watch.role === "general") return [];
  return [watch.role, ...(watch.additionalRoles ?? [])];
}

export function watchRoles(selected: BotCompetency[]): WatchRoles {
  const [role = "general", ...additionalRoles] = selected;
  return additionalRoles.length ? { role, additionalRoles } : { role };
}
