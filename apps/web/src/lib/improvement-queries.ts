"use client";

import type { QueryClient } from "@tanstack/react-query";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import type {
  ImprovementProposal,
  ImprovementsResponse,
  Reflection,
  ReflectionSettings,
  ReflectionSettingsResponse,
  ReflectionsResponse,
  ReviewSettings,
  ReviewSettingsResponse,
  ToolWish,
  ToolWishesResponse,
} from "@redaktionen/shared";
import { api } from "./api";
import { qk, refetchIfFirstLoad, refresh, updateInbox } from "./queries";

/**
 * Self-improvement (milestone 6): the review settings, weekly reflections, improvement proposals
 * (förbättringsförslag), the instruction's history, metrics and missing-tool wishes. Same race rules
 * as the other lists: a copy is never replaced by an older one (`updatedAt`, or for a reflection its
 * end), and events write into the same cache the views read.
 */

// ---- the independent review's model ------------------------------------------------------------

export function useReviewSettings() {
  return useQuery({ queryKey: qk.reviewSettings, queryFn: api.reviewSettings, select: (d) => d.settings });
}

export function setReviewSettings(qc: QueryClient, settings: ReviewSettings): void {
  qc.setQueryData<ReviewSettingsResponse>(qk.reviewSettings, { settings });
}

// ---- the weekly reflection ------------------------------------------------------------------------

export function useReflectionSettings(botId: string, enabled = true) {
  return useQuery({ queryKey: qk.reflection(botId), queryFn: () => api.reflection(botId), select: (d) => d.settings, enabled });
}

export function setReflectionSettings(qc: QueryClient, settings: ReflectionSettings): void {
  qc.setQueryData<ReflectionSettingsResponse>(qk.reflection(settings.botId), { settings });
}

export function useReflections(botId: string, enabled = true) {
  return useQuery({ queryKey: qk.reflections(botId), queryFn: () => api.reflections(botId, 20), select: (d) => d.reflections, enabled });
}

/** How far a reflection has come: a running one never replaces one that has ended. */
const ended = (r: Reflection) => (r.status === "running" ? 0 : 1);

export function upsertReflection(qc: QueryClient, reflection: Reflection): void {
  const key = qk.reflections(reflection.botId);
  refetchIfFirstLoad(qc, key);
  qc.setQueryData<ReflectionsResponse>(key, (old) => {
    if (!old) return old;
    const i = old.reflections.findIndex((r) => r.id === reflection.id);
    if (i === -1) return { reflections: [reflection, ...old.reflections] };
    if (ended(old.reflections[i]!) > ended(reflection)) return old;
    const reflections = old.reflections.slice();
    reflections[i] = reflection;
    return { reflections };
  });
  // Its run time moves the settings' last and next reflection.
  if (reflection.status !== "running") void refresh(qc, { queryKey: qk.reflection(reflection.botId) });
}

// ---- improvement proposals ------------------------------------------------------------------------

const waiting = (p: ImprovementProposal) => p.status === "open";

/**
 * Förslag answered from a card stay where they were (with their new status, and Ångra after Godta)
 * until the person leaves Väntar på dig, though the inbox no longer holds them. Only ids answered
 * here; kept up to date by upsertImprovement.
 */
const kept = new Map<string, ImprovementProposal>();
const keptListeners = new Set<() => void>();
let keptVersion = 0;
const bumpKept = () => {
  keptVersion++;
  for (const l of keptListeners) l();
};
export function keepDecided(proposal: ImprovementProposal): void {
  const held = kept.get(proposal.id);
  if (held && held.updatedAt > proposal.updatedAt) return;
  kept.set(proposal.id, proposal);
  bumpKept();
}
export function clearKeptDecided(): void {
  if (kept.size === 0) return;
  kept.clear();
  bumpKept();
}
export function useKeptDecided(): ImprovementProposal[] {
  useSyncExternalStore(
    (l) => {
      keptListeners.add(l);
      return () => keptListeners.delete(l);
    },
    () => keptVersion,
    () => 0,
  );
  return [...kept.values()];
}

export function useImprovements(botId: string, enabled = true) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: qk.improvements(botId),
    queryFn: async (): Promise<ImprovementsResponse> => {
      const next = await api.improvements(botId);
      const held = new Map((qc.getQueryData<ImprovementsResponse>(qk.improvements(botId))?.proposals ?? []).map((p) => [p.id, p]));
      return {
        proposals: next.proposals.map((p) => {
          const h = held.get(p.id);
          return h && h.updatedAt > p.updatedAt ? h : p;
        }),
      };
    },
    select: (d) => d.proposals,
    enabled,
  });
}

/**
 * A proposal as the hub answered a decision or sent it (improvement.updated): in the bot's list and
 * in Väntar på dig, where only open ones wait (a snoozed one comes back as open at its time).
 */
export function upsertImprovement(qc: QueryClient, proposal: ImprovementProposal): void {
  if (kept.has(proposal.id)) keepDecided(proposal);
  const key = qk.improvements(proposal.botId);
  refetchIfFirstLoad(qc, key);
  let stale = false;
  qc.setQueryData<ImprovementsResponse>(key, (old) => {
    if (!old) return old;
    const i = old.proposals.findIndex((p) => p.id === proposal.id);
    if (i === -1) return { proposals: [proposal, ...old.proposals] };
    if (old.proposals[i]!.updatedAt > proposal.updatedAt) {
      stale = true;
      return old;
    }
    const proposals = old.proposals.slice();
    proposals[i] = proposal;
    return { proposals };
  });
  if (stale) return;
  let held = false;
  updateInbox(qc, (items) => {
    const i = items.findIndex((x) => x.kind === "improvement" && x.proposal.id === proposal.id);
    if (i === -1) return items;
    held = true;
    const h = items[i] as Extract<(typeof items)[number], { kind: "improvement" }>;
    if (h.proposal.updatedAt > proposal.updatedAt) return items;
    if (!waiting(proposal)) return items.filter((_, j) => j !== i);
    return items.map((x, j) => (j === i ? { kind: "improvement" as const, proposal } : x));
  });
  // A new open proposal (or one back from "Senare"): the inbox decides its place.
  if (waiting(proposal) && !held) void refresh(qc, { queryKey: qk.inbox });
}

// ---- the instruction's history ----------------------------------------------------------------------

export function useInstructionVersions(botId: string, enabled: boolean) {
  return useQuery({
    queryKey: qk.instructionVersions(botId),
    queryFn: () => api.instructionVersions(botId),
    select: (d) => d.versions,
    enabled,
    staleTime: 0,
    refetchOnMount: "always",
  });
}

// ---- metrics -------------------------------------------------------------------------------------------

export function useMetrics(botId: string, days: 7 | 30 | 90, enabled = true) {
  return useQuery({ queryKey: qk.metrics(botId, days), queryFn: () => api.metrics(botId, days), select: (d) => d.metrics, enabled, staleTime: 60_000 });
}

// ---- missing-tool wishes (admins) ---------------------------------------------------------------------

export function useToolWishes(enabled: boolean) {
  return useQuery({ queryKey: qk.admin.toolWishes, queryFn: api.admin.toolWishes, select: (d) => d.wishes, enabled });
}

export function upsertToolWish(qc: QueryClient, wish: ToolWish): void {
  qc.setQueryData<ToolWishesResponse>(qk.admin.toolWishes, (old) => {
    if (!old) return old;
    const i = old.wishes.findIndex((w) => w.id === wish.id);
    if (i === -1) return { wishes: [wish, ...old.wishes] };
    const held = old.wishes[i]!;
    // A wish only ever closes: never back to open from an older copy.
    if (held.status !== "open" && wish.status === "open") return old;
    const wishes = old.wishes.slice();
    wishes[i] = wish;
    return { wishes };
  });
  let held = false;
  updateInbox(qc, (items) => {
    const i = items.findIndex((x) => x.kind === "tool_wish" && x.wish.id === wish.id);
    if (i === -1) return items;
    held = true;
    return wish.status === "open" ? items.map((x, j) => (j === i ? { kind: "tool_wish" as const, wish } : x)) : items.filter((_, j) => j !== i);
  });
  if (wish.status === "open" && !held) void refresh(qc, { queryKey: qk.inbox });
}
