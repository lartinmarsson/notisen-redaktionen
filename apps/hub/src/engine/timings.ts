import { eq, sql } from "drizzle-orm";
import type { DbOrTx } from "../db/client.js";
import { type RunTiming, runs } from "../db/schema.js";

/**
 * Speed: adds one measured model call to the run (runs.timings). The append happens in the database, so
 * calls measured at the same time (the quick line next to the first model call) never overwrite each other.
 * Measuring must never fail a run: errors are swallowed.
 */
export async function recordTiming(db: DbOrTx, runId: string, timing: RunTiming): Promise<void> {
  try {
    await db
      .update(runs)
      .set({ timings: sql`coalesce(${runs.timings}, '[]'::jsonb) || ${JSON.stringify([timing])}::jsonb` })
      .where(eq(runs.id, runId));
  } catch {
    // measuring only
  }
}
