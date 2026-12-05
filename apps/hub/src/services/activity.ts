import type { ActivityEventType, ActorType } from "@redaktionen/shared";
import { and, desc, eq, lt, type SQL } from "drizzle-orm";
import type { DbOrTx } from "../db/client.js";
import { events } from "../db/schema.js";
import { redactObject } from "../lib/redact.js";

export interface ActivityEntry {
  actorType: ActorType;
  actorId?: string | null;
  type: ActivityEventType;
  objectType?: string | null;
  objectId?: string | null;
  botId?: string | null;
  ownerId?: string | null;
  /** Ids and metadata only — never message text, memory text or tool arguments. */
  payload?: Record<string, unknown>;
}

export async function logActivity(db: DbOrTx, entry: ActivityEntry): Promise<void> {
  await db.insert(events).values({
    actorType: entry.actorType,
    actorId: entry.actorId ?? null,
    type: entry.type,
    objectType: entry.objectType ?? null,
    objectId: entry.objectId ?? null,
    botId: entry.botId ?? null,
    ownerId: entry.ownerId ?? null,
    payload: redactObject(entry.payload ?? {}),
  });
}

export async function listActivity(
  db: DbOrTx,
  opts: { botId?: string; before?: string; limit: number },
) {
  const conds: SQL[] = [];
  if (opts.botId) conds.push(eq(events.botId, opts.botId));
  if (opts.before) conds.push(lt(events.createdAt, new Date(opts.before)));
  return db
    .select()
    .from(events)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(events.createdAt))
    .limit(opts.limit);
}
