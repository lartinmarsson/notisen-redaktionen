import { parseRelayNotice, RELAY_BURST_MS } from "@redaktionen/shared";
import type { TimelineItem } from "./use-timeline";

export type RelayGroup = { label: string; url: string; count: number; ids: string[] };

/** Older receipts and deliveries after a read marker have separate chat IDs.
 * Preserve each search target. Other activity always breaks a group. */
export function groupRelayNotices(source: TimelineItem[]) {
  const groups = new Map<string, RelayGroup>();
  const anchors = new Map<string, string>();
  const items: TimelineItem[] = [];
  for (const item of source) {
    if (item.kind === "message") {
      const m = item.message;
      const notice = m.webhookId && m.senderType === "bot" && m.kind === "chat" &&
        m.status === "complete" && !m.runId && !m.reportDecision && parseRelayNotice(m.text);
      if (notice) {
        const first = items.at(-1);
        if (first?.kind === "message" && first.message.webhookId === m.webhookId &&
            first.message.senderBotId === m.senderBotId && first.message.threadId === m.threadId) {
          const group = groups.get(first.message.id);
          const elapsed = Date.parse(item.at) - Date.parse(first.at);
          if (group && group.url === notice.url && group.label === notice.label && group.ids.length < 100 &&
              elapsed >= 0 && elapsed < RELAY_BURST_MS && new Date(item.at).toDateString() === new Date(first.at).toDateString()) {
            group.ids.push(m.id);
            group.count += notice.count;
            anchors.set(m.id, first.message.id);
            continue;
          }
        }
        groups.set(m.id, { ...notice, ids: [m.id] });
      }
    }
    items.push(item);
  }
  return { items, groups, anchors };
}
