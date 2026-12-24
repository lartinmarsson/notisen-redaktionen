import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { BotsResponse, GroupsResponse, Run, RunsResponse } from "@redaktionen/shared";
import { type MessagesData, qk } from "./queries";

const lastChecked = new WeakMap<object, number>();
const QUIET_MS = 90_000;

function busy(run: Run) {
  return run.status === "running" || run.status === "queued" ||
    (run.status === "waiting_approval" && !!run.waitingForExchangeId);
}

function activeDm(run: Run) {
  return busy(run) && !run.groupId && !run.slackThreadId && run.trigger !== "slack" &&
    run.trigger !== "scan" && run.trigger !== "exchange" && !(run.trigger === "routine" && !run.triggerMessageId);
}

/**
 * Pings and events in other chats can keep a socket healthy even if this chat
 * missed both completion events. Check only open, quiet conversations that still
 * expect a result. Use existing read queries, never replay a send or cancel paging.
 */
export async function recoverQuietThreads(qc: QueryClient, returning = false, now = Date.now()) {
  const cache = qc.getQueryCache();
  const threads = cache.findAll({ type: "active", predicate: ({ queryKey: [kind] }) =>
    kind === "messages" || kind === "groupMessages" || kind === "slackThread" });
  const read = (queryKey: QueryKey) => qc.refetchQueries({ queryKey, type: "active", exact: true }, { cancelRefetch: false });
  await Promise.all(threads.map(async thread => {
    const [kind, id] = thread.queryKey;
    if (typeof id !== "string" || thread.state.fetchStatus !== "idle" ||
        now - thread.state.dataUpdatedAt < (returning ? 15_000 : QUIET_MS) ||
        now - (lastChecked.get(thread) ?? -Infinity) < QUIET_MS) return;
    const pages = qc.getQueryData<MessagesData>(thread.queryKey)?.pages;
    if (!pages?.length) return;

    const dm = kind === "messages";
    const queued = dm && qc.getQueryData<BotsResponse>(qk.bots)?.bots.some(b => b.id === id && b.queuedMessages);
    const group = kind === "groupMessages" ? qc.getQueryData<GroupsResponse>(qk.groups)?.groups.find(g => g.id === id) : undefined;
    const runs = () => qc.getQueryData<RunsResponse>(qk.runs(id))?.runs;
    const active = dm && runs()?.find(activeDm);
    // A summary may have refreshed while the open transcript still shows the old run.
    // Conversely, a group that explicitly waits on the reader needs no periodic reads.
    if (group?.activeRunId && pages.some(p => p.runs.some(r => r.id === group.activeRunId &&
      r.status === "waiting_approval" && !r.waitingForExchangeId))) return;
    if (!active && !queued && !(group && (group.activeRunId || group.queuedBotIds.length)) &&
        !pages.some(p => p.runs.some(dm ? activeDm : busy) || p.messages.some(m => m.status === "streaming" && !m.superseded))) return;

    lastChecked.set(thread, now);
    if (dm) {
      // The short run list is normally enough. Don't reload a long conversation
      // while a slow model or connector is still doing exactly the same work.
      await read(qk.runs(id));
      if (cache.find({ queryKey: thread.queryKey, exact: true }) !== thread || !thread.isActive()) return;
      const current = active && runs()?.find(r => r.id === active.id);
      if (active && current && current.status === active.status && current.updatedAt === active.updatedAt) {
        if (queued) await read(qk.bots);
        return;
      }
      await Promise.all([read(thread.queryKey), (queued || !current || !busy(current)) && read(qk.bots)]);
      return;
    }
    await Promise.all([read(thread.queryKey), group && read(qk.groups)]);
  }));
}
