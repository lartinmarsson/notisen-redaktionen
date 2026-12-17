import type { CreateMemoryRequest, MemoryCreatedBy, MemoryNote, MemoryScope, MemoryState, UpdateMemoryRequest } from "@redaktionen/shared";
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, notInArray, or, sql, type SQL } from "drizzle-orm";
import type { AppContext } from "../context.js";
import type { DbOrTx } from "../db/client.js";
import { bots, botSections, memoryNotes, messages } from "../db/schema.js";
import { badRequest, conflict, notFound } from "../lib/errors.js";
import { logActivity } from "./activity.js";
import { CHECKLIST_PREFIX, ownerChecklists } from "./editorial-checklist.js";
import { memoryEvidence } from "./memory-evidence.js";
import { dedupeKey, importedNoteText, MAX_IMPORT_ENTRIES, parseMemoryExport } from "./memory-import.js";
import { type MemoryRow, toMemoryNote } from "./serialize.js";

// The deadline takes effect independently of maintenance, also on prompt and recall paths.
const current = and(isNull(memoryNotes.replacedById), isNull(memoryNotes.trashedAt));
const expired = sql`${memoryNotes.expiresAt} <= now()`;
const active = and(current, isNull(memoryNotes.archivedAt), or(isNull(memoryNotes.expiresAt), sql`${memoryNotes.expiresAt} > now()`));
// The trash and restore window is 30 days. An old trash item is neither
// reclassified as history nor deleted from storage by background maintenance.
const recentTrash = sql`${memoryNotes.trashedAt} > now() - interval '30 days'`;
// Keep a removed audience recoverable in the owner's archive without widening
// visibility or writing over the original section id and provenance.
const orphaned = sql<boolean>`case memory_notes.scope
  when 'bot' then not exists (select 1 from bots b where b.id = memory_notes.bot_id and b.owner_id = memory_notes.owner_id)
  when 'section' then not exists (select 1 from bot_sections s where s.id = memory_notes.section_id and s.owner_id = memory_notes.owner_id)
  else false end`;
const stateFilter = {
  active,
  archived: and(current, or(isNotNull(memoryNotes.archivedAt), expired)),
  trash: and(isNull(memoryNotes.replacedById), recentTrash),
  history: and(isNotNull(memoryNotes.replacedById), isNull(memoryNotes.trashedAt)),
};

// Check the owner and live membership in the same statement. An old bot id after
// a transfer cannot be used to read even the former owner's shared notes.
function audience(ownerId: string, botId: string, botOnly = false) {
  const own = and(eq(memoryNotes.scope, "bot"), eq(memoryNotes.botId, botId));
  return and(sql`exists (select 1 from bots b where b.id = ${botId} and b.owner_id = ${ownerId})`,
    botOnly ? own : or(own, eq(memoryNotes.scope, "user"), eq(memoryNotes.scope, "company"),
      and(eq(memoryNotes.scope, "section"), sql`${memoryNotes.sectionId} = (
        select s.id from bots b join bot_sections s on s.id = b.section_id and s.owner_id = b.owner_id
        where b.id = ${botId} and b.owner_id = ${ownerId}
      )`)));
}

/** Active notes visible to a specific bot. */
export async function activeNotesForBot(db: DbOrTx, ownerId: string, botId: string): Promise<MemoryRow[]> {
  return db
    .select()
    .from(memoryNotes)
    .where(
      and(
        eq(memoryNotes.ownerId, ownerId),
        active,
        audience(ownerId, botId),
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
  const byImportance = [...notes].reverse().sort((a, b) =>
    Number(!!b.protected) - Number(!!a.protected) || Number(a.createdBy !== "request") - Number(b.createdBy !== "request"));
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
  opts: { exclude: string[]; botOnly: boolean; limit?: number; sharedOnly?: boolean },
): Promise<MemoryRow[]> {
  const words = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])].slice(0, 30);
  if (!words.length) return [];
  const vector = sql`to_tsvector('swedish', ${memoryNotes.text})`;
  // Words only (letters and digits), so the query has no operators of its own; "or" joins them.
  const tsquery = sql`websearch_to_tsquery('swedish', ${words.join(" or ")})`;
  const likes = words.filter((w) => w.length >= 5 && !/\d/.test(w) && !LIKE_STOP.has(w)).map((w) => ilike(memoryNotes.text, `%${w}%`));
  const ageDays = sql`extract(epoch from (now() - ${memoryNotes.createdAt})) / 86400`;
  return db
    .select()
    .from(memoryNotes)
    .where(
      and(
        eq(memoryNotes.ownerId, ownerId),
        active,
        audience(ownerId, botId, opts.botOnly),
        opts.sharedOnly ? inArray(memoryNotes.scope, ["section", "company"]) : undefined,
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
  input: { ownerId: string; botId: string; botOnly: boolean; maxTokens: number; query: () => Promise<string>; smart?: boolean },
): Promise<{ profile: MemoryRow[]; recalled: MemoryRow[]; linkedIds?: string[] }> {
  if (input.smart) return smartNotesForPrompt(db, input);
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

// Expand newsroom concepts locally. PostgreSQL handles Swedish inflection, weighting and access.
// Keep the expansion small so task-specific terms still outrank a broad concept.
const related: [RegExp, string][] = [
  [/artikel|publicer|rubrik|nyhet|reportage|utkast|pressmeddelande/i, "byline skribent nofollow källor"],
  [/länk|nofollow|källhänvis/i, "nofollow länkar källor"],
  [/kontakt|leads?|mejl|mail|e-post|crm|inkorg/i, "mejl epost mail kontakt CRM"],
  [/sälj|försälj|annons|kund/i, "leads annonser försäljning CRM"],
  [/ekonomi|faktur|budget|bokför/i, "ekonomi fakturor bokföring"],
];
function taskTerms(query: string) {
  const terms = related.flatMap(([pattern, words]) => pattern.test(query) ? [words] : []);
  return [query.slice(0, 80), ...terms.slice(0, 2), query.slice(-100), query].join(" ");
}

// On a general question about linking, publication is context, not a second
// search for bylines, authors and sources. Keep any other words the owner gave.
const linkRule = /\b(?:länk(?:policy(?:n)?|regler(?:na)?|riktlinjer(?:na)?)|(?:policy(?:n)?|regler(?:na)?|riktlinjer(?:na)?) (?:för|om) (?:(?:externa|interna) )?länkar(?:na)?)\b/iu;
function linkRuleTerms(query: string) {
  const focus = query.replace(/\b(?:inför|vid|före|efter) publicering(?:en)?\b/giu, "");
  return "länkar länkning länka nofollow dofollow " + focus;
}

// Names often come after a long brief. Ordinary task words like "artikel" or
// "kontakt" shouldn't push the actual subject out of the first 15 results.
const general = new Set("skriv använd gäller uppgift kolla projekt rapport granska rapportera behöver hämta hitta skapa sök nyhet artikel redaktion redaktionen rubrik notisen crm mejl mail kontakt faktura vilket vilken vilka nästa fråga vill gärna enligt svenska sverige förslag publicera underlag".split(" "));
export function memorySubjects(query: string): string[] {
  const bounded = query.length > 4096 ? query.slice(0, 1024) + " " + query.slice(-3072) : query;
  const words = bounded.normalize("NFC").match(/[\p{L}\p{N}]+/gu) ?? [];
  const result = new Set<string>();
  for (let i = words.length - 1; i >= 0 && result.size < 6; --i) {
    const word = words[i]!;
    if (word.length < 4 || word.length > 64 || !/\p{L}/u.test(word)) continue;
    const lower = word.toLowerCase();
    if (!/^[\p{L}\p{N}]+$/u.test(lower)) continue;
    if (general.has(lower) || LIKE_STOP.has(lower)) continue;
    const afterTopic = /^(om|för|hos|kring|angående|gällande)$/i.test(words[i - 1] ?? "");
    if (!/^\p{Lu}/u.test(word) && !/\d/.test(word) && !(afterTopic && word.length >= 5)) continue;
    result.add(lower);
  }
  return [...result];
}

// PostgreSQL's C locale treats Å, Ä and Ö as non-letters, even in ~* and
// word boundaries. Spell the pairs out instead of changing the DB locale.
function subjectPattern(terms: string[]) {
  const words = terms.join("|").replace(/[åäö]/g, c => "[" + c + c.toUpperCase() + "]");
  const boundary = "[^[:alnum:]åäöÅÄÖ_]";
  return "(^|" + boundary + ")(" + words + ")s?($|" + boundary + ")";
}

async function smartMatches(db: DbOrTx, ownerId: string, botId: string, query: string,
  opts: { exclude: string[]; botOnly: boolean }) {
  const subjects = memorySubjects(query);
  if (subjects.length) {
    // Every alternative consists only of letters and digits. Match whole words,
    // allowing a Swedish possessive, without treating project 7 as project 71.
    const terms = subjects.flatMap(s => s.length > 5 && s.endsWith("s") ? [s, s.slice(0, -1)] : [s]);
    const pattern = subjectPattern(terms);
    // Narrow the rows before a more expensive word-boundary match. In a C
    // locale ILIKE only folds ASCII, so filter using the longest ASCII part.
    const parts = terms.map(s => s.match(/[a-z0-9]+/g)?.sort((a, b) => b.length - a.length)[0] ?? "");
    const fast = parts.every(s => s.length >= 4) ? or(...[...new Set(parts)].map(s => ilike(memoryNotes.text, "%" + s + "%"))) : undefined;
    const direct = sql<boolean>`${memoryNotes.text} ~* ${pattern}`;
    const policyWords = related.filter(([re]) => re.test(query)).slice(0, 2).flatMap(([, s]) => s.split(" "));
    const policy = policyWords.length ? and(
      or(inArray(memoryNotes.createdBy, ["request", "manual"]), sql`${memoryNotes.text} ~* '\\m(alltid|aldrig)\\M'`),
      sql`${memoryNotes.text} ~* ${subjectPattern(policyWords)}`,
    ) : undefined;
    const candidates = await db.select({ note: memoryNotes, direct }).from(memoryNotes).where(and(
      eq(memoryNotes.ownerId, ownerId), active, audience(ownerId, botId, opts.botOnly),
      opts.exclude.length ? notInArray(memoryNotes.id, opts.exclude) : undefined, or(and(fast, direct), policy),
    )).orderBy(desc(direct), sql`(${memoryNotes.protected} is true) desc`, desc(memoryNotes.createdAt), desc(memoryNotes.id))
      .limit(MAX_RECALLED_NOTES);
    if (candidates.some(c => c.direct)) return candidates.map(c => c.note);
  }
  const search = !subjects.length && linkRule.test(query) ? linkRuleTerms(query) : taskTerms(query);
  return recallNotes(db, ownerId, botId, search, opts);
}

// A single hop through a distinctive name in an already relevant shared note.
// Neither the personal profile nor a private bot note can be a source or a target.
function sharedLinks(notes: MemoryRow[], query: string) {
  const terms = new Set(query.toLowerCase().match(/[\p{L}\p{N}]{5,}/gu)?.filter(w => !LIKE_STOP.has(w)));
  const links = new Map<string, string>();
  for (const n of notes) {
    if (!n.createdByBotId || (n.scope !== "company" && n.scope !== "section")) continue;
    const words = n.text.match(/[\p{L}\p{N}]+/gu) ?? [];
    if (!words.some(w => terms.has(w.toLowerCase()))) continue;
    for (const w of words.slice(1)) {
      if (!/^\p{Lu}[\p{L}\p{N}]{5,}$/u.test(w) || terms.has(w.toLowerCase()) ||
          /^(Sverige|Svenska|Notisen|Stringer|Redaktionen|Använd|Kontrollera|Skriv|Publicera)$/i.test(w)) continue;
      links.set(w, n.createdByBotId);
      if (links.size === 3) return links;
    }
  }
  return links;
}

async function smartNotesForPrompt(db: DbOrTx, input: {
  ownerId: string; botId: string; botOnly: boolean; maxTokens: number; query: () => Promise<string>;
}) {
  const { ownerId, botId, botOnly, maxTokens } = input;
  const profile: MemoryRow[] = [], recalled: MemoryRow[] = [];
  if (maxTokens < 1) return { profile, recalled };
  // Bound DB transfer as well as prompt size. Keep stable instructions in a cacheable prefix.
  const checklistCandidate = and(eq(memoryNotes.scope, "bot"), eq(memoryNotes.createdBy, "request"),
    eq(memoryNotes.createdByBotId, botId), isNotNull(memoryNotes.sourceMessageId), isNull(memoryNotes.expiresAt),
    sql`${memoryNotes.text} like ${CHECKLIST_PREFIX + "%"}`);
  const [core, query] = await Promise.all([
    db.select().from(memoryNotes).where(and(eq(memoryNotes.ownerId, ownerId), active, audience(ownerId, botId, botOnly),
      or(eq(memoryNotes.protected, true), isNotNull(memoryNotes.expiresAt), inArray(memoryNotes.createdBy, ["request", "manual"]))))
      .orderBy(sql`(${memoryNotes.protected} is true) desc`,
        sql`(${memoryNotes.protected} is not true and (${checklistCandidate}) is true) desc`,
        sql`(${memoryNotes.expiresAt} is not null) desc`,
        desc(memoryNotes.createdAt), desc(memoryNotes.id)).limit(40),
    input.query(),
  ]);
  // The receiving editor may see only a name and a link in a handoff. Keep the
  // latest verified local checklist independent of keywords in that brief.
  const candidates = core.filter(n => !n.protected && n.scope === "bot" && n.createdBy === "request" &&
    n.createdByBotId === botId && n.sourceMessageId && !n.expiresAt && n.text.startsWith(CHECKLIST_PREFIX));
  const sources = await ownerChecklists(db, ownerId, botId, candidates.map(n => n.sourceMessageId!));
  const checklist = candidates.find(n => sources.get(n.sourceMessageId!) === n.text);
  let used = 0;
  const seen = new Set<string>();
  const add = (n: MemoryRow, cap: number, out: MemoryRow[]) => {
    // Keep stale or forged copies out of ordinary recall as well. The owner
    // still controls explicitly pinned or manually authored notes.
    if (!n.protected && n.createdBy !== "manual" && n.text.startsWith(CHECKLIST_PREFIX) && n.id !== checklist?.id) return;
    const key = dedupeKey(n.text);
    if (seen.has(key) || used + noteTokens(n) > cap) return;
    seen.add(key);
    used += noteTokens(n);
    out.push(n);
  };
  for (const n of core) if (n.protected) add(n, maxTokens, profile);
  const reserved = used;
  if (checklist) add(checklist, maxTokens, profile);
  const profileCap = Math.min(maxTokens, reserved + Math.ceil(maxTokens * 0.18));
  let background = 0;
  for (const n of core) {
    const generic = !n.expiresAt && n.createdBy === "manual" && !/\b(alltid|aldrig|framöver|always|never)\b/i.test(n.text);
    if (n.protected || (generic && background >= 3)) continue;
    const size = profile.length;
    add(n, profileCap, profile);
    if (generic && profile.length > size) background++;
  }
  const cap = Math.min(maxTokens, reserved + Math.ceil(maxTokens * 0.4));
  const linkedIds: string[] = [];
  if (used < cap && query.trim()) {
    const found = await smartMatches(db, ownerId, botId, query, { botOnly, exclude: profile.map(n => n.id) });
    // At most two positions, only between competing automatic matches. Skip the
    // lookup entirely when all matches fit, or there is nothing to reorder.
    if (!botOnly && found.filter(n => n.createdBy === "auto").length > 1 &&
        found.reduce((sum, n) => sum + noteTokens(n), used) > cap) {
      const evidence = await memoryEvidence(db, ownerId, botId, found);
      for (let i = 1; i < found.length; i++) {
        const n = found[i]!;
        if (n.createdBy !== "auto" || n.protected || !evidence.get(n.id)?.prioritized) continue;
        let j = i;
        while (j > 0 && i - j < 2) {
          const prev = found[j - 1]!;
          if (prev.createdBy !== "auto" || prev.protected || evidence.get(prev.id)?.prioritized) break;
          found[j] = prev;
          found[--j] = n;
        }
      }
    }
    for (const n of found) add(n, cap, recalled);
    if (!botOnly && used + 20 < cap && recalled.length < MAX_RECALLED_NOTES) {
      const selected = [...recalled, ...profile];
      const links = sharedLinks(selected, query);
      if (links.size) {
        const adjacent = await recallNotes(db, ownerId, botId, [...links.keys()].join(" "), {
          botOnly, sharedOnly: true, exclude: selected.map(n => n.id), limit: 6,
        });
        for (const n of adjacent) {
          if (!n.createdByBotId || !n.text.match(/[\p{L}\p{N}]+/gu)?.some(w => links.has(w) && links.get(w) !== n.createdByBotId)) continue;
          const before = recalled.length;
          add(n, cap, recalled);
          if (recalled.length > before) { linkedIds.push(n.id); break; }
        }
      }
    }
  }
  // Earlier instructions come first, preserving precedence of updates.
  return { profile: profile.reverse(), recalled: recalled.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()), linkedIds };
}

export async function listNotes(
  db: DbOrTx,
  ownerId: string,
  opts: { botId?: string; scope?: MemoryScope; state?: MemoryState },
): Promise<MemoryNote[]> {
  const state = opts.state ?? "active";
  const conds: (SQL | undefined)[] = [eq(memoryNotes.ownerId, ownerId)];
  if (!opts.botId && state === "archived") conds.push(and(current, or(isNotNull(memoryNotes.archivedAt), expired, orphaned)));
  else if (!opts.botId && state === "active") conds.push(active, sql`not (${orphaned})`);
  else conds.push(stateFilter[state]);
  if (opts.scope) conds.push(eq(memoryNotes.scope, opts.scope));
  if (opts.botId) conds.push(audience(ownerId, opts.botId));
  const rows = await db
    .select({ note: memoryNotes, sourceText: messages.text, sourceAt: messages.createdAt, orphaned: opts.botId ? sql<boolean>`false` : orphaned })
    .from(memoryNotes)
    .leftJoin(messages, and(eq(messages.id, memoryNotes.sourceMessageId), eq(messages.senderUserId, memoryNotes.ownerId)))
    .where(and(...conds))
    .orderBy(opts.state && opts.state !== "active" ? desc(memoryNotes.updatedAt) : asc(memoryNotes.createdAt), asc(memoryNotes.id));
  const evidence = opts.botId && rows.length ? await memoryEvidence(db, ownerId, opts.botId, rows.map(r => r.note)) : undefined;
  return rows.map(r => {
    const note = toMemoryNote(r.note, r.sourceText !== null && r.sourceAt ? { text: r.sourceText, createdAt: r.sourceAt } : null, r.orphaned);
    const usage = evidence?.get(note.id);
    if (usage) note.evidence = { ...usage, prioritized: usage.prioritized && note.createdBy === "auto" && !note.protected };
    // Expired notes appear immediately, including protected notes that maintenance leaves untouched.
    if (r.orphaned && opts.state === "archived" && !note.archivedAt) {
      note.reason = note.scope === "section" ? "Sektionen har tagits bort" : "Boten har flyttats";
    } else if (opts.state === "archived" && !note.archivedAt) {
      note.archivedAt = note.expiresAt;
      note.reason = "Giltighetstiden har gått ut";
    }
    return note;
  });
}

export async function loadNoteView(db: DbOrTx, id: string): Promise<MemoryNote | null> {
  const [r] = await db
    .select({ note: memoryNotes, sourceText: messages.text, sourceAt: messages.createdAt })
    .from(memoryNotes)
    .leftJoin(messages, and(eq(messages.id, memoryNotes.sourceMessageId), eq(messages.senderUserId, memoryNotes.ownerId)))
    .where(eq(memoryNotes.id, id));
  if (!r) return null;
  return toMemoryNote(r.note, r.sourceText !== null && r.sourceAt ? { text: r.sourceText, createdAt: r.sourceAt } : null);
}

export async function findActiveNote(db: DbOrTx, id: string): Promise<MemoryRow | undefined> {
  const [row] = await db
    .select()
    .from(memoryNotes)
    .where(and(eq(memoryNotes.id, id), active));
  return row;
}

/** Whether a bot may see (and so replace or forget) a note. */
export function botCanSee(note: MemoryRow, ownerId: string, botId: string, sectionId?: string | null): boolean {
  return note.ownerId === ownerId && !note.replacedById && !note.archivedAt && !note.trashedAt &&
    (!note.expiresAt || note.expiresAt.getTime() > Date.now()) &&
    (note.scope === "user" || note.scope === "company" || (note.scope === "bot" && note.botId === botId) ||
      (note.scope === "section" && !!sectionId && note.sectionId === sectionId));
}

// The bot lock orders writes against both transfer and section changes. A transferred
// bot may still have the former owner's section id, which is not an entitlement.
async function lockBot(db: DbOrTx, ownerId: string, botId: string) {
  const [bot] = await db.select({ id: bots.id, sectionId: botSections.id })
    .from(bots).leftJoin(botSections, and(eq(botSections.id, bots.sectionId), eq(botSections.ownerId, ownerId)))
    .where(and(eq(bots.id, botId), eq(bots.ownerId, ownerId))).for("share", { of: bots });
  if (!bot) throw notFound("Boten");
  return bot;
}

function target(scope: MemoryScope, bot: { id: string; sectionId: string | null } | undefined, expectedSectionId?: string | null) {
  if (scope === "bot" && !bot) throw badRequest("Välj en bot för anteckningen.");
  if (scope === "section" && !bot?.sectionId) throw badRequest("Välj en bot som tillhör en sektion.");
  if (scope === "section" && expectedSectionId !== undefined && expectedSectionId !== bot?.sectionId) {
    throw conflict("Botens sektion har ändrats. Kontrollera vilken sektion du vill dela med.");
  }
  return { scope, botId: scope === "bot" ? bot!.id : null, sectionId: scope === "section" ? bot!.sectionId : null };
}

async function unchanged(db: DbOrTx, old: MemoryRow) {
  const [row] = await db.select().from(memoryNotes)
    .where(and(eq(memoryNotes.id, old.id), eq(memoryNotes.ownerId, old.ownerId), active)).for("update");
  return row && !row.protected && !old.protected && row.updatedAt.getTime() === old.updatedAt.getTime() &&
    row.text === old.text && row.botId === old.botId && row.sectionId === old.sectionId && row.scope === old.scope &&
    row.expiresAt?.getTime() === old.expiresAt?.getTime() ? row : undefined;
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
    protected?: boolean;
    sectionId?: string | null;
    expiresAt?: Date | null;
  },
): Promise<MemoryRow> {
  const { old } = input;
  const result = await app.db.transaction(async (tx) => {
    const bot = await lockBot(tx, input.ownerId, input.botId);
    const dest = target(input.scope, bot, input.sectionId);
    // Serialize the tool and background extraction for the same source. Avoid
    // writing a second copy, but never let a duplicate in a different scope win.
    const [source] = await tx.select({ id: messages.id }).from(messages)
      .where(and(eq(messages.id, input.sourceMessageId), eq(messages.senderUserId, input.ownerId)))
      .for("no key update");
    if (!source) throw notFound("Källmeddelandet");
    if (old && (old.ownerId !== input.ownerId || old.scope !== dest.scope || old.botId !== dest.botId ||
      old.sectionId !== dest.sectionId || !(await unchanged(tx, old)))) {
      throw conflict("Anteckningen har ändrats, är skyddad eller tillhör ett annat minne.");
    }
    const [match] = await tx.select().from(memoryNotes).where(and(
      eq(memoryNotes.ownerId, input.ownerId), eq(memoryNotes.scope, dest.scope),
      dest.botId ? eq(memoryNotes.botId, dest.botId) : undefined,
      dest.sectionId ? eq(memoryNotes.sectionId, dest.sectionId) : undefined,
      eq(memoryNotes.sourceMessageId, input.sourceMessageId), eq(memoryNotes.text, input.text),
    )).orderBy(sql`case when ${active} then 0 else 1 end`).limit(1);
    if (match) {
      // A late background task must not recreate a correction or a forgotten fact.
      // A fresh user request has its own source message and can save the fact anew.
      if (!botCanSee(match, input.ownerId, input.botId, bot.sectionId)) {
        throw conflict("Minnet från det här meddelandet har redan ändrats eller tagits bort.");
      }
      if (old && old.id !== match.id) throw conflict("Anteckningen finns redan i minnet.");
      return { note: match, added: false };
    }
    const [note] = await tx
      .insert(memoryNotes)
      .values({
        ownerId: input.ownerId,
        ...dest,
        protected: input.protected ?? false,
        expiresAt: input.expiresAt === undefined ? old?.expiresAt ?? null : input.expiresAt,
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
        .set({ replacedById: note!.id, reason: "Ersatt av en ny anteckning", updatedAt: new Date() })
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
    return { note: note!, added: true };
  });
  if (result.added) publishMemoryChange(app, input.ownerId, old ? "replaced" : "created", result.note);
  return result.note;
}

/** Reversible cleanup only. Never remove a row, source, protected note or historical version.
 * The pilot groups by exact content and audience, locks only potential duplicates, then
 * reranks those still active under the lock. A protected or permanent copy wins. */
export async function runMemoryMaintenance(app: AppContext): Promise<number> {
  const updated = await app.db.transaction(async tx => {
    const deadlines = await tx.update(memoryNotes).set({
      archivedAt: memoryNotes.expiresAt, updatedAt: sql`now()`, reason: "Giltighetstiden har gått ut",
    }).where(and(current, isNull(memoryNotes.archivedAt), expired, sql`${memoryNotes.protected} is not true`))
      .returning({ id: memoryNotes.id, ownerId: memoryNotes.ownerId });
    const duplicates = await tx.execute<{ id: string; ownerId: string }>(sql`
      with candidates as (
        select m.id, m.updated_at,
          count(*) over (partition by m.owner_id, m.scope, m.bot_id, m.section_id, m.text, m.expires_at) as copies
        from memory_notes m
        join bots b on b.id = coalesce(m.bot_id, m.created_by_bot_id) and b.owner_id = m.owner_id
        where b.smart_memory is true and m.replaced_by_id is null and m.archived_at is null
          and m.trashed_at is null and (m.expires_at is null or m.expires_at > now())
      ), locked as (
        select m.* from memory_notes m join candidates c on c.id = m.id and c.updated_at = m.updated_at
        where c.copies > 1 and m.replaced_by_id is null and m.archived_at is null and m.trashed_at is null
        order by m.id for update of m
      ), ranked as (
        select id, row_number() over (
          partition by owner_id, scope, bot_id, section_id, text, expires_at
          order by (protected is true) desc,
            (created_by = 'auto'), created_at desc, id desc
        ) as priority from locked
      )
      update memory_notes m set archived_at = now(), updated_at = now(), reason = 'Exakt dubblett'
      from ranked r where m.id = r.id and r.priority > 1 and m.protected is not true
      returning m.id, m.owner_id as "ownerId"
    `);
    const changed = [...deadlines, ...duplicates.rows];
    const owners = new Map<string, { id: string; count: number }>();
    for (const row of changed) {
      owners.set(row.ownerId, { id: row.id, count: (owners.get(row.ownerId)?.count ?? 0) + 1 });
    }
    for (const [ownerId, { id, count }] of owners) {
      await logActivity(tx, { actorType: "system", type: "memory.updated", ownerId, objectType: "memory_note",
        objectId: id, payload: { action: "auto_archive", count } });
    }
    return { count: changed.length, owners };
  });
  for (const [ownerId, { id }] of updated.owners) publishMemoryChange(app, ownerId, "updated", { id, botId: null });
  return updated.count;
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
    .where(and(eq(memoryNotes.ownerId, ownerId), eq(memoryNotes.scope, "user"), active));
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

/** Recheck access after taking locks. A bot can archive, never erase or unlock. */
export async function archiveNote(app: AppContext, note: MemoryRow, reason: string, botId?: string): Promise<boolean> {
  const archived = await app.db.transaction(async tx => {
    const bot = botId ? await lockBot(tx, note.ownerId, botId) : undefined;
    if (bot && !botCanSee(note, note.ownerId, bot.id, bot.sectionId)) return false;
    if (!(await unchanged(tx, note))) return false;
    const now = new Date();
    await tx.update(memoryNotes).set({ archivedAt: now, updatedAt: now, reason: reason.slice(0, 200) })
      .where(eq(memoryNotes.id, note.id));
    await logActivity(tx, {
      actorType: bot ? "bot" : "system", actorId: bot?.id, type: "memory.updated",
      objectType: "memory_note", objectId: note.id, ownerId: note.ownerId, botId: bot?.id ?? note.botId,
      payload: { scope: note.scope, action: "archive" },
    });
    return true;
  });
  if (archived) publishMemoryChange(app, note.ownerId, "updated", note);
  return archived;
}

function expiry(value: string | null | undefined) {
  if (!value) return null;
  const date = new Date(value);
  if (!(date.getTime() > Date.now())) throw badRequest("Välj ett slutdatum i framtiden.");
  return date;
}

export async function createManualNote(app: AppContext, ownerId: string, input: CreateMemoryRequest) {
  const note = await app.db.transaction(async tx => {
    const bot = await lockBot(tx, ownerId, input.botId);
    const [row] = await tx.insert(memoryNotes).values({
      ownerId, ...target(input.scope, bot, input.expectedSectionId), text: input.text, createdBy: "manual",
      protected: input.protected ?? false, expiresAt: expiry(input.expiresAt),
    }).returning();
    await logActivity(tx, {
      actorType: "user", actorId: ownerId, type: "memory.created", objectType: "memory_note",
      objectId: row!.id, ownerId, botId: row!.botId, payload: { scope: row!.scope, createdBy: "manual" },
    });
    return toMemoryNote(row!, null);
  });
  publishMemoryChange(app, ownerId, "created", note);
  return note;
}

/** Keep the current id stable for older clients that edit then delete or edit again. */
async function snapshot(db: DbOrTx, old: MemoryRow, now: Date) {
  const { id, ...values } = old;
  const [copy] = await db.insert(memoryNotes).values({
    ...values, replacedById: id, reason: "Tidigare version", updatedAt: now,
  }).returning({ id: memoryNotes.id });
  if (old.replacesId) {
    await db.update(memoryNotes).set({ replacedById: copy!.id }).where(and(
      eq(memoryNotes.ownerId, old.ownerId), eq(memoryNotes.id, old.replacesId), eq(memoryNotes.replacedById, id),
    ));
  }
  return copy!.id;
}

export async function editOwnNote(app: AppContext, ownerId: string, id: string, input: UpdateMemoryRequest) {
  const action = input.action;
  const result = await app.db.transaction(async tx => {
    const bot = input.botId ? await lockBot(tx, ownerId, input.botId) : undefined;
    const [found] = await tx.select({ note: memoryNotes, orphaned }).from(memoryNotes).where(and(
      eq(memoryNotes.id, id), eq(memoryNotes.ownerId, ownerId), or(isNull(memoryNotes.trashedAt), recentTrash),
    )).for("update");
    if (!found) throw notFound("Anteckningen");
    const old = found.note;
    if (input.expectedUpdatedAt && Date.parse(input.expectedUpdatedAt) !== old.updatedAt.getTime()) {
      throw conflict("Minnet har ändrats sedan du öppnade det. Läs den senaste versionen och försök igen.");
    }
    const now = new Date();
    const past = !!old.expiresAt && old.expiresAt <= now;
    const inactive = !!(old.archivedAt || old.trashedAt || past || old.replacedById);
    if (action === "restore" && !inactive && !found.orphaned) throw conflict("Anteckningen är redan aktiv.");
    if (action !== "restore" && inactive && !(action === "trash" && !old.replacedById && !old.trashedAt)) {
      throw conflict("Återställ anteckningen först.");
    }
    if (action && action !== "restore" && Object.keys(input).some(k => k !== "action" && k !== "expectedUpdatedAt")) {
      throw badRequest("Spara ändringar separat.");
    }
    const scope = input.scope ?? old.scope;
    if (found.orphaned && action !== "trash" && !input.scope) throw badRequest("Välj vem som ska kunna använda minnet.");
    const dest = (bot || scope !== old.scope || (found.orphaned && action !== "trash")) ? target(scope, bot, input.expectedSectionId) :
      { scope, botId: old.botId, sectionId: old.sectionId };
    const moved = dest.botId !== old.botId || dest.sectionId !== old.sectionId || dest.scope !== old.scope;
    const changes = {
      ...dest, text: input.text ?? old.text, protected: input.protected ?? old.protected,
      expiresAt: input.expiresAt !== undefined ? expiry(input.expiresAt) : action === "restore" && past ? null : old.expiresAt,
      updatedAt: new Date(Math.max(now.getTime(), old.updatedAt.getTime() + 1)),
    };
    let updatedId = id;
    if (old.replacedById) {
      // Restore a historical version as a separate note, never overwrite a later correction.
      const [copy] = await tx.insert(memoryNotes).values({
        ...changes, ownerId, createdBy: old.createdBy, createdByBotId: old.createdByBotId, sourceMessageId: old.sourceMessageId,
      }).returning({ id: memoryNotes.id });
      updatedId = copy!.id;
    } else {
      const replacesId = moved || changes.text !== old.text ? await snapshot(tx, old, now) : old.replacesId;
      await tx.update(memoryNotes).set({
        ...changes, replacesId,
        ...(action === "archive" ? { archivedAt: now, reason: "Arkiverad av dig" } : {}),
        ...(action === "trash" ? { trashedAt: now, reason: "Flyttad till papperskorgen" } : {}),
        ...(action === "restore" ? { archivedAt: null, trashedAt: null, reason: null } : {}),
      }).where(eq(memoryNotes.id, id));
    }
    await logActivity(tx, {
      actorType: "user", actorId: ownerId, type: action === "trash" ? "memory.deleted" : "memory.updated",
      objectType: "memory_note", objectId: updatedId, ownerId, botId: dest.botId,
      payload: { action: action ?? "edit", scope, fields: Object.keys(input) },
    });
    const note = await loadNoteView(tx, updatedId);
    return { note: note!, moved };
  });
  publishMemoryChange(app, ownerId, action === "trash" ? "deleted" : "updated",
    result.moved ? { id, botId: null } : result.note);
  return result.note;
}
