import type { MemoryCreatedBy, MemoryNote, MemoryScope } from "@redaktionen/shared";
import { and, asc, eq, isNull, or, type SQL } from "drizzle-orm";
import type { AppContext } from "../context.js";
import type { DbOrTx } from "../db/client.js";
import { memoryNotes, messages } from "../db/schema.js";
import { logActivity } from "./activity.js";
import { type MemoryRow, toMemoryNote } from "./serialize.js";

/** Active notes a bot sees: the owner's user-scope notes plus the bot's own notes. */
export async function activeNotesForBot(db: DbOrTx, ownerId: string, botId: string): Promise<MemoryRow[]> {
  return db
    .select()
    .from(memoryNotes)
    .where(
      and(
        eq(memoryNotes.ownerId, ownerId),
        isNull(memoryNotes.replacedById),
        or(eq(memoryNotes.scope, "user"), eq(memoryNotes.botId, botId)),
      ),
    )
    // The id breaks ties (notes saved in one transaction share createdAt): the prompt stays byte-identical.
    .orderBy(asc(memoryNotes.createdAt), asc(memoryNotes.id));
}

export async function listNotes(
  db: DbOrTx,
  ownerId: string,
  opts: { botId?: string; scope?: MemoryScope },
): Promise<MemoryNote[]> {
  const conds: (SQL | undefined)[] = [eq(memoryNotes.ownerId, ownerId), isNull(memoryNotes.replacedById)];
  if (opts.scope) conds.push(eq(memoryNotes.scope, opts.scope));
  if (opts.botId) conds.push(or(eq(memoryNotes.scope, "user"), eq(memoryNotes.botId, opts.botId)));
  const rows = await db
    .select({ note: memoryNotes, sourceText: messages.text, sourceAt: messages.createdAt })
    .from(memoryNotes)
    .leftJoin(messages, eq(messages.id, memoryNotes.sourceMessageId))
    .where(and(...conds))
    .orderBy(asc(memoryNotes.createdAt));
  return rows.map((r) =>
    toMemoryNote(r.note, r.sourceText !== null && r.sourceAt ? { text: r.sourceText, createdAt: r.sourceAt } : null),
  );
}

export async function loadNoteView(db: DbOrTx, id: string): Promise<MemoryNote | null> {
  const [r] = await db
    .select({ note: memoryNotes, sourceText: messages.text, sourceAt: messages.createdAt })
    .from(memoryNotes)
    .leftJoin(messages, eq(messages.id, memoryNotes.sourceMessageId))
    .where(eq(memoryNotes.id, id));
  if (!r) return null;
  return toMemoryNote(r.note, r.sourceText !== null && r.sourceAt ? { text: r.sourceText, createdAt: r.sourceAt } : null);
}

export async function findActiveNote(db: DbOrTx, id: string): Promise<MemoryRow | undefined> {
  const [row] = await db
    .select()
    .from(memoryNotes)
    .where(and(eq(memoryNotes.id, id), isNull(memoryNotes.replacedById)));
  return row;
}

/** Whether a bot may see (and so replace or forget) a note. */
export function botCanSee(note: MemoryRow, ownerId: string, botId: string): boolean {
  return note.ownerId === ownerId && (note.scope === "user" || note.botId === botId);
}

/**
 * Saves a note from a person's message (M-04), replacing `old` when given (M-05): one transaction with the
 * memory.created / memory.replaced log row, then the realtime change. The remember tool and the background
 * extraction (createdBy "auto") both go through here.
 */
export async function saveNote(
  app: AppContext,
  input: {
    ownerId: string;
    botId: string;
    scope: MemoryScope;
    text: string;
    sourceMessageId: string;
    old?: MemoryRow;
    createdBy: MemoryCreatedBy;
  },
): Promise<MemoryRow> {
  const { old } = input;
  const note = await app.db.transaction(async (tx) => {
    const [note] = await tx
      .insert(memoryNotes)
      .values({
        ownerId: input.ownerId,
        scope: input.scope,
        botId: input.scope === "bot" ? input.botId : null,
        createdByBotId: input.botId,
        text: input.text,
        sourceMessageId: input.sourceMessageId,
        replacesId: old?.id ?? null,
        createdBy: input.createdBy,
      })
      .returning();
    if (old) {
      await tx
        .update(memoryNotes)
        .set({ replacedById: note!.id, updatedAt: new Date() })
        .where(eq(memoryNotes.id, old.id));
    }
    await logActivity(tx, {
      actorType: "bot",
      actorId: input.botId,
      type: old ? "memory.replaced" : "memory.created",
      objectType: "memory_note",
      objectId: note!.id,
      botId: input.botId,
      ownerId: input.ownerId,
      payload: { scope: input.scope, replacesId: old?.id ?? null, sourceMessageId: input.sourceMessageId, createdBy: input.createdBy },
    });
    return note!;
  });
  publishMemoryChange(app, input.ownerId, old ? "replaced" : "created", note);
  return note;
}

export function publishMemoryChange(
  ctx: AppContext,
  ownerId: string,
  change: "created" | "replaced" | "updated" | "deleted",
  note: Pick<MemoryRow, "id" | "botId">,
): void {
  ctx.realtime.toUser(ownerId, { type: "memory.changed", change, noteId: note.id, botId: note.botId });
}
