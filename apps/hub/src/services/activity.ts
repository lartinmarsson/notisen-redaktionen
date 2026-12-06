import { ACCOUNT_EVENT_GROUP, AccountActivityEventTypeSchema, type ActorType, type AnyActivityEventType } from "@redaktionen/shared";
import { and, desc, eq, inArray, lt, notInArray, type SQL, sql } from "drizzle-orm";
import type { DbOrTx } from "../db/client.js";
import { events } from "../db/schema.js";
import { badRequest } from "../lib/errors.js";
import { redactObject } from "../lib/redact.js";
import type { EventRow } from "./serialize.js";

export interface ActivityEntry {
  actorType: ActorType;
  actorId?: string | null;
  type: AnyActivityEventType;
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

const CURSOR_PREFIX = "ev1:";

/** Opaque page cursor: points at the last event of a page. */
export function encodeActivityCursor(eventId: string): string {
  return Buffer.from(CURSOR_PREFIX + eventId, "utf8").toString("base64url");
}

function decodeActivityCursor(cursor: string): string {
  const raw = Buffer.from(cursor, "base64url").toString("utf8");
  const id = raw.startsWith(CURSOR_PREFIX) ? raw.slice(CURSOR_PREFIX.length) : "";
  if (!UUID.test(id)) throw badRequest("Ogiltig sidmarkör.");
  return id;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Newest first, keyset-paged by (created_at, id). The cursor event's timestamp is compared
 * inside SQL (microseconds), never via a JS Date (milliseconds), so no row is skipped.
 */
export async function listActivity(
  db: DbOrTx,
  opts: {
    botId?: string;
    before?: string;
    cursor?: string;
    limit: number;
    adminOnlyTypes?: "exclude";
    /** M7 step B: only these types (and/or a named group; both given: the intersection). */
    types?: readonly string[];
    group?: "account";
  },
): Promise<{ rows: EventRow[]; nextCursor: string | null }> {
  const conds: SQL[] = [];
  if (opts.botId) conds.push(eq(events.botId, opts.botId));
  if (opts.types) conds.push(inArray(events.type, [...opts.types]));
  if (opts.group === "account") conds.push(inArray(events.type, [...ACCOUNT_EVENT_GROUP]));
  // M7: sign-in refusals (with the verified e-mail) and people administration are for admins only (/admin/events).
  if (opts.adminOnlyTypes === "exclude") conds.push(notInArray(events.type, AccountActivityEventTypeSchema.options));
  if (opts.cursor) {
    const id = decodeActivityCursor(opts.cursor);
    const [exists] = await db.select({ id: events.id }).from(events).where(eq(events.id, id));
    if (!exists) throw badRequest("Ogiltig sidmarkör.");
    conds.push(sql`(${events.createdAt}, ${events.id}) < (select e2.created_at, e2.id from events e2 where e2.id = ${id})`);
  } else if (opts.before) {
    conds.push(lt(events.createdAt, new Date(opts.before)));
  }
  const rows = await db
    .select()
    .from(events)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(events.createdAt), desc(events.id))
    .limit(opts.limit + 1);
  const page = rows.slice(0, opts.limit);
  const last = page[page.length - 1];
  return { rows: page, nextCursor: rows.length > opts.limit && last ? encodeActivityCursor(last.id) : null };
}
