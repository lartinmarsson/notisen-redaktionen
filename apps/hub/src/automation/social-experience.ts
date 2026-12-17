import { and, desc, eq, gt } from "drizzle-orm";
import type { DbOrTx } from "../db/client.js";
import { bots, reportCases } from "../db/schema.js";

const topics = {
  identity: "roll eller företagsuppgift som kan identifiera någon",
  exclusion: "riktad uppmaning att lämna platsen",
  attack: "möjligt personangrepp",
};
export type SocialPattern = { topic: keyof typeof topics; repeated: boolean; rules: string };

// A decision is not a permanent rule. Only count recent explicit choices with
// a verified outcome under the same instructions. No comment, person's name,
// URL or byline from a previous incident goes into a subsequent model call.
export async function socialExamples(db: DbOrTx, ownerId: string, botId: string, routineId: string,
  patterns: SocialPattern[]): Promise<string[]> {
  if (!patterns.length) return [];
  const previous = await db.select({ payload: reportCases.payload }).from(reportCases)
    .innerJoin(bots, eq(bots.id, reportCases.botId))
    .where(and(eq(bots.ownerId, ownerId), eq(bots.archived, false), eq(bots.autoMemory, true),
      eq(bots.smartMemory, true), eq(reportCases.ownerId, ownerId), eq(reportCases.botId, botId),
      eq(reportCases.routineId, routineId), eq(reportCases.phase, "social_closed"),
      gt(reportCases.updatedAt, new Date(Date.now() - 30 * 86400_000))))
    .orderBy(desc(reportCases.updatedAt)).limit(40);
  const examples = new Map<string, { keep: number; hide: number }>();
  for (const { payload } of previous) {
    const p = payload.social?.pattern;
    if (!p || !payload.social?.confirmed || payload.social.automatic || !Object.hasOwn(topics, p.topic) ||
        !patterns.some(v => v.topic === p.topic && v.rules === p.rules && v.repeated === p.repeated) ||
        (payload.choice !== "keep_comment" && payload.choice !== "hide_comment")) continue;
    const label = topics[p.topic] + (p.repeated ? ", flera svar i tråden" : ", ingen konstaterad upprepning");
    const count = examples.get(label) ?? { keep: 0, hide: 0 };
    if (payload.choice === "keep_comment") count.keep++;
    else count.hide++;
    examples.set(label, count);
  }
  return [...examples].map(([label, count]) => label + ". Ägaren valde att låta stå i " + count.keep +
    " fall och att dölja i " + count.hide + " fall.");
}
