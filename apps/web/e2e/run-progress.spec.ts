import { expect, test } from "@playwright/test";
import type { Bot, Message, Run, ToolCall } from "@redaktionen/shared";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { activityFor, progressDelay, progressTime } from "../src/components/chat/run-progress";
import { queueLabel } from "../src/components/chat/queued-messages";
import type { TimelineItem } from "../src/components/chat/use-timeline";
import { markBotRead, qk } from "../src/lib/queries";
import { applyRealtimeEvent } from "../src/lib/realtime-cache";

const now = Date.parse("2026-01-15T12:15:00Z");
const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString();
const run = { id: "run", status: "running", startedAt: ago(30), createdAt: ago(60), updatedAt: ago(20),
  statusLine: "Tänker …" } as Run;
function tool(fields: Partial<ToolCall>): TimelineItem {
  return { kind: "tool", id: "tool", at: ago(10), toolCall: {
    runId: run.id, tool: "relay__get_post", outcome: "running", createdAt: ago(10), ...fields,
  } as ToolCall };
}

test("short, terminal and user-approval runs stay quiet, exchange waits remain visible", () => {
  expect(progressDelay({ ...run, trigger: "message" })).toBe(2_000);
  expect(progressDelay({ ...run, trigger: "webhook" })).toBe(30_000);
  expect(progressDelay({ ...run, trigger: "routine" })).toBe(30_000);
  expect(progressTime(now - 29_999, now)).toBeNull();
  expect(progressTime(now - 30_000, now)).toBe("30 s");
  expect(progressTime(now - 65_200, now)).toBe("1 min 5 s");
  expect(activityFor(undefined, [])).toBeNull();
  expect(activityFor(run, [])).toEqual({ text: "Väntar på modellen", latest: Date.parse(ago(20)) });
  for (const status of ["completed", "failed", "stopped", "waiting_approval"] as const)
    expect(activityFor({ ...run, status }, [])).toBeNull();
  expect(activityFor({ ...run, status: "waiting_approval", waitingForExchangeId: "exchange" }, [])?.text).toContain("en annan bot");
  expect(activityFor({ ...run, status: "queued", startedAt: null }, [])?.text).toBe("Väntar på att starta");
});

test("progress counts observed steps and calls out blocked or uncertain writes without inventing success", () => {
  const active = { ...run, trigger: "message" as const, steps: 27 };
  const finished = tool({ outcome: "ok", finishedAt: ago(5) });
  const refused = tool({ outcome: "refused", finishedAt: ago(4), error: "privat", toolClass: "write" });
  const timeout = tool({ outcome: "error", finishedAt: ago(3), toolClass: "write", errorCode: "connector_timeout" });
  const items = [finished, refused, tool({ tool: "web_search" }), tool({ outcome: "ok", finishedAt: ago(1), runId: "other" })];
  expect(activityFor(active, items)).toEqual({
    text: "Söker på webben", latest: Date.parse(ago(4)), steps: 2, warning: "1 spärrat steg",
  });
  expect(activityFor(active, [...items, timeout])).toMatchObject({ warning: "Obekräftad ändring", steps: 3 });
  expect(activityFor(active, [tool({ outcome: "pending_approval" })])).toBeNull();
  const approval = { kind: "approval", approval: { runId: run.id, status: "pending" } } as TimelineItem;
  expect(activityFor(active, [...items, approval])).toBeNull();
});

test("current run only, safe activity descriptions and no invented inactivity during streaming", () => {
  const active = activityFor(run, [tool({ tool: "arkiv__get", toolClass: "read",
    connectorId: "archive", connectorName: "Mitt arkiv" }), tool({ runId: "old" })]);
  expect(active).toEqual({ text: "Hämtar från Mitt arkiv", latest: Date.parse(ago(10)) });
  expect(activityFor(run, [tool({ tool: "arkiv__add", connectorId: "archive", toolClass: "write",
    connectorName: "Bildarkivet" })])?.text).toBe("Väntar på Bildarkivet");
  expect(activityFor(run, [tool({ tool: "arkiv__add", connectorId: "archive", toolClass: "write",
    connectorName: "https://example.test/?token=privat" })])?.text).toBe("Väntar på en koppling");
  expect(activityFor(run, [tool({ outcome: "ok", finishedAt: ago(1) })])).toEqual({
    text: "Väntar på modellen", latest: Date.parse(ago(1)), steps: 1,
  });
  const safe = activityFor({ ...run, statusLine: "privat text" }, [tool({ tool: "privat__sök", connectorName: "privat" })]);
  expect(safe?.text).toBe("Väntar på ett verktyg");
  const stream: TimelineItem = { kind: "message", id: "reply", at: ago(24), steered: false, important: false,
    message: { runId: run.id, senderType: "bot", kind: "chat", status: "streaming", text: "privat" } as Message };
  expect(activityFor(run, [stream])).toEqual({ text: "Skriver svaret", latest: null });
  expect(activityFor({ ...run, statusLine: "Granskar svaret …" }, [stream])?.text).toBe("Granskar svaret");
});

test("queue reflects the owner's actual count immediately, independently of read state and quiet runs", () => {
  const qc = new QueryClient();
  const bot = { id: "bot", unreadCount: 1, updatedAt: ago(20) } as Bot;
  qc.setQueryData(qk.bots, { bots: [bot] });
  const label = () => queueLabel(qc.getQueryData<{ bots: Bot[] }>(qk.bots)!.bots[0]!.queuedMessages ?? 0);
  const update = (queuedMessages: number) => applyRealtimeEvent(qc, { type: "bot.updated", bot: { ...bot, queuedMessages } });
  expect(label()).toBeNull();
  update(1);
  markBotRead(qc, bot.id);
  expect(label()).toBe("1 meddelande i kö");
  update(2);
  expect(label()).toBe("2 meddelanden i kö");
  update(0);
  expect(label()).toBeNull();
  qc.clear();
});

test("queue follows only known messages across tabs and late events cannot undo an edit or cancellation", () => {
  const qc = new QueryClient();
  const botId = "a";
  const key = [...qk.queuedMessages(botId), 2];
  const first = { id: "1", status: "complete", kind: "chat", senderType: "user", text: "First", updatedAt: ago(40) } as Message;
  const second = { ...first, id: "2", text: "Second" };
  const data = { messages: [first, second] };
  let reads = 0;
  qc.setQueryData(key, data);
  qc.setQueryData(qk.messages(botId), { pages: [{ ...data, nextAfter: null }] });
  const observer = new QueryObserver(qc, { queryKey: key, staleTime: Infinity, queryFn: async () => { reads++; return data; } });
  const stop = observer.subscribe(() => {});
  const emit = (message: Message) => applyRealtimeEvent(qc, { type: "message.completed", botId, message });
  const rows = () => qc.getQueryData<typeof data>(key)?.messages;
  const edited = { ...first, text: "Edited", updatedAt: ago(30) };
  const cancelled = { ...edited, status: "stopped" as const, updatedAt: ago(20) };
  try {
    emit({ ...first, id: "not-in-queue" });
    emit(edited);
    emit(first);
    expect(rows()).toEqual([edited, second]);
    emit(cancelled);
    emit(edited);
    expect(rows()).toEqual([second]);
    expect(qc.getQueryData<{ pages: (typeof data)[] }>(qk.messages(botId))?.pages[0]?.messages[0]).toEqual(cancelled);
    emit({ ...second, runId: "started" });
    expect(rows()).toEqual([]);
    expect(reads).toBe(0);
  } finally { stop(); qc.clear(); }
});

test("replacing a queued question with another at the same count reloads the actual queue", async () => {
  const qc = new QueryClient();
  const bot = { id: "q", queuedMessages: 1, updatedAt: ago(5) } as Bot;
  const key = [...qk.queuedMessages(bot.id), 1];
  const first = { id: "a", status: "complete", kind: "chat", senderType: "user", runId: null, updatedAt: ago(20) } as Message;
  const next = { ...first, id: "b", text: "Ny fråga" };
  const data = { messages: [first] };
  qc.setQueryData(qk.bots, { bots: [bot] });
  qc.setQueryData(key, data);
  let reads = 0;
  const observer = new QueryObserver(qc, { queryKey: key, staleTime: Infinity, queryFn: async () => {
    reads++;
    return { messages: [next] };
  } });
  const stop = observer.subscribe(() => {});
  const rows = () => qc.getQueryData<typeof data>(key)?.messages;
  const count = () => applyRealtimeEvent(qc, { type: "bot.updated", bot });
  const emit = (message: Message) => applyRealtimeEvent(qc, { type: "message.created", botId: bot.id, message });
  try {
    applyRealtimeEvent(qc, { type: "message.completed", botId: bot.id,
      message: { ...first, status: "stopped", updatedAt: ago(10) } });
    count();
    expect(rows()).toEqual([]);
    emit({ ...next, id: "started", runId: "run" });
    emit({ ...next, id: "stopped", status: "stopped" });
    emit({ ...next, id: "answer", senderType: "bot" });
    expect(reads).toBe(0);
    emit({ ...next, text: "Endast aviserad" });
    count();
    expect(rows()).toEqual([]); // Only the queue GET can establish membership.
    await expect.poll(rows).toEqual([next]);
    expect(reads).toBe(1);
  } finally { stop(); qc.clear(); }
});
