import { and, desc, eq, lt, ne } from "drizzle-orm";
import type { DbOrTx } from "../db/client.js";
import { messages } from "../db/schema.js";
import { type ChatMessage, estimateTokens } from "../providers/types.js";

/** The most recent thread messages before `before`, trimmed to a token budget, oldest first. */
export async function buildHistory(
  db: DbOrTx,
  threadId: string,
  before: Date,
  budgetTokens: number,
): Promise<ChatMessage[]> {
  const rows = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.threadId, threadId),
        lt(messages.createdAt, before),
        ne(messages.senderType, "system"),
        ne(messages.status, "streaming"),
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(300);
  const out: ChatMessage[] = [];
  let used = 0;
  for (const row of rows) {
    if (!row.text.trim()) continue;
    const cost = estimateTokens(row.text) + 4;
    if (used + cost > budgetTokens) break;
    used += cost;
    out.unshift(
      row.senderType === "user" ? { role: "user", content: row.text } : { role: "assistant", content: row.text },
    );
  }
  return out;
}
