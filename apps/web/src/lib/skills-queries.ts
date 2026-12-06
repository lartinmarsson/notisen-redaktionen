"use client";

import type { QueryClient } from "@tanstack/react-query";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { AutomationsResponse, Skill, SkillsResponse } from "@redaktionen/shared";
import { api } from "./api";
import { qk, refetchIfFirstLoad, refresh } from "./queries";

/**
 * Skills (R-09, R-10), the workspace (V-07) and the automation overview (M5 step C). Same race
 * rules as the other lists: a copy is never replaced by an older one (`updatedAt`), and a deleted
 * skill stays deleted even when a list read before the deletion arrives later.
 */

// ---- skills ------------------------------------------------------------------------------------

const deletedSkills = new Set<string>();
const byName = (a: Skill, b: Skill) => a.name.localeCompare(b.name, "sv");

export function useSkills(botId: string, enabled = true) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: qk.skills(botId),
    queryFn: async (): Promise<SkillsResponse> => {
      const next = await api.skills(botId);
      const held = new Map((qc.getQueryData<SkillsResponse>(qk.skills(botId))?.skills ?? []).map((s) => [s.id, s]));
      const skills = next.skills
        .filter((s) => !deletedSkills.has(s.id))
        .map((s) => {
          const h = held.get(s.id);
          return h && h.updatedAt > s.updatedAt ? h : s;
        })
        .sort(byName);
      return { skills };
    },
    select: (d) => d.skills,
    enabled,
  });
}

/** A skill as the hub answered a change or sent it (skill.updated). */
export function upsertSkill(qc: QueryClient, skill: Skill, deleted = false): void {
  if (deleted) deletedSkills.add(skill.id);
  if (!deleted && deletedSkills.has(skill.id)) return;
  const key = qk.skills(skill.botId);
  refetchIfFirstLoad(qc, key);
  qc.setQueryData<SkillsResponse>(key, (old) => {
    if (!old) return old;
    const held = old.skills.find((s) => s.id === skill.id);
    if (!deleted && held && held.updatedAt > skill.updatedAt) return old;
    const rest = old.skills.filter((s) => s.id !== skill.id);
    return { skills: deleted ? rest : [...rest, skill].sort(byName) };
  });
  if (!deleted) void refresh(qc, { queryKey: qk.skillVersions(skill.id) });
}

export function useSkillVersions(botId: string, skillId: string, enabled: boolean) {
  return useQuery({
    queryKey: qk.skillVersions(skillId),
    queryFn: () => api.skillVersions(botId, skillId),
    select: (d) => d.versions,
    enabled,
  });
}

// ---- the automation overview ---------------------------------------------------------------------

/** Days of run times fetched for the week view and the next runs. */
export const AUTOMATION_DAYS = 7;

export function useAutomationOverview() {
  return useQuery({
    queryKey: qk.automations,
    queryFn: (): Promise<AutomationsResponse> => api.automations(AUTOMATION_DAYS),
    // Run times move on by themselves: keep the list fresh while it is shown.
    refetchInterval: 60_000,
  });
}

let overviewTimer: ReturnType<typeof setTimeout> | null = null;

/** Something automatic changed: refetch the overview once events have settled (state, last run, times). */
export function refreshAutomations(qc: QueryClient): void {
  if (overviewTimer) clearTimeout(overviewTimer);
  overviewTimer = setTimeout(() => {
    overviewTimer = null;
    void refresh(qc, { queryKey: qk.automations });
  }, 150);
}

// ---- the workspace -------------------------------------------------------------------------------

/** A folder of my workspace ("" = the top). */
export function useWorkspace(path: string) {
  return useQuery({
    queryKey: qk.workspace(path),
    queryFn: () => api.workspace(path || undefined),
    staleTime: 0,
  });
}

/** After an upload or a file a bot wrote: every folder listing is refetched. */
export function refreshWorkspace(qc: QueryClient): void {
  void refresh(qc, { queryKey: ["workspace"] });
}

/** "12 kB", "3,4 MB". */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} kB`;
  const mb = n / (1024 * 1024);
  return `${mb < 10 ? mb.toFixed(1).replace(".", ",") : Math.round(mb)} MB`;
}
