"use client";

import type { Run, ToolCall } from "@redaktionen/shared";
import { ChevronRight, Clock3 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { formatElapsed, formatTime } from "@/lib/format";
import type { TimelineItem } from "./use-timeline";

const DELAY = 30_000;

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
    case "run_code": return "Kör kod";
  }
  return "Väntar på ett verktyg";
}

export function activityFor(run: Run | undefined, items: readonly TimelineItem[]) {
  if (!run || run.endedAt || !(run.status === "running" || run.status === "queued" ||
    (run.status === "waiting_approval" && run.waitingForExchangeId))) return null;
  let latest = Date.parse(run.updatedAt);
  let tool: ToolCall | undefined;
  let writing = false;
  for (const item of items) {
    if (item.kind === "message") {
      const m = item.message;
      if (m.runId === run.id && m.senderType === "bot" && m.kind === "chat" &&
        m.status === "streaming" && !m.superseded && m.text) writing = true;
    } else if (item.kind !== "login" && item.toolCall?.runId === run.id) {
      const call = item.toolCall;
      latest = Math.max(latest, Date.parse(call.finishedAt ?? call.createdAt));
      if (call.outcome === "running" && !call.finishedAt) tool = call;
    }
  }
  if (run.waitingForExchangeId) return { text: "Väntar på en annan bot", latest };
  if (run.status === "queued") return { text: "Väntar på att starta", latest };
  if (run.statusLine === "Granskar svaret …" || run.statusLine === "Granskas av en oberoende modell …")
    return { text: "Granskar svaret", latest };
  if (tool) return { text: toolActivity(tool), latest };
  if (writing) return { text: "Skriver svaret", latest: null };
  return { text: run.statusLine === "Tänker …" ? "Väntar på modellen" : "Bearbetar uppdraget", latest };
}

type Props = { run: Run; items: readonly TimelineItem[]; onInfo: () => void };

export function progressTime(start: number, now: number) {
  return now - start >= DELAY ? formatElapsed(Math.floor((now - start) / 1000) * 1000) : null;
}

/** A local clock only. No polling, transcript updates or repeated live announcements. */
export function RunProgress({ run, items, onInfo }: Props) {
  const start = Date.parse(run.startedAt ?? run.createdAt);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!Number.isFinite(start)) return;
    let timer: ReturnType<typeof setTimeout>;
    function tick() {
      clearTimeout(timer);
      if (document.hidden) return;
      const t = Date.now();
      setNow(t);
      timer = setTimeout(tick, t < start + DELAY ? start + DELAY - t : 5_000);
    }
    tick();
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [start]);
  const elapsed = progressTime(start, now);
  const visible = !!elapsed;
  const activity = useMemo(() => visible ? activityFor(run, items) : null, [visible, run, items]);
  if (!activity) return null;
  return (
    <div className="shrink-0 px-3 pb-2 sm:px-6">
      <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-1.5 text-[13px] text-text-2">
        <button type="button" onClick={onInfo} title="Visa uppdragets steg"
          className="flex min-w-0 max-w-full items-center gap-2 rounded-full bg-surface-2 px-3 py-1.5 hover:text-text"
          data-testid="run-progress">
          <Clock3 className="size-3.5 shrink-0 text-accent-text" aria-hidden />
          <span className="truncate font-medium">{activity.text}</span>
          <span className="tabular shrink-0"><span className="sr-only">Tid sedan start </span>{elapsed}</span>
          {activity.latest !== null && now - activity.latest >= 15_000 && (
            <span className="tabular hidden shrink-0 text-text-3 sm:inline">· Uppdaterat {formatTime(new Date(activity.latest).toISOString())}</span>
          )}
          <ChevronRight className="size-3.5 shrink-0" aria-hidden />
        </button>
      </div>
    </div>
  );
}
