"use client";

import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import type {
  AdminBot,
  AdminBotsResponse,
  AdminUserBotsResponse,
  BotBlockedReason,
  BotsResponse,
  MeResponse,
  Substitute,
  SubstituteApproval,
  SubstituteApprovalsResponse,
  SubstitutesResponse,
} from "@redaktionen/shared";
import { type AdminBotFilters, api } from "./api";
import { qk, refresh, updateInbox } from "./queries";

/**
 * Milestone 8 step A: team management (U-07, U-08) and substitutes (G-04). The admin's list of every bot and a
 * person's bots; the substitutes you named and those naming you, and the cards you may decide as a substitute.
 */

export const teamKeys = {
  /** Under ["admin", "bots"]: one list per filter. */
  adminBots: (filters: AdminBotFilters) => ["admin", "bots", filters] as const,
  allAdminBots: ["admin", "bots"] as const,
  /** Under ["admin", "userBots"]: one per person. */
  userBots: (userId: string) => ["admin", "userBots", userId] as const,
  allUserBots: ["admin", "userBots"] as const,
  substitutes: ["substitutes"] as const,
  substituteApprovals: (status: "pending" | "decided") => ["substituteApprovals", status] as const,
};

export const ADMIN_BOTS_PAGE = 50;

export function useAdminBots(filters: AdminBotFilters) {
  return useInfiniteQuery({
    queryKey: teamKeys.adminBots(filters),
    queryFn: ({ pageParam }) => api.admin.bots(filters, pageParam, ADMIN_BOTS_PAGE),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

export function useUserBots(userId: string) {
  return useQuery({ queryKey: teamKeys.userBots(userId), queryFn: () => api.admin.userBots(userId), select: (d) => d.bots });
}

export function useSubstitutes() {
  return useQuery({ queryKey: teamKeys.substitutes, queryFn: api.substitutes });
}

export function useSubstituteApprovals(status: "pending" | "decided", enabled = true) {
  return useQuery({ queryKey: teamKeys.substituteApprovals(status), queryFn: () => api.substituteApprovals(status), select: (d) => d.items, enabled });
}

/** A bot as an admin sees it, wherever an admin list holds it (admin_bot.updated, or an action's answer). */
export function storeAdminBot(qc: QueryClient, bot: AdminBot): void {
  qc.setQueriesData<InfiniteData<AdminBotsResponse, string | undefined>>({ queryKey: teamKeys.allAdminBots }, (old) =>
    old ? { ...old, pages: old.pages.map((p) => ({ ...p, bots: p.bots.map((b) => (b.id === bot.id ? bot : b)) })) } : old,
  );
  // The person's list: replace it there, or take it out of the old owner's list after a move.
  qc.setQueriesData<AdminUserBotsResponse>({ queryKey: teamKeys.allUserBots }, (old) => {
    if (!old) return old;
    const has = old.bots.some((b) => b.id === bot.id);
    if (!has) return old;
    const owner = old.bots.find((b) => b.id === bot.id)?.ownerId;
    if (owner !== bot.ownerId) return { bots: old.bots.filter((b) => b.id !== bot.id) };
    return { bots: old.bots.map((b) => (b.id === bot.id ? bot : b)) };
  });
  // The receiver's list (if open) and the people's bot counts.
  void refresh(qc, { queryKey: teamKeys.userBots(bot.ownerId) });
  void refresh(qc, { queryKey: qk.admin.users });
}

/**
 * The admin's lists after something larger (a move, archiving several): every list refetches, since a filter
 * (owner, archived) may now include or exclude a bot.
 */
export function refreshAdminBots(qc: QueryClient): void {
  void refresh(qc, { queryKey: teamKeys.allAdminBots });
  void refresh(qc, { queryKey: teamKeys.allUserBots });
  void refresh(qc, { queryKey: qk.admin.users });
}

function meId(qc: QueryClient): string | undefined {
  return qc.getQueryData<MeResponse>(qk.me)?.user.id;
}

// ---- a bot of yours moved to someone else -------------------------------------------------------

/**
 * The bots that were yours and moved away while this page was open. The open chat (if it was one of them)
 * says so and goes home, instead of turning into the colleague view of the bot.
 */
const movedAway = new Set<string>();
const movedListeners = new Set<() => void>();
let movedSnapshot: ReadonlySet<string> = new Set();

function noteMovedAway(botId: string): void {
  movedAway.add(botId);
  movedSnapshot = new Set(movedAway);
  for (const l of movedListeners) l();
}

export function forgetMovedAway(botId: string): void {
  if (!movedAway.delete(botId)) return;
  movedSnapshot = new Set(movedAway);
  for (const l of movedListeners) l();
}

export function useMovedAway(): ReadonlySet<string> {
  return useSyncExternalStore(
    (cb) => {
      movedListeners.add(cb);
      return () => movedListeners.delete(cb);
    },
    () => movedSnapshot,
    () => movedSnapshot,
  );
}

/** bot.transferred (to everyone): the old owner's sidebar loses it, the new owner's gains it (bot.updated comes too). */
export function applyBotTransferred(qc: QueryClient, event: { botId: string; fromUserId: string; toUserId: string }): void {
  const me = meId(qc);
  if (me && event.fromUserId === me && event.toUserId !== me) {
    const held = qc.getQueryData<BotsResponse>(qk.bots)?.bots.some((b) => b.id === event.botId);
    qc.setQueryData<BotsResponse>(qk.bots, (old) => (old ? { ...old, bots: old.bots.filter((b) => b.id !== event.botId) } : old));
    if (held) noteMovedAway(event.botId);
    // U-04: nothing the former owner fetched for the bot (thread, memory, runs, events, instructions …) stays
    // cached; every per-bot key has the bot's id second (see qk).
    qc.removeQueries({ predicate: (q) => q.queryKey[1] === event.botId });
    refreshAutomationsAfterMove(qc);
  }
  if (me && event.toUserId === me) {
    forgetMovedAway(event.botId);
    void refresh(qc, { queryKey: qk.bots });
    refreshAutomationsAfterMove(qc);
  }
  void refresh(qc, { queryKey: qk.colleagues });
  void refresh(qc, { queryKey: qk.publicBot(event.botId) });
  void refresh(qc, { queryKey: qk.inbox });
  void refresh(qc, { queryKey: qk.groups });
  void refresh(qc, { queryKey: teamKeys.substitutes });
  refreshAdminBots(qc);
}

function refreshAutomationsAfterMove(qc: QueryClient): void {
  void refresh(qc, { queryKey: qk.automations });
  void refresh(qc, { queryKey: qk.unreadCount });
  void refresh(qc, { queryKey: qk.notifications });
}

// ---- substitutes --------------------------------------------------------------------------------

function upsertById(list: Substitute[], s: Substitute): Substitute[] {
  return list.some((x) => x.id === s.id) ? list.map((x) => (x.id === s.id ? s : x)) : [...list, s];
}

/** substitute.updated (to the owner and the substitute), or the answer to PUT /substitutes. */
export function storeSubstitute(qc: QueryClient, substitute: Substitute): void {
  const me = meId(qc);
  qc.setQueryData<SubstitutesResponse>(teamKeys.substitutes, (old) => {
    if (!old) return old;
    // A changed substitute (another person now) leaves the list of the one it was for.
    const mine = old.mine.filter((s) => s.id !== substitute.id);
    const forMe = old.forMe.filter((s) => s.id !== substitute.id);
    return {
      mine: substitute.ownerId === me ? upsertById(mine, substitute) : mine,
      forMe: substitute.substituteId === me ? upsertById(forMe, substitute) : forMe,
    };
  });
  void refresh(qc, { queryKey: teamKeys.substitutes });
  if (substitute.substituteId === me) void refresh(qc, { queryKey: qk.inbox });
}

/** substitute.deleted, or the answer to DELETE /substitutes/:id. */
export function removeSubstitute(qc: QueryClient, substituteId: string): void {
  let wasForMe = false;
  qc.setQueryData<SubstitutesResponse>(teamKeys.substitutes, (old) => {
    if (!old) return old;
    wasForMe = old.forMe.some((s) => s.id === substituteId);
    return { mine: old.mine.filter((s) => s.id !== substituteId), forMe: old.forMe.filter((s) => s.id !== substituteId) };
  });
  if (wasForMe) void refresh(qc, { queryKey: qk.inbox });
}

/**
 * substitute_approval.updated (to substitutes only): a card you may decide came, or it was decided or closed (by
 * anyone). The inbox item arrives with the refetch (the hub sends inbox.updated too); a decided one leaves at once.
 */
export function applySubstituteApproval(qc: QueryClient, item: SubstituteApproval): void {
  const { approval } = item;
  updateInbox(qc, (items) => {
    const i = items.findIndex((x) => x.kind === "approval" && x.approval.id === approval.id);
    if (i === -1) return items;
    if (approval.status !== "pending") return items.filter((_, j) => j !== i);
    return items.map((x, j) => (j === i && x.kind === "approval" ? { ...x, approval } : x));
  });
  if (approval.status === "pending") void refresh(qc, { queryKey: qk.inbox });
  qc.setQueryData<SubstituteApprovalsResponse>(teamKeys.substituteApprovals("pending"), (old) =>
    old
      ? {
          items:
            approval.status === "pending"
              ? [item, ...old.items.filter((x) => x.approval.id !== approval.id)]
              : old.items.filter((x) => x.approval.id !== approval.id),
        }
      : old,
  );
  if (approval.status !== "pending") void refresh(qc, { queryKey: teamKeys.substituteApprovals("decided") });
}

// ---- words ---------------------------------------------------------------------------------------

/** Why a bot takes no new work (null: it can work), for the admin's list. */
export const BLOCKED_REASON_LABELS: Record<BotBlockedReason, string> = {
  emergency: "Nödstoppet är på",
  archived: "Arkiverad",
  owner_inactive: "Ägaren är avstängd",
  paused: "Pausad",
  no_model: "Ingen modell",
  budget: "Dagsbudgeten är slut",
};

/** "hela tiden", "från 1 dec", "1–14 dec 2026": when a substitute applies. */
export function substitutePeriod(s: Pick<Substitute, "from" | "to">): string {
  const day = (d: string) => {
    const [y, m, dd] = d.split("-").map(Number);
    return new Date(Date.UTC(y!, m! - 1, dd!)).toLocaleDateString("sv-SE", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  };
  if (!s.from && !s.to) return "Hela tiden";
  if (s.from && s.to) return s.from === s.to ? day(s.from) : `${day(s.from)} – ${day(s.to)}`;
  if (s.from) return `Från ${day(s.from)}`;
  return `Till och med ${day(s.to!)}`;
}

/** Today in Stockholm, YYYY-MM-DD (the hub's days are Stockholm days). */
export function stockholmToday(): string {
  return new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Stockholm" });
}
