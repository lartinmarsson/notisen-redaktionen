import { inflateRawSync } from "node:zlib";

/**
 * Text out of a Word file (read_file on a .docx). A .docx is a zip with the text in word/document.xml: only
 * that part is unpacked (node:zlib, no extra library), and only its text is taken out — no macros, no links
 * followed, nothing rendered. Size caps keep a huge or hostile file from holding the hub.
 */

/** Larger Word files are not read. */
export const DOCX_MAX_BYTES = 30 * 1024 * 1024;
/** The unpacked document.xml may be at most this large (a zip can unpack to far more than its size). */
const DOCX_MAX_XML_BYTES = 40 * 1024 * 1024;
/** read_file gives at most about this much text of a Word file. */
export const DOCX_READ_CHARS = 60_000;

export class DocxError extends Error {
  override name = "DocxError";
}

/** Whether the bytes are a zip (which a .docx is), whatever the file is called. */
export function isZip(data: Uint8Array): boolean {
  return data.length >= 4 && data[0] === 0x50 && data[1] === 0x4b && data[2] === 0x03 && data[3] === 0x04;
}

const NOT_WORD = "Filen heter .docx men går inte att läsa som en Word-fil.";

/** One file out of a zip, by its exact name; null if it is not there. */
function zipEntry(zip: Buffer, name: string): Buffer | null {
  // The end record is last, after at most a 64 kB comment.
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new DocxError(NOT_WORD);
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  for (let n = 0; n < count; n++) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== 0x02014b50) throw new DocxError(NOT_WORD);
    const method = zip.readUInt16LE(at + 10);
    const packed = zip.readUInt32LE(at + 20);
    const nameLen = zip.readUInt16LE(at + 28);
    const extraLen = zip.readUInt16LE(at + 30);
    const commentLen = zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const entry = zip.toString("utf8", at + 46, at + 46 + nameLen);
    at += 46 + nameLen + extraLen + commentLen;
    if (entry !== name) continue;
    if (local + 30 > zip.length || zip.readUInt32LE(local) !== 0x04034b50) throw new DocxError(NOT_WORD);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + packed);
    if (data.length !== packed) throw new DocxError(NOT_WORD);
    if (method === 0) return Buffer.from(data);
    if (method !== 8) throw new DocxError(NOT_WORD);
    try {
      return inflateRawSync(data, { maxOutputLength: DOCX_MAX_XML_BYTES });
    } catch {
      throw new DocxError("Word-filen är för stor eller skadad och går inte att läsa.");
    }
  }
  return null;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/g, (whole, ref: string) => {
    if (ref[0] !== "#") return ENTITIES[ref] ?? whole;
    const code = ref[1] === "x" ? Number.parseInt(ref.slice(2), 16) : Number.parseInt(ref.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

/** The text of one paragraph: its runs in order, with tabs and line breaks; deleted (tracked) text is left out. */
function paragraphText(xml: string): string {
  let out = "";
  const parts = /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\s*\/>|<w:(?:br|cr)(?:\s[^>]*)?\/>/g;
  for (let m = parts.exec(xml); m; m = parts.exec(xml)) {
    if (m[1] !== undefined) out += decodeEntities(m[1]);
    else if (m[0].startsWith("<w:tab")) out += "\t";
    else out += "\n";
  }
  return out;
}

/** "#", "##" …: a heading by its style (Heading 1, Rubrik 2, Title), so the structure survives as text. */
function headingMark(paragraph: string): string {
  const style = paragraph.match(/<w:pStyle\s+w:val="([^"]+)"/)?.[1] ?? "";
  if (/^(title|rubrik)$/i.test(style)) return "# ";
  const level = style.match(/^(?:heading|rubrik)\s*([1-6])$/i)?.[1];
  return level ? `${"#".repeat(Number(level))} ` : "";
}

/** The document's text: one line per paragraph, table cells separated by " | ". */
export function extractDocx(data: Buffer): string {
  if (!isZip(data)) throw new DocxError(NOT_WORD);
  const xml = zipEntry(data, "word/document.xml");
  if (!xml) throw new DocxError(NOT_WORD);
  const body = xml.toString("utf8");
  const lines: string[] = [];
  // Rows of a table are kept on one line each; everything else is a paragraph per line.
  const blocks = /<w:tr[\s>][\s\S]*?<\/w:tr>|<w:p[\s>][\s\S]*?<\/w:p>|<w:p\s*\/>/g;
  for (let m = blocks.exec(body); m; m = blocks.exec(body)) {
    const block = m[0];
    if (block.startsWith("<w:tr")) {
      const cells = block.match(/<w:tc[\s>][\s\S]*?<\/w:tc>/g) ?? [];
      const row = cells.map((cell) =>
        (cell.match(/<w:p[\s>][\s\S]*?<\/w:p>/g) ?? [])
          .map(paragraphText)
          .filter((t) => t.trim())
          .join(" ")
          .trim(),
      );
      if (row.some((c) => c)) lines.push(row.join(" | "));
      continue;
    }
    const text = paragraphText(block);
    lines.push(text.trim() ? headingMark(block) + text : "");
  }
  // At most one empty line in a row, none at the ends; never a NUL (the database cannot store one).
  return lines
    .join("\n")
    .replaceAll("\u0000", "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** What read_file gives back for a Word file: its text, cut at DOCX_READ_CHARS with a note. */
export function formatDocxRead(text: string): string {
  if (!text) return "Word-filen innehåller ingen text (den kan bestå av bara bilder).";
  if (text.length <= DOCX_READ_CHARS) return text;
  return `${text.slice(0, DOCX_READ_CHARS)}\n\n[Texten är avkortad: ${DOCX_READ_CHARS} av ${text.length} tecken visas.]`;
}
