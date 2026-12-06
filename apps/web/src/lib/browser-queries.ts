"use client";

import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  BlockedDomainsResponse,
  BrowserLoginRequest,
  BrowserLoginsResponse,
  BrowserProfileStatus,
  BrowserSiteRule,
  BrowserSiteRulesResponse,
  BrowserStatusResponse,
  VaultLogin,
  VaultResponse,
  VaultUsage,
  VaultUsageResponse,
} from "@redaktionen/shared";
import { api } from "./api";
import { qk, refetchIfFirstLoad, refresh, updateInbox } from "./queries";

/**
 * The browser and the vault (milestone 5). The same rules as everywhere else: an answer is
 * compared with the cache as it is when it lands, an older copy never overwrites a newer one,
 * and an event for a query whose first load is still running fetches once more after it.
 */

// ---- the browser profile -----------------------------------------------------------------------

/**
 * browser.updated carries no version: an answer to GET /browser that was read before an event
 * arrived must not replace what the event said. Every event bumps this counter; a fetch that
 * saw it change keeps the cached (newer) status.
 */
let browserEvents = 0;

export function useBrowserStatus(enabled = true) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: qk.browser,
    queryFn: async (): Promise<BrowserStatusResponse> => {
      const seen = browserEvents;
      const next = await api.browser();
      const held = qc.getQueryData<BrowserStatusResponse>(qk.browser);
      return held && browserEvents !== seen ? held : next;
    },
    select: (d) => d.browser,
    enabled,
  });
}

export function setBrowserStatus(qc: QueryClient, browser: BrowserProfileStatus): void {
  browserEvents++;
  refetchIfFirstLoad(qc, qk.browser);
  qc.setQueryData<BrowserStatusResponse>(qk.browser, { browser });
}

// ---- "Logga in åt mig" -------------------------------------------------------------------------

/** A request only moves from pending to one final state: a final copy beats a pending one. */
function loginAhead(a: BrowserLoginRequest, b: BrowserLoginRequest): boolean {
  return a.status !== "pending" && b.status === "pending";
}

function mergeLogins(held: BrowserLoginRequest[] | undefined, fetched: BrowserLoginRequest[]): BrowserLoginRequest[] {
  if (!held) return fetched;
  const byId = new Map(held.map((x) => [x.id, x]));
  const merged = fetched.map((x) => {
    const h = byId.get(x.id);
    return h && loginAhead(h, x) ? h : x;
  });
  const ids = new Set(fetched.map((x) => x.id));
  const newest = fetched[0]?.createdAt ?? "";
  return [...held.filter((x) => !ids.has(x.id) && x.createdAt > newest), ...merged];
}

/** All of your login requests, newest first (the thread shows those of the runs it holds). */
export function useBrowserLogins() {
  const qc = useQueryClient();
  return useQuery({
    queryKey: qk.browserLogins,
    queryFn: async (): Promise<BrowserLoginsResponse> => {
      const next = await api.browserLogins();
      return { logins: mergeLogins(qc.getQueryData<BrowserLoginsResponse>(qk.browserLogins)?.logins, next.logins) };
    },
    select: (d) => d.logins,
  });
}

/** One request (the live view's login card): from the list when it is held, else fetched. */
export function useBrowserLogin(id: string | null) {
  const logins = useBrowserLogins();
  const held = id ? logins.data?.find((l) => l.id === id) : undefined;
  const one = useQuery({
    queryKey: ["browserLogin", id ?? ""] as const,
    queryFn: () => api.browserLogin(id!),
    enabled: id !== null && logins.isFetched && !held,
    select: (d) => d.login,
  });
  return { login: held ?? one.data ?? null, loading: id !== null && !held && (logins.isPending || one.isPending), error: one.error };
}

export function upsertBrowserLogin(qc: QueryClient, login: BrowserLoginRequest): void {
  refetchIfFirstLoad(qc, qk.browserLogins);
  qc.setQueryData<BrowserLoginsResponse>(qk.browserLogins, (old) => {
    if (!old) return old;
    const i = old.logins.findIndex((l) => l.id === login.id);
    if (i === -1) return { logins: [login, ...old.logins].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)) };
    if (loginAhead(old.logins[i]!, login)) return old;
    const logins = old.logins.slice();
    logins[i] = login;
    return { logins };
  });
  let held = false;
  updateInbox(qc, (items) => {
    const i = items.findIndex((x) => x.kind === "browser_login" && x.login.id === login.id);
    if (i === -1) return items;
    held = true;
    const item = items[i]!;
    if (item.kind !== "browser_login" || loginAhead(item.login, login)) return items;
    if (login.status !== "pending") return items.filter((_, j) => j !== i);
    return items.map((x, j) => (j === i ? { ...item, login } : x));
  });
  // A new request comes into Väntar på dig with the bot's name: fetch it.
  if (!held && login.status === "pending") void refresh(qc, { queryKey: qk.inbox });
}

// ---- site rules (W-07) -------------------------------------------------------------------------

/** Rules deleted while this tab was open: a list fetched before the deletion must not bring them back. */
const deletedRules = new Set<string>();

const byDomain = (a: BrowserSiteRule, b: BrowserSiteRule) => a.domain.localeCompare(b.domain);

export function useSiteRules(botId: string, enabled = true) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: qk.siteRules(botId),
    queryFn: async (): Promise<BrowserSiteRulesResponse> => {
      const next = await api.siteRules(botId);
      const held = qc.getQueryData<BrowserSiteRulesResponse>(qk.siteRules(botId))?.rules ?? [];
      const ids = new Set(next.rules.map((r) => r.id));
      // A rule stored while the list was read (its event came first) stays.
      const newest = next.rules.reduce((m, r) => (r.createdAt > m ? r.createdAt : m), "");
      const added = held.filter((r) => !ids.has(r.id) && r.createdAt > newest);
      return { rules: [...next.rules, ...added].filter((r) => !deletedRules.has(r.id)).sort(byDomain) };
    },
    select: (d) => d.rules,
    enabled,
  });
}

export function upsertSiteRule(qc: QueryClient, rule: BrowserSiteRule, deletedNow: boolean): void {
  if (deletedNow) deletedRules.add(rule.id);
  if (!deletedNow && deletedRules.has(rule.id)) return;
  const key = qk.siteRules(rule.botId);
  refetchIfFirstLoad(qc, key);
  qc.setQueryData<BrowserSiteRulesResponse>(key, (old) => {
    if (!old) return old;
    const rest = old.rules.filter((r) => r.id !== rule.id);
    return { rules: deletedNow ? rest : [...rest, rule].sort(byDomain) };
  });
}

// ---- the vault (A-01–A-05) ---------------------------------------------------------------------

const deletedLogins = new Set<string>();

export function useVault() {
  const qc = useQueryClient();
  return useQuery({
    queryKey: qk.vault,
    queryFn: async (): Promise<VaultResponse> => {
      const next = await api.vault();
      const held = qc.getQueryData<VaultResponse>(qk.vault)?.logins ?? [];
      const byId = new Map(held.map((l) => [l.id, l]));
      const logins = next.logins
        .filter((l) => !deletedLogins.has(l.id))
        .map((l) => {
          const h = byId.get(l.id);
          return h && h.updatedAt > l.updatedAt ? h : l;
        });
      return { provider: next.provider, logins };
    },
  });
}

/** A login as the hub answered a change (never the password: the hub does not return it). */
export function upsertVaultLogin(qc: QueryClient, login: VaultLogin): void {
  qc.setQueryData<VaultResponse>(qk.vault, (old) => {
    if (!old) return old;
    const i = old.logins.findIndex((l) => l.id === login.id);
    if (i === -1) return { ...old, logins: [...old.logins, login] };
    if (old.logins[i]!.updatedAt > login.updatedAt) return old;
    const logins = old.logins.slice();
    logins[i] = login;
    return { ...old, logins };
  });
}

export function removeVaultLogin(qc: QueryClient, id: string): void {
  deletedLogins.add(id);
  qc.setQueryData<VaultResponse>(qk.vault, (old) => (old ? { ...old, logins: old.logins.filter((l) => l.id !== id) } : old));
}

/** A use (or a denied or refused one) as vault_login.used sent it: first in that login's list. */
export function addVaultUsage(qc: QueryClient, usage: VaultUsage): void {
  qc.setQueryData<VaultUsageResponse>(qk.vaultUsage(usage.loginId), (old) =>
    old && !old.usage.some((u) => u.id === usage.id) ? { usage: [usage, ...old.usage] } : old,
  );
}

/** A-04: every use of a login, newest first. Always fetched fresh when shown. */
export function useVaultUsage(loginId: string, enabled: boolean) {
  return useQuery({
    queryKey: qk.vaultUsage(loginId),
    queryFn: () => api.vaultUsage(loginId),
    select: (d) => d.usage,
    enabled,
    staleTime: 0,
    refetchOnMount: "always",
  });
}

// ---- admin: blocked domains --------------------------------------------------------------------

export function useBlockedDomains() {
  return useQuery({
    queryKey: qk.admin.blockedDomains,
    queryFn: (): Promise<BlockedDomainsResponse> => api.admin.blockedDomains(),
    select: (d) => d.domains,
  });
}

/** The screenshot of a browser card (owner only; the hub answers 404 to anyone else). */
export function screenshotUrl(id: string): string {
  return `/api/browser/screenshots/${encodeURIComponent(id)}`;
}
