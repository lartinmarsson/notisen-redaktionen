import { mkdir, open, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { DOCX_MAX_BYTES, DocxError, extractDocx, formatDocxRead } from "../../files/docx.js";
import { extractPdf, formatPdfRead, isPdf, parsePages, PDF_MAX_BYTES, PdfError, searchPdf } from "../../files/pdf.js";
import { checkRoom, workspaceFullMessage } from "../../files/quota.js";
import { defineTool, type ToolContext, ToolError, ToolRefusal } from "../types.js";

export const MAX_READ_BYTES = 256 * 1024;
export const MAX_WRITE_CHARS = 1_000_000;

/** One workspace per user, shared by all of that user's bots (like Grok Bot's /workspace). */
export function workspaceRoot(dataDir: string, userId: string): string {
  return path.join(dataDir, "workspaces", userId);
}

export async function ensureRoot(ctx: ToolContext): Promise<string> {
  const root = workspaceRoot(ctx.app.config.dataDir, ctx.ownerId);
  await mkdir(root, { recursive: true });
  return realpath(root);
}

const outside = () => new ToolRefusal("Sökvägen ligger utanför arbetsytan och nekas.");

/**
 * Resolves a path given by the model inside the workspace. Accepts "fil.txt", "mapp/fil.txt"
 * and "/workspace/fil.txt". Anything that would end up outside the workspace — "..",
 * other absolute paths, symlinks pointing out — is refused.
 */
export async function resolveInWorkspace(root: string, input: string): Promise<string> {
  if (input.includes("\0")) throw outside();
  let rel = input.trim().replace(/\\/g, "/");
  if (rel === "/workspace" || rel.startsWith("/workspace/")) rel = rel.slice("/workspace".length);
  else if (path.posix.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) throw outside();
  rel = rel.replace(/^\/+/, "");
  const resolved = path.resolve(root, rel);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) throw outside();

  // Follow symlinks on the deepest existing ancestor and check it is still inside.
  let probe = resolved;
  for (;;) {
    try {
      const real = await realpath(probe);
      if (real !== root && !real.startsWith(root + path.sep)) throw outside();
      break;
    } catch (err) {
      if (err instanceof ToolRefusal) throw err;
      const parent = path.dirname(probe);
      if (parent === probe) throw outside();
      probe = parent;
    }
  }
  return resolved;
}

export const display = (root: string, p: string) => `/workspace/${path.relative(root, p).split(path.sep).join("/")}`;

const PathSchema = z.string().min(1).max(500);

export const listFilesTool = defineTool({
  name: "list_files",
  description: "Lista filer i arbetsytan (delas av ägarens bots).",
  schema: z.object({ path: z.string().max(500).optional() }),
  toolClass: "read",
  categories: [],
  ownerPrivate: true,
  statusLine: () => "Tittar i arbetsytan …",
  summarize: (a) => `Lista filer i ${a.path ?? "/workspace"}`,
  async execute(args, ctx) {
    const root = await ensureRoot(ctx);
    const dir = await resolveInWorkspace(root, args.path ?? "");
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => {
      throw new ToolError(`Mappen ${display(root, dir)} finns inte.`);
    });
    if (entries.length === 0) return `${display(root, dir)} är tom.`;
    const lines = await Promise.all(
      entries
        .sort((a, b) => a.name.localeCompare(b.name, "sv"))
        .map(async (e) => {
          if (e.isDirectory()) return `${e.name}/`;
          const s = await stat(path.join(dir, e.name));
          return `${e.name} (${s.size} byte)`;
        }),
    );
    return `${display(root, dir)}:\n${lines.join("\n")}`;
  },
});

export const readFileTool = defineTool({
  name: "read_file",
  description: "Läs text, Word eller PDF. PDF: pages=5-10, sok ger frasträffar med sidnummer.",
  schema: z.object({
    path: PathSchema,
    pages: z.string().max(20).optional(),
    sok: z.string().trim().min(1).max(120).optional(),
  }),
  toolClass: "read",
  categories: [],
  ownerPrivate: true,
  returnsExternalContent: true,
  statusLine: (a) => `Läser ${a.path} …`,
  summarize: (a) => `Läsa filen ${a.path}`,
  async execute(args, ctx) {
    const root = await ensureRoot(ctx);
    const file = await resolveInWorkspace(root, args.path);
    const s = await stat(file).catch(() => null);
    if (!s || !s.isFile()) throw new ToolError(`Filen ${display(root, file)} finns inte.`);
    if (path.extname(file).toLowerCase() === ".pdf" || (s.size > 4 && isPdf(await readHead(file)))) return readPdf(file, s.size, args.pages, args.sok);
    if (args.sok) throw new ToolError("sok stöds bara för PDF.");
    // A picture read as text is only noise (and many tokens): a person's pictures reach a model that sees images.
    if (/^\.(png|jpe?g|gif|webp|avif|heic|heif)$/i.test(path.extname(file))) {
      throw new ToolError("Filen är en bild och read_file läser bara text, PDF och Word. Bilder som personen bifogar ser du direkt om modellen kan se bilder; annars be personen beskriva bilden.");
    }
    if (/^\.doc[xm]$/i.test(path.extname(file))) return readDocx(file, s.size);
    if (s.size > MAX_READ_BYTES) throw new ToolError(`Filen är för stor att läsa (${s.size} byte, max ${MAX_READ_BYTES}).`);
    const data = await readFile(file);
    // Not text (an old .doc, a spreadsheet, a zip …): its bytes read as text are noise, and a NUL cannot be stored.
    if (data.includes(0)) {
      throw new ToolError(
        `Filen ${display(root, file)} är ingen textfil och går inte att läsa som text. read_file läser text, PDF och Word (.docx); be personen spara filen som .docx, PDF eller text.`,
      );
    }
    return data.toString("utf8");
  },
});

async function readHead(file: string): Promise<Uint8Array> {
  const fh = await open(file, "r");
  try {
    const buf = Buffer.alloc(5);
    await fh.read(buf, 0, 5, 0);
    return buf;
  } finally {
    await fh.close();
  }
}

/** A Word file's text (files/docx.ts): headings, paragraphs and tables as plain text, capped. */
async function readDocx(file: string, size: number): Promise<string> {
  if (size > DOCX_MAX_BYTES) throw new ToolError(`Word-filen är för stor att läsa (${size} byte, max ${DOCX_MAX_BYTES}).`);
  try {
    return formatDocxRead(extractDocx(await readFile(file)));
  } catch (err) {
    if (err instanceof DocxError) throw new ToolError(err.message);
    throw err;
  }
}

/** A PDF's text, page by page (files/pdf.ts): capped, with how to read on. */
async function readPdf(file: string, size: number, pages: string | undefined, query?: string): Promise<string> {
  if (size > PDF_MAX_BYTES) throw new ToolError(`PDF:en är för stor att läsa (${size} byte, max ${PDF_MAX_BYTES}).`);
  try {
    const data = await readFile(file);
    if (!isPdf(data)) throw new PdfError("Filen heter .pdf men är ingen PDF.");
    const pdf = await extractPdf(data, parsePages(pages));
    return query ? searchPdf(pdf, query) : formatPdfRead(pdf);
  } catch (err) {
    if (err instanceof PdfError) throw new ToolError(err.message);
    throw err;
  }
}

export const writeFileTool = defineTool({
  name: "write_file",
  description: "Skriv (skapa eller skriv över) en textfil i arbetsytan.",
  schema: z.object({ path: PathSchema, content: z.string().max(MAX_WRITE_CHARS) }),
  toolClass: "write",
  categories: [],
  statusLine: (a) => `Skriver ${a.path} …`,
  summarize: (a) => `Skriva filen ${a.path} (${a.content.length} tecken)`,
  async execute(args, ctx) {
    const root = await ensureRoot(ctx);
    const file = await resolveInWorkspace(root, args.path);
    if (file === root) throw new ToolError("Ange ett filnamn.");
    const bytes = Buffer.byteLength(args.content);
    const existing = await stat(file).catch(() => null);
    const room = await checkRoom(
      ctx.app.config.dataDir,
      ctx.ownerId,
      ctx.app.config.workspace.maxTotalBytes,
      bytes,
      existing?.isFile() ? existing.size : 0,
    );
    if (!room.ok) throw new ToolError(workspaceFullMessage(room.used, bytes, room.limit), { code: "workspace_full" });
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, args.content, "utf8");
    return `Skrev ${display(root, file)} (${Buffer.byteLength(args.content)} byte).`;
  },
});

export const deleteFileTool = defineTool({
  name: "delete_file",
  description: "Radera en fil i arbetsytan.",
  schema: z.object({ path: PathSchema }),
  toolClass: "write",
  categories: ["delete"],
  statusLine: (a) => `Raderar ${a.path} …`,
  summarize: (a) => `Radera filen ${a.path} i arbetsytan`,
  async execute(args, ctx) {
    const root = await ensureRoot(ctx);
    const file = await resolveInWorkspace(root, args.path);
    const s = await stat(file).catch(() => null);
    if (!s || !s.isFile()) throw new ToolError(`Filen ${display(root, file)} finns inte.`);
    await rm(file);
    return `Raderade ${display(root, file)}.`;
  },
});
