"use client";

import type { Run, ToolCall } from "@redaktionen/shared";
import { ChevronRight, CircleAlert, Clock3, ListChecks } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { formatElapsed, formatTime } from "@/lib/format";
import { useLiveReplies } from "@/lib/live-replies";
import type { TimelineItem } from "./use-timeline";

const DELAY = 30_000;
const DIRECT_DELAY = 2_000;

// Use the configured connector label, never a tool-supplied argument, status,
// URL or prefix guessed from the call. A connector may have any local name.
function toolActivity(call: ToolCall) {
  if (call.connectorId) {
    const name = call.connectorName?.trim();
    const label = name && /^[\p{L}\d][\p{L}\d .&()-]{0,40}$/u.test(name) ? name : "en koppling";
    return call.toolClass === "read" ? `Hämtar från ${label}` : `Väntar på ${label}`;
  }
  switch (call.tool) {
    case "web_fetch": return "Läser en webbsida";
    case "web_search": return "Söker på webben";
    case "create_image": return "Skapar en bild";
    case "create_map": return "Skapar en karta";
    case "search_tools": return "Letar efter rätt verktyg";
    case "read_file": return "Läser en fil";
    case "list_files": return "Letar efter filer";
    case "ask_bot": return "Frågar en annan bot";
    case "hand_off": return "Lämnar över uppdraget";
    case "run_code": return "Kör kod";
  }
  return "Väntar på ett verktyg";
}

type Activity = { text: string; latest: number | null; steps?: number; warning?: string };

export function activityFor(run: Run | undefined, items: readonly TimelineItem[]): Activity | null {
  if (!run || run.endedAt || !(run.status === "running" || run.status === "queued" ||
    (run.status === "waiting_approval" && run.waitingForExchangeId))) return null;
  let latest = Date.parse(run.updatedAt);
  let tool: ToolCall | undefined;
  let writing = false;
  let steps = 0;
  let refused = 0;
  let uncertain = false;
  for (const item of items) {
    if (item.kind === "approval" && item.approval.runId === run.id && item.approval.status === "pending") return null;
    if (item.kind === "message") {
      const m = item.message;
      if (m.runId === run.id && m.senderType === "bot" && m.kind === "chat" &&
        m.status === "streaming" && !m.superseded && m.text) writing = true;
    } else if (item.kind !== "login" && item.toolCall?.runId === run.id) {
      const call = item.toolCall;
      if (call.outcome === "pending_approval") return null;
      latest = Math.max(latest, Date.parse(call.finishedAt ?? call.createdAt));
      if (call.outcome === "running" && !call.finishedAt) tool = call;
      if (call.finishedAt && call.outcome !== "running") steps++;
      if (call.outcome === "refused") refused++;
      if (call.toolClass === "write" && call.outcome === "error" &&
          (call.errorCode === "connector_timeout" || call.errorCode === "connector_connection_lost")) uncertain = true;
    }
  }
  const reviewing = run.statusLine === "Granskar svaret …" || run.statusLine === "Granskas av en oberoende modell …";
  const text = run.waitingForExchangeId ? "Väntar på en annan bot"
    : run.status === "queued" ? "Väntar på att starta"
    : reviewing ? "Granskar svaret"
    : tool ? toolActivity(tool)
    : writing ? "Skriver svaret"
    : run.statusLine === "Tänker …" ? "Väntar på modellen" : "Bearbetar uppdraget";
  const warning = uncertain ? "Obekräftad ändring" : refused === 1 ? "1 spärrat steg" : refused ? `${refused} spärrade steg` : null;
  return { text, latest: text === "Skriver svaret" ? null : latest, ...(steps ? { steps } : {}), ...(warning ? { warning } : {}) };
}

type Props = { run: Run; items: readonly TimelineItem[]; onInfo: () => void };

export function progressTime(start: number, now: number) {
  return now - start >= DELAY ? formatElapsed(Math.floor((now - start) / 1000) * 1000) : null;
}

export function progressDelay(run: Run) {
  return run.trigger === "message" ? DIRECT_DELAY : DELAY;
}

/** Sample only this run's existing events. No network traffic or rerenders
 * of the transcript, and no changing announcements for a screen reader. */
export function RunProgress({ run, items, onInfo }: Props) {
  const start = Date.parse(run.startedAt ?? run.createdAt);
  const showAt = start + progressDelay(run);
  const live = useLiveReplies();
  const [activity, setActivity] = useState<(Activity & { elapsed: string | null; updated: string | null }) | null>(null);
  const sample = useEffectEvent((now: number) => {
    const current = activityFor(run, items);
    const elapsed = progressTime(start, now);
    // When the user chose live text, the answer itself shows early progress.
    if (!current || (live && current.latest === null && !elapsed && !current.warning)) {
      if (activity) setActivity(null);
      return;
    }
    const updated = elapsed && current.latest !== null && now - current.latest >= 15_000
      ? formatTime(new Date(current.latest).toISOString()) : null;
    if (current.text !== activity?.text || current.steps !== activity.steps ||
        current.warning !== activity.warning || updated !== activity.updated || elapsed !== activity.elapsed) {
      setActivity({ ...current, elapsed, updated });
    }
  });
  useEffect(() => {
    if (!Number.isFinite(showAt)) return;
    let timer: ReturnType<typeof setTimeout>;
    function tick() {
      clearTimeout(timer);
      if (document.hidden) return;
      const t = Date.now();
      if (t >= showAt) sample(t);
      timer = setTimeout(tick, t < showAt ? showAt - t : 1_000);
    }
    tick();
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [showAt]);
  if (!activity) return null;
  const Icon = activity.warning ? CircleAlert : activity.elapsed ? Clock3 : ListChecks;
  return (
    <div className="shrink-0 px-3 pb-2 sm:px-6">
      <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-1.5 text-[13px] text-text-2">
        <button type="button" onClick={onInfo} title="Visa uppdragets steg"
          className="flex min-w-0 max-w-full items-center gap-2 rounded-full bg-surface-2 px-3 py-1.5 hover:text-text"
          data-testid="run-progress">
          <Icon className={`size-3.5 shrink-0 ${activity.warning ? "text-attention" : "text-accent-text"}`} aria-hidden />
          <span className="truncate font-medium">{activity.text}</span>
          {activity.warning ? <span className="shrink-0 text-attention">· {activity.warning}</span>
            : !!activity.steps && <span className="tabular shrink-0">· {activity.steps} steg</span>}
          {activity.elapsed && <span className="tabular shrink-0">· <span className="sr-only">Tid sedan start </span>{activity.elapsed}</span>}
          {activity.updated && <span className="tabular hidden shrink-0 text-text-3 sm:inline">· Uppdaterat {activity.updated}</span>}
          <ChevronRight className="size-3.5 shrink-0" aria-hidden />
        </button>
      </div>
    </div>
  );
}
