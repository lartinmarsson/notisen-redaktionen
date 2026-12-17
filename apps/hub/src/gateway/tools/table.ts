import type { Dirent } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { checkRoom, workspaceFullMessage } from "../../files/quota.js";
import { STOCKHOLM } from "../../lib/time.js";
import { defineTool, ToolError } from "../types.js";
import { display, ensureRoot, resolveInWorkspace, workspaceRoot } from "./workspace.js";

/**
 * Plan step R4: the work file. A bot that collects many items ("50 local companies") keeps them in a CSV in
 * the owner's workspace instead of only in the context, which is compacted and cut. table_append adds rows
 * (with a source per row, de-duplicated on a key), table_read reads them back, and the next turn's prompt
 * lists the recent CSV files (workFilesLine) so "lägg till fem till" continues the same file.
 */

export const MAX_ROWS_PER_CALL = 200;
/** Larger files are not rewritten by table_append nor counted for the prompt. */
export const MAX_TABLE_BYTES = 5 * 1024 * 1024;
const MAX_CELL_CHARS = 2000;
const MAX_READ_CHARS = 60_000;
export const SOURCE_COLUMN = "källa";
const BOM = "﻿";

// ---------------------------------------------------------------- CSV

/** The delimiter of a CSV text: semicolon when its first line has semicolons and no commas (Excel in Swedish). */
export function detectDelimiter(text: string): "," | ";" {
  const first = text.replace(/^﻿/, "").split(/\r?\n/, 1)[0] ?? "";
  return first.includes(";") && !first.includes(",") ? ";" : ",";
}

/** RFC 4180: quoted fields may hold the delimiter, doubled quotes and line breaks. A leading BOM is skipped. */
export function parseCsv(text: string, delimiter: "," | ";" = detectDelimiter(text)): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === delimiter) {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  // Blank lines are not rows.
  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

function csvField(value: string, delimiter: string): string {
  return value.includes(delimiter) || /["\r\n]/.test(value) || value !== value.trim() ? `"${value.replace(/"/g, '""')}"` : value;
}

/** A BOM (so Excel opens å/ä/ö right) and CRLF line ends, as Excel writes them. */
export function serializeCsv(header: string[], rows: string[][], delimiter: "," | ";" = ","): string {
  const line = (r: string[]) => header.map((_, i) => csvField(r[i] ?? "", delimiter)).join(delimiter);
  return BOM + [header, ...rows].map(line).join("\r\n") + "\r\n";
}

/** Records in a CSV text without building them: line breaks outside quotes, blank lines not counted. */
function countRecords(text: string): number {
  let n = 0;
  let quoted = false;
  let content = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') {
      quoted = !quoted;
      content = true;
    } else if (!quoted && (c === "\n" || c === "\r")) {
      if (c === "\r" && text[i + 1] === "\n") i++;
      if (content) n++;
      content = false;
    } else if (c !== "﻿") content = true;
  }
  return content ? n + 1 : n;
}

// ---------------------------------------------------------------- keys

const COMPANY_SUFFIX =
  /(?:[\s,]+(?:\(publ\)|ab|aktiebolag|hb|handelsbolag|kb|kommanditbolag|ek\.?\s*för\.?|ekonomisk förening|ef|inc\.?|ltd\.?|llc|gmbh|oy|as|a\/s|aps))+\.?$/i;

/**
 * The de-duplication key of a value: lower case, spaces collapsed, a company form at the end left out
 * ("Ängelholms Bygg AB" = "ängelholms bygg"), and an org.nr or phone number compared on its digits only.
 */
export function normalizeKey(value: string): string {
  let v = value.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
  if (/^[\d\s+()-]+$/.test(v) && /\d/.test(v)) return v.replace(/\D/g, "");
  for (let prev = ""; prev !== v; ) {
    prev = v;
    v = v.replace(COMPANY_SUFFIX, "").replace(/[\s,.]+$/, "").trim();
  }
  return v;
}

const colKey = (name: string) => {
  const k = name.normalize("NFC").trim().toLowerCase();
  return k === "kalla" || k === "source" ? SOURCE_COLUMN : k;
};

// ---------------------------------------------------------------- files

/** Serializes table_append per file, so two bots of one owner do not overwrite each other's rows. */
const locks = new Map<string, Promise<unknown>>();
async function withFileLock<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(file) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  locks.set(file, next);
  try {
    return await next;
  } finally {
    if (locks.get(file) === next) locks.delete(file);
  }
}

async function resolveTable(root: string, input: string): Promise<string> {
  if (input.length > 500) throw new ToolError("Sökvägen är för lång.");
  const file = await resolveInWorkspace(root, input);
  if (file === root || path.extname(file).toLowerCase() !== ".csv") throw new ToolError('Ange en .csv-fil, t.ex. "bolag.csv".');
  return file;
}

async function loadTable(root: string, file: string): Promise<{ header: string[]; rows: string[][]; delimiter: "," | ";"; size: number } | null> {
  const s = await stat(file).catch(() => null);
  if (!s) return null;
  if (!s.isFile()) throw new ToolError(`${display(root, file)} är inte en fil.`);
  if (s.size > MAX_TABLE_BYTES) throw new ToolError(`Filen är för stor för tabellverktygen (${s.size} byte, max ${MAX_TABLE_BYTES}).`);
  const text = await readFile(file, "utf8");
  const delimiter = detectDelimiter(text);
  const [header, ...rows] = parseCsv(text, delimiter);
  if (!header) return { header: [], rows: [], delimiter: ",", size: s.size };
  return { header: header.map((h) => h.trim()), rows, delimiter, size: s.size };
}

/** Any JSON value is taken (a model may send a number); kept short in the schema the model sees (prompt size). */
const cellText = (v: unknown) =>
  (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v)).slice(0, MAX_CELL_CHARS);

const FileArg = z.string().min(1).describe('T.ex. "bolag.csv".');

export const tableAppendTool = defineTool({
  name: "table_append",
  description: "Lägg till rader i en CSV-arbetsfil i arbetsytan. Varje rad ska ha källa (adress). Dubbletter hoppas över.",
  schema: z.object({
    fil: FileArg,
    kolumner: z.array(z.string().trim().min(1).max(60)).min(1).max(30).optional().describe("Krävs för ny fil; första = nyckel."),
    rader: z.array(z.record(z.string(), z.unknown())).min(1).max(MAX_ROWS_PER_CALL),
    nyckel: z.string().trim().min(1).optional().describe("Dubblettnyckel (annars första kolumnen)."),
  }),
  toolClass: "write",
  categories: [],
  statusLine: (a) => `Sparar ${a.rader.length} rader i ${a.fil} …`,
  summarize: (a) => `Lägga till ${a.rader.length} rader i arbetsfilen ${a.fil}`,
  async execute(args, ctx) {
    const root = await ensureRoot(ctx);
    const file = await resolveTable(root, args.fil);
    return withFileLock(file, async () => {
      const existing = await loadTable(root, file);
      const isNew = !existing || existing.header.length === 0;
      if (isNew && !args.kolumner) throw new ToolError("Filen är ny: ange kolumner (den första är nyckeln, t.ex. namn).");
      const header = isNew ? [] : [...existing.header];
      const keys = header.map(colKey);
      const added: string[] = [];
      for (const c of args.kolumner ?? []) {
        if (keys.includes(colKey(c))) continue;
        header.push(c.trim());
        keys.push(colKey(c));
        if (!isNew) added.push(c.trim());
      }
      if (!keys.includes(SOURCE_COLUMN)) {
        header.push(SOURCE_COLUMN);
        keys.push(SOURCE_COLUMN);
      }
      const keyIndex = args.nyckel ? keys.indexOf(colKey(args.nyckel)) : 0;
      if (keyIndex < 0) throw new ToolError(`Kolumnen ${args.nyckel} finns inte. Kolumner: ${header.join(", ")}.`);
      const sourceIndex = keys.indexOf(SOURCE_COLUMN);

      const rows = existing && !isNew ? existing.rows : [];
      const seen = new Set(rows.map((r) => normalizeKey(r[keyIndex] ?? "")).filter(Boolean));
      const unknown = new Set<string>();
      let appended = 0;
      let duplicates = 0;
      let noSource = 0;
      for (const input of args.rader) {
        const row: string[] = header.map(() => "");
        for (const [k, v] of Object.entries(input)) {
          const i = keys.indexOf(colKey(k));
          if (i < 0) unknown.add(k);
          else row[i] = cellText(v);
        }
        if (row.every((c) => c.trim() === "")) continue;
        const key = normalizeKey(row[keyIndex] ?? "");
        if (key && seen.has(key)) {
          duplicates++;
          continue;
        }
        if (key) seen.add(key);
        if (!row[sourceIndex]!.trim()) noSource++;
        rows.push(row);
        appended++;
      }

      const delimiter = existing && !isNew ? existing.delimiter : ",";
      const text = serializeCsv(header, rows, delimiter);
      const bytes = Buffer.byteLength(text);
      if (bytes > MAX_TABLE_BYTES) throw new ToolError(`Filen skulle bli för stor (${bytes} byte, max ${MAX_TABLE_BYTES}). Börja en ny fil.`);
      if (appended > 0 || isNew || added.length) {
        const room = await checkRoom(ctx.app.config.dataDir, ctx.ownerId, ctx.app.config.workspace.maxTotalBytes, bytes, existing?.size ?? 0);
        if (!room.ok) throw new ToolError(workspaceFullMessage(room.used, bytes, room.limit), { code: "workspace_full" });
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, text, "utf8");
      }

      const out = [
        ...(isNew ? [`Skapade ${display(root, file)} med kolumnerna ${header.join(", ")}.`] : []),
        ...(added.length ? [`Nya kolumner: ${added.join(", ")}.`] : []),
        `Lade till ${appended} rader (${duplicates} dubbletter hoppades över). Filen har nu ${rows.length} rader.`,
        ...(noSource ? [`${noSource} av raderna saknar källa: fyll i källan (adressen) när du har den.`] : []),
        ...(unknown.size ? [`Okända kolumner hoppades över: ${[...unknown].join(", ")}. Ange dem i kolumner för att lägga till dem.`] : []),
      ];
      return out.join(" ");
    });
  },
});

const mdCell = (v: string) => v.replace(/\r?\n|\r/g, " ").replace(/\|/g, "\\|");

export const tableReadTool = defineTool({
  name: "table_read",
  description: "Läs en CSV-arbetsfil som tabell.",
  schema: z.object({
    fil: FileArg,
    från: z.number().int().min(1).max(100_000).optional().describe("1 = första dataraden."),
    antal: z.number().int().min(1).max(500).optional().describe("Standard 100."),
  }),
  toolClass: "read",
  categories: [],
  ownerPrivate: true,
  returnsExternalContent: true,
  statusLine: (a) => `Läser ${a.fil} …`,
  summarize: (a) => `Läsa arbetsfilen ${a.fil}`,
  async execute(args, ctx) {
    const root = await ensureRoot(ctx);
    const file = await resolveTable(root, args.fil);
    const table = await loadTable(root, file);
    if (!table) throw new ToolError(`Filen ${display(root, file)} finns inte.`);
    const { header, rows } = table;
    if (header.length === 0) return `${display(root, file)} är tom.`;
    const from = args.från ?? 1;
    const count = args.antal ?? 100;
    const lines = [`| # | ${header.map(mdCell).join(" | ")} |`, `|---|${header.map(() => "---").join("|")}|`];
    let chars = lines.join("\n").length;
    let last = from - 1;
    for (let i = from - 1; i < Math.min(rows.length, from - 1 + count); i++) {
      const line = `| ${i + 1} | ${header.map((_, j) => mdCell(rows[i]![j] ?? "")).join(" | ")} |`;
      if (chars + line.length > MAX_READ_CHARS && last >= from) break;
      lines.push(line);
      chars += line.length + 1;
      last = i + 1;
    }
    const head = `${display(root, file)}: ${rows.length} rader, kolumner: ${header.join(", ")}.`;
    if (last < from) return `${head} Det finns inga rader från rad ${from}.`;
    const more = last < rows.length ? ` Läs vidare med från: ${last + 1}.` : "";
    return `${head} Visar rad ${from}–${last}.${more}\n${lines.join("\n")}`;
  },
});

// ---------------------------------------------------------------- the prompt's line

const WORK_FILE_DAYS = 7;
const WORK_FILE_MAX = 5;
const SCAN_MAX_ENTRIES = 500;
const SCAN_MAX_DEPTH = 3;

interface CsvFile {
  rel: string;
  mtime: Date;
  size: number;
}

async function recentCsvFiles(root: string, since: number): Promise<CsvFile[]> {
  const found: CsvFile[] = [];
  let seen = 0;
  const walk = async (dir: string, depth: number) => {
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (++seen > SCAN_MAX_ENTRIES) return;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < SCAN_MAX_DEPTH && !e.name.startsWith(".")) await walk(p, depth + 1);
      } else if (e.isFile() && e.name.toLowerCase().endsWith(".csv")) {
        const s = await stat(p).catch(() => null);
        if (s && s.mtimeMs >= since) found.push({ rel: path.relative(root, p).split(path.sep).join("/"), mtime: s.mtime, size: s.size });
      }
    }
  };
  await walk(root, 0);
  return found.sort((a, b) => b.mtime.getTime() - a.mtime.getTime()).slice(0, WORK_FILE_MAX);
}

/** A name from a file the prompt shows (it may come from outside): one line, no brackets or quotes, short. */
const clip = (s: string, max: number) => {
  const t = s.replace(/[\u0000-\u001f\u007f"'`<>[\]()]/g, " ").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

const dayFmt = new Intl.DateTimeFormat("sv-SE", { timeZone: STOCKHOLM });
const timeFmt = new Intl.DateTimeFormat("sv-SE", { timeZone: STOCKHOLM, hour: "2-digit", minute: "2-digit" });
const dateFmt = new Intl.DateTimeFormat("sv-SE", { timeZone: STOCKHOLM, day: "numeric", month: "short" });

function when(d: Date, now: Date): string {
  const day = dayFmt.format(d);
  const prefix =
    day === dayFmt.format(now) ? "i dag" : day === dayFmt.format(new Date(now.getTime() - 86_400_000)) ? "i går" : dateFmt.format(d).replace(".", "");
  return `${prefix} ${timeFmt.format(d)}`;
}

async function describeFile(root: string, f: CsvFile, now: Date): Promise<string> {
  const name = clip(f.rel, 80);
  if (f.size > MAX_TABLE_BYTES) return `${name} (stor fil), ändrad ${when(f.mtime, now)}`;
  const text = await readFile(path.join(root, f.rel), "utf8").catch(() => "");
  const header = parseCsv(text.slice(0, 4096).split(/\r?\n/, 1)[0] ?? "")[0] ?? [];
  const rows = Math.max(0, countRecords(text) - 1);
  const cols = header.slice(0, 10).map((c) => clip(c, 30)).filter(Boolean);
  const colText = cols.length ? `: ${cols.join(", ")}${header.length > 10 ? " …" : ""}` : "";
  return `${name} (${rows} rader${colText}), ändrad ${when(f.mtime, now)}`;
}

/** Per run: the line is worked out once, so the prompt stays the same through the run (prompt caching). */
const runCache = new Map<string, string | null>();
const RUN_CACHE_MAX = 500;

/** Inventory is a local question. In particular "att kolla från" describes the
 * list, it doesn't instruct us to visit, summarize or hand off anything. */
export function sourceCountQuestion(text: string) {
  const q = text.normalize("NFC").trim().replace(/\s+/gu, " ").replace(/[?!. ]+$/u, "");
  if (q.length > 150) return false;
  const start = /^(?:hur många|(?:(?:du|vi) har (?:väl |ju |väl ändå )?|har (?:du|vi|ni) (?:inte |kvar |fortfarande )?)(?:cirka |ca |runt )?\d{1,5}) /iu.exec(q);
  if (!start) return false;
  const item = /^(?:olika |sparade )?(?:nyhets)?(?:sajter|källor|webbplatser|flöden|adresser)(?: har (?:du|vi|ni)(?: sparat| kvar)?| finns det| finns| är det| ligger)? /iu.exec(q.slice(start[0].length));
  if (!item) return false;
  return /^(?:på|i) (?:(?:din|vår|den|dina|våra) )?(?:sparade )?(?:källistan|källlistan|bevakningslistan|listan|källregistret|registret)(?: att (?:kolla|hämta nyheter) från)?$/iu.test(q.slice(start[0].length + item[0].length));
}

/** Same private workspace and parser as table_read. Return only computed
 * totals. File names, rows and column values cannot supply model instructions. */
export async function sourceCountAnswer(dataDir: string, ownerId: string): Promise<string> {
  const root = workspaceRoot(dataDir, ownerId);
  // The prompt lists only the five newest work files. A permanent register
  // may be much older. Ignore copies in attachments and handover folders.
  const files = (await readdir(root, { withFileTypes: true }).catch(() => []))
    .filter(f => f.isFile() && /\.csv$/iu.test(f.name) &&
      /(?:^|[-_ ])(?:k[äa]ll(?:register|l?ista)|nyhetsk[äa]llor|sources?)(?:[-_ .]|$)/iu.test(f.name));
  const label = (name: string) => /riks[-_]och[-_]internationellt\.csv$/iu.test(name)
    ? "Källregistret för riks- och utrikesnyheter"
    : /[-_]v[äa]rlden\.csv$/iu.test(name) ? "Den separata världslistan" : "Källregistret";
  if (files.length > 2 || (files.length === 2 && (new Set(files.map(f => label(f.name))).size !== 2 ||
    files.some(f => label(f.name) === "Källregistret")))) return "Jag hittar flera källregister. Vilken lista menar du?";
  const answers: string[] = [];
  for (const file of files) {
    const table = await resolveTable(root, file.name).then(p => loadTable(root, p)).catch(() => null);
    if (table) {
      const col = table.header.findIndex(h => /^(?:url|webbadress|länk|adress)$/iu.test(h));
      const links = new Set<string>();
      for (const row of table.rows) {
        const address = row[col]?.trim();
        if (!address || !URL.canParse(address)) continue;
        const url = new URL(address);
        if (/^https?:$/u.test(url.protocol)) links.add(url.href);
      }
      const count = table.rows.length;
      answers.push(label(file.name) + " har " + count + (count === 1 ? " rad" : " rader") +
        (col < 0 ? "" : " med " + links.size + (links.size === 1 ? " unik webbadress" : " unika webbadresser")) + ".");
    }
  }
  if (answers.length) return answers.join(" ") + (files.length === 1 ? " Jag har bara räknat i listan." : "");
  return "Jag hittar inget läsbart källregister i arbetsfilerna. Vad heter filen?";
}

/**
 * The prompt's line about the owner's work files: CSV files in the workspace changed in the last 7 days
 * (at most 5, newest first) with row count and columns. Null when there are none. Cheap: it only lists
 * the workspace and counts the lines of a few files, once per run.
 */
export async function workFilesLine(dataDir: string, ownerId: string, runId?: string, now = new Date()): Promise<string | null> {
  if (runId && runCache.has(runId)) return runCache.get(runId)!;
  const root = workspaceRoot(dataDir, ownerId);
  let line: string | null = null;
  try {
    const files = await recentCsvFiles(root, now.getTime() - WORK_FILE_DAYS * 86_400_000);
    if (files.length) line = `Arbetsfiler: ${(await Promise.all(files.map((f) => describeFile(root, f, now)))).join("; ")}.`;
  } catch {
    line = null;
  }
  if (runId) {
    if (runCache.size >= RUN_CACHE_MAX) runCache.delete(runCache.keys().next().value!);
    runCache.set(runId, line);
  }
  return line;
}
