import type { MemoryNote } from "@redaktionen/shared";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "../db/client.js";
import { bots, messageFeedback, messages, runs } from "../db/schema.js";

type Evidence = NonNullable<MemoryNote["evidence"]>;

/** Consider at most 100 recent private answers. A vote can change or disappear, so
 * recompute from the originals and never turn a vote into a permanent instruction. */
export async function memoryEvidence(db: DbOrTx, ownerId: string, botId: string,
  candidates: readonly { id: string; updatedAt: Date }[]): Promise<Map<string, Evidence>> {
  const result = new Map<string, Evidence>();
  const changedAt = new Map(candidates.map(n => [n.id, n.updatedAt]));
  const recent = await db.select({
    id: runs.id, started: runs.createdAt, selection: runs.memorySelection, check: runs.checkStatus, review: runs.reviewStatus, corrected: runs.reviewCorrected,
  }).from(runs).innerJoin(bots, eq(bots.id, runs.botId)).where(and(
    eq(bots.ownerId, ownerId), eq(bots.smartMemory, true), eq(runs.botId, botId),
    eq(runs.trigger, "message"), isNull(runs.groupId), isNull(runs.exchangeId), eq(runs.status, "completed"),
    sql`${runs.createdAt} >= now() - interval '30 days'`,
  )).orderBy(desc(runs.createdAt), desc(runs.id)).limit(100);
  const own = recent.filter(r => r.selection?.ownerId === ownerId);
  if (!own.length) return result;
  // Select the final answer BEFORE joining votes. Progress messages can have
  // feedback too, even when the owner never rated the final answer.
  const answers = db.selectDistinctOn([messages.runId], { id: messages.id, runId: messages.runId }).from(messages)
    .where(and(inArray(messages.runId, own.map(r => r.id)), eq(messages.senderBotId, botId),
      eq(messages.senderType, "bot"), eq(messages.status, "complete"), eq(messages.kind, "chat"), eq(messages.superseded, false)))
    .orderBy(messages.runId, desc(messages.createdAt), desc(messages.id)).as("answers");
  const votes = await db.select({ id: answers.runId, rating: messageFeedback.rating }).from(messageFeedback)
    .innerJoin(answers, eq(answers.id, messageFeedback.messageId)).where(eq(messageFeedback.userId, ownerId));
  const up = new Set(votes.filter(v => v.rating === "up").map(v => v.id));
  const down = new Set(votes.filter(v => v.rating === "down").map(v => v.id));
  const positive = new Map<string, number>();
  for (const run of own) {
    const { profile, recalled, linked } = run.selection!;
    for (const id of new Set([...profile, ...recalled])) {
      // Editing in place keeps the id. Never transfer an earlier version's votes.
      const currentFrom = changedAt.get(id);
      if (!currentFrom || currentFrom > run.started) continue;
      const row = result.get(id) ?? { supplied: 0, up: 0, down: 0, corrected: 0, linked: 0, prioritized: false };
      row.supplied++;
      if (down.has(run.id)) row.down++;
      else if (up.has(run.id)) {
        row.up++;
        if (recalled.length === 1 && recalled[0] === id && !linked.length) positive.set(id, (positive.get(id) ?? 0) + 1);
      }
      if (run.check === "corrected" || run.review === "remarks" || run.corrected) row.corrected++;
      if (linked.includes(id)) row.linked++;
      row.prioritized = (positive.get(id) ?? 0) >= 3 && !row.down && !row.corrected;
      result.set(id, row);
    }
  }
  return result;
}
