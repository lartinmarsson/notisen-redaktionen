import { expect, test } from "@playwright/test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import type { Message, Run } from "@redaktionen/shared";
import { qk } from "../src/lib/queries";
import { applyRealtimeEvent } from "../src/lib/realtime-cache";

// Real cache and events, with just the thread read replaced. No hub or model needed.
function fixture(group = false, firstRead?: Promise<void>) {
  const qc = new QueryClient();
  const botId = crypto.randomUUID();
  const groupId = group ? crypto.randomUUID() : null;
  const key = groupId ? qk.groupMessages(groupId) : qk.messages(botId);
  const run = { id: crypto.randomUUID(), botId, groupId, trigger: group ? "group_turn" : "message",
    status: "running", updatedAt: new Date().toISOString() } as Run;
  const draft = { id: crypto.randomUUID(), runId: run.id, status: "streaming", text: "Draft" };
  const final = { ...draft, status: "complete", text: "Checked answer" };
  const snapshot = (message: typeof draft) => ({
    pages: [{ messages: [message], runs: [run], toolCalls: [], approvals: [], nextAfter: null }], pageParams: [{}],
  });
  let reads = 0;
  qc.setQueryData(key, snapshot(draft));
  const observer = new QueryObserver(qc, {
    queryKey: key, staleTime: Infinity,
    queryFn: async () => {
      if (++reads === 1 && firstRead) {
        await firstRead;
        return snapshot(draft);
      }
      return snapshot(final);
    },
  });
  const unsubscribe = observer.subscribe(() => {});
  return {
    emit(status: Run["status"], id = run.id) {
      const update = { botId, run: { ...run, status, id } };
      applyRealtimeEvent(qc, groupId ? { type: "group.run.updated", groupId, ...update } : { type: "run.updated", ...update });
    },
    finish() { applyRealtimeEvent(qc, { type: "message.completed", botId, message: final as Message }); },
    reads: () => reads,
    text: () => observer.getCurrentResult().data?.pages[0]?.messages[0]?.text,
    refetch: () => observer.refetch(),
    close() { unsubscribe(); qc.clear(); },
  };
}

for (const group of [false, true]) {
  test(`a terminal ${group ? "group" : "DM"} run recovers a missing completion only for its own draft`, async () => {
    const f = fixture(group);
    try {
      f.emit("running");
      f.emit("waiting_approval");
      f.emit("completed", crypto.randomUUID());
      expect(f.reads()).toBe(0);
      f.emit("completed");
      await expect.poll(f.text).toBe("Checked answer");
      expect(f.reads()).toBe(1);
    } finally { f.close(); }
  });
}

test("a delivered final reply needs no extra thread read", () => {
  const f = fixture();
  try {
    f.finish();
    f.emit("completed");
    expect(f.text()).toBe("Checked answer");
    expect(f.reads()).toBe(0);
  } finally { f.close(); }
});

test("a snapshot already in flight cannot leave a stopped run streaming", async () => {
  let release!: () => void;
  const f = fixture(false, new Promise<void>(resolve => { release = resolve; }));
  try {
    const read = f.refetch();
    f.emit("stopped");
    expect(f.reads()).toBe(1);
    release();
    await read;
    await expect.poll(f.text).toBe("Checked answer");
    expect(f.reads()).toBe(2);
  } finally { f.close(); }
});
