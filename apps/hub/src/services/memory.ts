import type { MemoryCreatedBy, MemoryNote, MemoryScope } from "@redaktionen/shared";
import { and, asc, desc, eq, ilike, isNull, notInArray, or, sql, type SQL } from "drizzle-orm";
import type { AppContext } from "../context.js";
import type { DbOrTx } from "../db/client.js";
import { memoryNotes, messages } from "../db/schema.js";
import { logActivity } from "./activity.js";
import { dedupeKey, importedNoteText, MAX_IMPORT_ENTRIES, parseMemoryExport } from "./memory-import.js";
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

/** M2: at most this many notes are searched up per turn when the notes do not fit in the profile. */
export const MAX_RECALLED_NOTES = 15;

/** Rough token count of a note's line in the prompt (text plus id, date and markup). */
export function noteTokens(n: Pick<MemoryRow, "text">): number {
  return Math.ceil(n.text.length / 4) + 20;
}

/**
 * M2, the profile that is always in the prompt: when all notes fit in `maxTokens`, all of them (as before M2).
 * Otherwise the notes the owner asked the bot to remember come before the automatic and imported ones, the newest first within
 * each, until the next one does not fit. Returned in saved order, like the full list.
 */
export function pickProfile(notes: MemoryRow[], maxTokens: number): { profile: MemoryRow[]; complete: boolean } {
  if (notes.reduce((sum, n) => sum + noteTokens(n), 0) <= maxTokens) return { profile: notes, complete: true };
  // sort is stable: newest first stays within each group.
  const byImportance = [...notes].reverse().sort((a, b) => Number(a.createdBy !== "request") - Number(b.createdBy !== "request"));
  const chosen = new Set<string>();
  let used = 0;
  for (const n of byImportance) {
    if (used + noteTokens(n) > maxTokens) break;
    used += noteTokens(n);
    chosen.add(n.id);
  }
  return { profile: notes.filter((n) => chosen.has(n.id)), complete: false };
}

/** Common Swedish words of five letters or more, left out of the substring match. */
const LIKE_STOP = new Set(
  "alltså andra annat bara eller efter under också något någon några sedan skulle kunde detta dessa vilka vilken vilket honom henne deras mellan varför ingen inget mycket samma själv sådan sådana vara blivit hade".split(" "),
);

/**
 * M2: the active notes (beside `exclude`) that match `query`, best first, at most `limit`. Swedish full text on
 * any of the query's words (so "flyttade" finds "flyttat"), or a word of five letters or more inside the note
 * (compounds: "tennis" finds "tennisklubben"). Full-text matches come first, by ts_rank with a mild boost for new
 * notes; substring-only matches after them, newest first. The same permission as activeNotesForBot, in SQL.
 */
export async function recallNotes(
  db: DbOrTx,
  ownerId: string,
  botId: string,
  query: string,
  opts: { exclude: string[]; botOnly: boolean; limit?: number },
): Promise<MemoryRow[]> {
  const words = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])].slice(0, 30);
  if (!words.length) return [];
  const vector = sql`to_tsvector('swedish', ${memoryNotes.text})`;
  // Words only (letters and digits), so the query has no operators of its own; "or" joins them.
  const tsquery = sql`websearch_to_tsquery('swedish', ${words.join(" or ")})`;
  const likes = words.filter((w) => w.length >= 5 && !LIKE_STOP.has(w)).map((w) => ilike(memoryNotes.text, `%${w}%`));
  const ageDays = sql`extract(epoch from (now() - ${memoryNotes.createdAt})) / 86400`;
  return db
    .select()
    .from(memoryNotes)
    .where(
      and(
        eq(memoryNotes.ownerId, ownerId),
        isNull(memoryNotes.replacedById),
        opts.botOnly
          ? and(eq(memoryNotes.scope, "bot"), eq(memoryNotes.botId, botId))
          : or(eq(memoryNotes.scope, "user"), eq(memoryNotes.botId, botId)),
        opts.exclude.length ? notInArray(memoryNotes.id, opts.exclude) : undefined,
        or(sql`${vector} @@ ${tsquery}`, ...likes),
      ),
    )
    .orderBy(
      desc(sql`ts_rank(${vector}, ${tsquery}) * (1 + 0.3 / (1 + ${ageDays} / 30))`),
      desc(memoryNotes.createdAt),
      desc(memoryNotes.id),
    )
    .limit(opts.limit ?? MAX_RECALLED_NOTES);
}

/**
 * M2: the notes for one turn's prompt. `profile` is always there (all notes while they fit, see pickProfile);
 * `recalled` are the other notes that match the task, in saved order (empty when the profile holds them all).
 * `botOnly`: the owner's notes stay out (a colleague's bot asks, a shared Slack thread).
 */
export async function notesForPrompt(
  db: DbOrTx,
  input: { ownerId: string; botId: string; botOnly: boolean; maxTokens: number; query: () => Promise<string> },
): Promise<{ profile: MemoryRow[]; recalled: MemoryRow[] }> {
  let notes = await activeNotesForBot(db, input.ownerId, input.botId);
  if (input.botOnly) notes = notes.filter((n) => n.scope === "bot");
  const { profile, complete } = pickProfile(notes, input.maxTokens);
  if (complete) return { profile, recalled: [] };
  const found = await recallNotes(db, input.ownerId, input.botId, await input.query(), {
    exclude: profile.map((n) => n.id),
    botOnly: input.botOnly,
  });
  const order = new Map(notes.map((n, i) => [n.id, i]));
  return { profile, recalled: found.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)) };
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

/**
 * Imports memory another AI assistant had about the person, pasted by the person (so the person is the source,
 * M-04). Each entry becomes a user-scope note marked createdBy "import", without a source message; entries that
 * match an active user-scope note (or an earlier entry) are skipped. One transaction, one log row, one realtime
 * change. Nothing replaces an existing note here (M-05 stays with remember and the person's own edits).
 */
export async function importNotes(
  app: AppContext,
  ownerId: string,
  pasted: string,
): Promise<{ added: number; duplicates: number; overLimit: number }> {
  const entries = parseMemoryExport(pasted);
  const existing = await app.db
    .select({ text: memoryNotes.text })
    .from(memoryNotes)
    .where(and(eq(memoryNotes.ownerId, ownerId), eq(memoryNotes.scope, "user"), isNull(memoryNotes.replacedById)));
  const seen = new Set(existing.map((n) => dedupeKey(n.text)));
  const texts: string[] = [];
  let duplicates = 0;
  let overLimit = 0;
  for (const e of entries) {
    const text = importedNoteText(e);
    const key = dedupeKey(text);
    if (seen.has(key)) {
      duplicates++;
      continue;
    }
    if (texts.length >= MAX_IMPORT_ENTRIES) {
      overLimit++;
      continue;
    }
    seen.add(key);
    texts.push(text);
  }
  if (!texts.length) return { added: 0, duplicates, overLimit };
  // One millisecond apart, so the notes list in the pasted order (and updatedAt equals createdAt: not "ändrad").
  const base = Date.now();
  const rows = await app.db.transaction(async (tx) => {
    const rows = await tx
      .insert(memoryNotes)
      .values(
        texts.map((text, i) => {
          const at = new Date(base + i);
          return { ownerId, scope: "user" as const, text, createdBy: "import" as const, createdAt: at, updatedAt: at };
        }),
      )
      .returning({ id: memoryNotes.id, botId: memoryNotes.botId });
    await logActivity(tx, {
      actorType: "user",
      actorId: ownerId,
      type: "memory.imported",
      objectType: "memory_note",
      objectId: rows[0]!.id,
      ownerId,
      payload: { scope: "user", added: rows.length, duplicates, overLimit },
    });
    return rows;
  });
  publishMemoryChange(app, ownerId, "created", rows[rows.length - 1]!);
  return { added: rows.length, duplicates, overLimit };
}

export function publishMemoryChange(
  ctx: AppContext,
  ownerId: string,
  change: "created" | "replaced" | "updated" | "deleted",
  note: Pick<MemoryRow, "id" | "botId">,
): void {
  ctx.realtime.toUser(ownerId, { type: "memory.changed", change, noteId: note.id, botId: note.botId });
}
