/**
 * Memory import: the person pastes what another AI assistant has stored about them (the export prompt in the web's
 * import dialog asks for `[YYYY-MM-DD] - text` lines under a header per category, in one code block). The parser
 * is lenient: code fences, markdown headers, bullets, numbered lists, lines with or without a date.
 */

/** At most this many entries per import; the rest are counted as overLimit. */
export const MAX_IMPORT_ENTRIES = 300;
/** Longer entries are cut here. */
export const MAX_IMPORT_ENTRY_CHARS = 1000;

export interface ImportEntry {
  /** YYYY-MM-DD when the assistant gave one, else null. */
  date: string | null;
  text: string;
}

const FENCE = /^\s*(```|~~~)/;
const BULLET = /^(?:[-*•–—+]|\d{1,3}[.)])\s+/;
const BRACKET_DATE = /^\[\s*(\d{4}-\d{2}-\d{2}|unknown[^\]]*|okänt|okänd|n\/a|\?)\s*\]\s*(?:[-–—:]\s*)?/i;
const PLAIN_DATE = /^(\d{4}-\d{2}-\d{2})\s*(?:[-–—:]\s+|\s+)/;
const HEADER = /^(?:#{1,6}\s|={3,}$|-{3,}$|\*{3,}$)/;
const BOLD_ONLY = /^\*\*[^*]+\*\*:?$|^__[^_]+__:?$/;

function validDate(d: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (!m) return null;
  const month = Number(m[2]);
  const day = Number(m[3]);
  return month >= 1 && month <= 12 && day >= 1 && day <= 31 ? d : null;
}

/** Only the text inside code fences when there are any (the assistant's comments around the block stay out). */
function fencedLines(lines: string[]): string[] {
  if (!lines.some((l) => FENCE.test(l))) return lines;
  const inside: string[] = [];
  let open = false;
  for (const l of lines) {
    if (FENCE.test(l)) {
      open = !open;
      continue;
    }
    if (open) inside.push(l);
  }
  return inside;
}

function parseLine(raw: string): ImportEntry | null {
  let line = raw.trim();
  if (!line || HEADER.test(line) || BOLD_ONLY.test(line)) return null;
  line = line.replace(BULLET, "");
  let date: string | null = null;
  const bracket = BRACKET_DATE.exec(line);
  const plain = bracket ? null : PLAIN_DATE.exec(line);
  if (bracket) {
    date = validDate(bracket[1]!);
    line = line.slice(bracket[0].length);
  } else if (plain) {
    date = validDate(plain[1]!);
    line = line.slice(plain[0].length);
  }
  line = line.replace(BULLET, "").trim();
  if (!line) return null;
  // A line that only names a category ("Work:", "**Projects**") is a header, not an entry.
  if (!date && !bracket && /:$/.test(line) && line.length <= 80) return null;
  if (BOLD_ONLY.test(line)) return null;
  if (line.length > MAX_IMPORT_ENTRY_CHARS) line = `${line.slice(0, MAX_IMPORT_ENTRY_CHARS - 1).trimEnd()}…`;
  return { date, text: line };
}

/** Every entry in the pasted text, in order (no cap, no dedupe). */
export function parseMemoryExport(text: string): ImportEntry[] {
  const lines = fencedLines(text.replace(/\r\n?/g, "\n").split("\n"));
  const out: ImportEntry[] = [];
  for (const l of lines) {
    const e = parseLine(l);
    if (e) out.push(e);
  }
  return out;
}

/** The note text an entry becomes: the assistant's date, when given, stays visible in front. */
export function importedNoteText(e: ImportEntry): string {
  return e.date ? `[${e.date}] ${e.text}` : e.text;
}

/** Comparison key for duplicates: no leading date, case, spacing or trailing full stop. */
export function dedupeKey(noteText: string): string {
  return noteText
    .normalize("NFC")
    .replace(/^\[\d{4}-\d{2}-\d{2}\]\s*/, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[.!]+$/, "")
    .trim();
}
