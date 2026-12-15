import { getDocumentProxy } from "unpdf";

/**
 * Text out of a PDF (read_file on a .pdf, web_fetch of a PDF), with pdf.js's serverless build (unpdf): no
 * native parts, and this pdf.js has no eval path; only the text is taken out, nothing is rendered. A page cap and a time limit keep a
 * huge or hostile file from holding the hub.
 */

/** The longest a PDF may take to read. */
export const PDF_TIMEOUT_MS = 20_000;
/** At most this many pages are read per call. */
export const PDF_MAX_PAGES = 300;
/** Larger PDFs are not read. */
export const PDF_MAX_BYTES = 30 * 1024 * 1024;
/** read_file gives at most about this much text of a PDF per call; the rest by page range. */
export const PDF_READ_CHARS = 60_000;

export const NO_TEXT_LAYER = "PDF:en saknar textlager (skannad bild); be personen om text eller en bild av sidan.";

export class PdfError extends Error {
  override name = "PdfError";
}

export interface PdfText {
  totalPages: number;
  /** The pages read, in order (at most PDF_MAX_PAGES). */
  pages: { n: number; text: string }[];
}

/** Whether the bytes are a PDF (its header), whatever the name or content type says. */
export function isPdf(data: Uint8Array): boolean {
  return Buffer.from(data.subarray(0, 5)).toString("latin1") === "%PDF-";
}

/** "5-10" or "7": the pages asked for (1-based, inclusive). */
export function parsePages(spec: string | undefined): { from: number; to: number } | null {
  if (!spec) return null;
  const m = spec.trim().match(/^(\d{1,5})\s*(?:[-–]\s*(\d{1,5}))?$/);
  if (!m) throw new PdfError(`Sidintervallet "${spec}" går inte att läsa. Skriv t.ex. "5-10" eller "7".`);
  const from = Number(m[1]);
  const to = m[2] ? Number(m[2]) : from;
  if (from < 1 || to < from) throw new PdfError(`Sidintervallet "${spec}" går inte att läsa. Skriv t.ex. "5-10" eller "7".`);
  return { from, to };
}

/**
 * The text of pages `from`–`to` (default all, at most PDF_MAX_PAGES), page by page. pdf.js runs in the hub's
 * own thread here and its work does not give way to timers, so the time limit is checked between pages (each
 * page waits for the event loop first: the hub keeps answering meanwhile). One pathological page can still
 * take its own time; the byte and page caps bound that.
 */
export async function extractPdf(data: Uint8Array, range: { from: number; to: number } | null = null, timeoutMs = PDF_TIMEOUT_MS): Promise<PdfText> {
  let timedOut = false;
  const deadline = Date.now() + timeoutMs;
  const tooSlow = () => new PdfError(`PDF:en tog för lång tid att läsa (över ${Math.max(1, Math.round(timeoutMs / 1000))} sekunder).`);
  let doc: Awaited<ReturnType<typeof getDocumentProxy>> | null = null;
  const work = (async (): Promise<PdfText> => {
    try {
      // verbosity 0: only errors in the hub's log, not pdf.js's warnings about each odd file.
      doc = await getDocumentProxy(new Uint8Array(data), { verbosity: 0 });
    } catch (err) {
      throw readError(err);
    }
    const total = doc.numPages;
    const from = range?.from ?? 1;
    if (from > total) throw new PdfError(`PDF:en har bara ${total} ${total === 1 ? "sida" : "sidor"}.`);
    const to = Math.min(total, range?.to ?? total, from + PDF_MAX_PAGES - 1);
    const pages: PdfText["pages"] = [];
    for (let n = from; n <= to && !timedOut; n++) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (Date.now() > deadline) throw tooSlow();
      try {
        const page = await doc.getPage(n);
        const content = await page.getTextContent();
        const text = content.items.map((i) => ("str" in i ? i.str + (i.hasEOL ? "\n" : "") : "")).join("");
        page.cleanup();
        pages.push({ n, text: tidy(text) });
      } catch (err) {
        throw readError(err);
      }
    }
    return { totalPages: total, pages };
  })();
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      reject(tooSlow());
    }, timeoutMs);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
    work.catch(() => undefined);
    const d = doc as Awaited<ReturnType<typeof getDocumentProxy>> | null;
    if (d) void d.loadingTask.destroy().catch(() => undefined);
  }
}

function readError(err: unknown): PdfError {
  if (err instanceof PdfError) return err;
  const name = (err as { name?: string } | null)?.name;
  if (name === "PasswordException") return new PdfError("PDF:en är lösenordsskyddad och kan inte läsas.");
  return new PdfError("PDF:en gick inte att läsa; filen verkar vara trasig eller inte en riktig PDF.");
}

/** Lines without trailing spaces, at most one empty line in a row. */
function tidy(text: string): string {
  return text
    .split("\n")
    .map((l) => l.replace(/\s+$/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The pages with their markers ("--- sida 3 ---"); the no-text-layer note when no page has text. */
export function pagesText(pdf: PdfText): string {
  if (pdf.pages.every((p) => !p.text)) return NO_TEXT_LAYER;
  return pdf.pages.map((p) => `--- sida ${p.n} ---\n${p.text}`).join("\n\n");
}

/**
 * read_file's answer for a PDF: a line about the file, the pages that fit in `maxChars`, and how to read on
 * (pages: "a-b") when it stopped early.
 */
export function formatPdfRead(pdf: PdfText, maxChars = PDF_READ_CHARS): string {
  const total = pdf.totalPages;
  const head = `PDF, ${total} ${total === 1 ? "sida" : "sidor"}.`;
  if (pdf.pages.every((p) => !p.text)) return `${head}\n${NO_TEXT_LAYER}`;
  const parts: string[] = [];
  let used = 0;
  let last = pdf.pages[0]!.n - 1;
  for (const p of pdf.pages) {
    const block = `--- sida ${p.n} ---\n${p.text}`;
    if (used + block.length > maxChars) {
      // The first page alone is too long: its start, so the call never comes back empty.
      if (parts.length === 0) {
        parts.push(`${block.slice(0, maxChars)}\n[… sidan fortsätter]`);
        last = p.n;
      }
      break;
    }
    parts.push(block);
    used += block.length + 2;
    last = p.n;
  }
  const first = pdf.pages[0]!.n;
  const shown = first === last ? `sida ${first}` : `sida ${first}–${last}`;
  const more = last < total ? ` Läs vidare med read_file och pages: "${last + 1}-${Math.min(total, last + 30)}".` : "";
  return [head, ...parts, `[Visade ${shown} av ${total}.${more}]`].join("\n\n");
}

/** Literal, bounded excerpts. Keep the page number and report every gap explicitly. */
export function searchPdf(pdf: PdfText, query: string): string {
  const first = pdf.pages[0]?.n ?? 1;
  const last = pdf.pages.at(-1)?.n ?? 0;
  const phrase = query.normalize("NFC").trim().replace(/\s+/gu, " ");
  if (!phrase || phrase.length > 120) throw new PdfError("Sök efter 1–120 tecken.");
  const term = phrase.toLocaleLowerCase("sv");
  const hits: string[] = [];
  let matches = 0;
  let unreadable = 0;
  for (const page of pdf.pages) {
    const text = page.text.normalize("NFC").replace(/\s+/gu, " ").trim();
    if (!text) { unreadable++; continue; }
    const index = text.toLocaleLowerCase("sv").indexOf(term);
    if (index === -1) continue;
    matches++;
    if (hits.length >= 12) continue;
    const start = Math.max(0, index - 130);
    const stop = index + term.length + 170;
    hits.push(`Sida ${page.n} · ${start ? "…" : ""}${text.slice(start, stop)}${stop < text.length ? "…" : ""}`);
  }
  return [
    `PDF · genomsökt sida ${first}–${last} av ${pdf.totalPages} · träff på ${matches} ${matches === 1 ? "sida" : "sidor"}. Första träffen per sida visas.`,
    unreadable ? `${unreadable} ${unreadable === 1 ? "sida" : "sidor"} saknar läsbar text och kunde inte kontrolleras.` : "",
    ...hits,
    matches > hits.length ? `Visar ${hits.length} träffsidor. Begränsa med pages för fler.` : "",
    last < pdf.totalPages ? `Fortsätt med pages="${last + 1}-${Math.min(pdf.totalPages, last + PDF_MAX_PAGES)}".` : "",
  ].filter(Boolean).join("\n");
}
