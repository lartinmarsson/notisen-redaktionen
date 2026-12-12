"use client";

import type { Bot, Followup } from "@redaktionen/shared";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { AlarmClock } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import { formatAhead } from "@/lib/format";
import { qk, refresh } from "@/lib/queries";
import { Button } from "../ui/button";
import { useToast } from "../ui/toast";

/**
 * Uppföljningar: what the bots have booked for themselves (schedule_followup), earliest first, with
 * the time in Swedish time. The owner can remove one; nothing else to edit. Hidden while there are none.
 */
export function FollowupList({ bots, showBot }: { bots: Bot[]; showBot: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const results = useQueries({
    queries: bots.map((b) => ({ queryKey: qk.followups(b.id), queryFn: () => api.followups(b.id) })),
  });
  const items = results
    .flatMap((r) => r.data?.followups ?? [])
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  if (items.length === 0) return null;
  const nameOf = (id: string) => bots.find((b) => b.id === id)?.name ?? "";

  const remove = async (f: Followup) => {
    setBusy(f.id);
    try {
      await api.deleteFollowup(f.id);
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(null);
      void refresh(qc, { queryKey: qk.followups(f.botId) });
    }
  };

  return (
    <section aria-labelledby="followups-heading" data-testid="followup-list">
      <h2 id="followups-heading" className="mb-1 flex items-baseline gap-2 px-1 text-[12px] font-semibold tracking-wide text-text-3 uppercase">
        Uppföljningar
        <span className="tabular font-medium">{items.length}</span>
        <span className="truncate font-normal tracking-normal normal-case">Som botarna har bokat åt sig själva</span>
      </h2>
      <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
        {items.map((f) => (
          <li key={f.id} className="flex items-center gap-3 px-3 py-2.5" data-testid="followup-row" data-id={f.id}>
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-line bg-surface-2">
              <AlarmClock className="size-4 text-text-2" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13.5px] font-medium">{f.name}</p>
              <p className="truncate text-[12.5px] text-text-3" title={f.task}>
                {f.task}
              </p>
            </div>
            <div className="shrink-0 text-right">
              <p className="tabular text-[12.5px] text-text-2" data-testid="followup-due">
                {formatAhead(f.dueAt)}
              </p>
              {showBot && <p className="text-[12px] text-text-3">{nameOf(f.botId)}</p>}
            </div>
            <Button size="sm" variant="ghost" disabled={busy === f.id} onClick={() => void remove(f)} aria-label={`Ta bort uppföljningen ${f.name}`} data-testid="followup-remove">
              Ta bort
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
