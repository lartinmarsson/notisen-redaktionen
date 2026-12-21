import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { toJpeg } from "../files/image-convert.js";
import { rootOf } from "../files/workspace.js";
import { ToolError } from "../gateway/types.js";
import { resolveInWorkspace } from "../gateway/tools/workspace.js";
import { attachedImageType } from "../providers/openai-compatible.js";

/**
 * A file from the owner's workspace as an argument to an app's tool.
 *
 * A model cannot type a file's bytes, so a tool that wants a file as base64 (an upload) could never be given one.
 * The model writes a reference as the argument's whole value instead, and the hub puts the file's content there
 * just before the call:
 *
 *   workspace:/workspace/bilder/hus.jpg          → data:image/jpeg;base64,…  (a data URL)
 *   workspace-base64:/workspace/bilder/hus.jpg   → the bare base64
 *
 * The reference, never the content, is what the approval card, the tool-call record and the model's own context
 * hold. Only tools classed as writing take files (connectors/service.ts): sending a file out is something the
 * owner's rule for that tool decides.
 */

const FILE_REF = /^workspace(-base64)?:(.+)$/s;
/** A larger file is not sent. */
export const MAX_SENT_FILE_BYTES = 10 * 1024 * 1024;
/** A picture made into a JPEG for sending keeps more of itself than one shown to a model. */
const SENT_JPEG = { maxSide: 4096, quality: 90 };

const BY_EXTENSION: Record<string, string> = {
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".json": "application/json",
  ".html": "text/html",
  ".svg": "image/svg+xml",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

/** True when some string in the arguments, at any depth, is a file reference. */
export function hasFileRefs(value: unknown): boolean {
  if (typeof value === "string") return FILE_REF.test(value);
  if (Array.isArray(value)) return value.some(hasFileRefs);
  if (value && typeof value === "object") return Object.values(value).some(hasFileRefs);
  return false;
}

async function contentOf(root: string, ref: string, bare: boolean, editorialImage: boolean): Promise<string> {
  const shown = ref.trim();
  let abs: string;
  try {
    abs = await resolveInWorkspace(root, shown);
  } catch {
    throw new ToolError(`Filen ${shown} ligger inte i arbetsytan. Ange en sökväg under /workspace.`);
  }
  const s = await stat(abs).catch(() => null);
  if (!s?.isFile()) throw new ToolError(`Filen ${shown} finns inte i arbetsytan. Kontrollera sökvägen med list_files.`);
  if (s.size > MAX_SENT_FILE_BYTES) {
    throw new ToolError(`Filen ${shown} är för stor att skicka (${Math.round(s.size / 1024 / 1024)} MB, max ${MAX_SENT_FILE_BYTES / 1024 / 1024} MB).`);
  }
  let data: Buffer = await readFile(abs);
  const image = attachedImageType(data);
  let mime: string;
  if (editorialImage && image && "mime" in image && image.mime === "image/png") {
    // Bildnotisen stores article images as JPEG. Avoid sending a multi-MB
    // lossless sketch through MCP. Never replace the owner's workspace file.
    const jpeg = await toJpeg(data, { maxSide: 1600, quality: 91 });
    if (!jpeg) throw new ToolError("Kunde inte skapa en JPEG-kopia för Bildnotisen. Ingen bild skickades.");
    data = jpeg;
    mime = "image/jpeg";
  } else if (image && "mime" in image) {
    mime = image.mime;
  } else if (image) {
    // AVIF (what pictures saved from the web often are, whatever the file is called): few services take it.
    const jpeg = await toJpeg(data, SENT_JPEG);
    if (jpeg) data = jpeg;
    mime = jpeg ? "image/jpeg" : `image/${image.unsupported.toLowerCase()}`;
  } else {
    mime = BY_EXTENSION[path.extname(abs).toLowerCase()] ?? "application/octet-stream";
  }
  const base64 = data.toString("base64");
  return bare && !editorialImage ? base64 : `data:${mime};base64,${base64}`;
}

/** A copy of the arguments with every file reference replaced by the file's content. */
export async function expandFileRefs(
  args: Record<string, unknown>, dataDir: string, ownerId: string, options?: { bildUpload: boolean },
): Promise<Record<string, unknown>> {
  const root = await rootOf(dataDir, ownerId);
  const walk = async (value: unknown, editorialImage = false): Promise<unknown> => {
    if (typeof value === "string") {
      const m = FILE_REF.exec(value);
      return m ? contentOf(root, m[2]!, m[1] !== undefined, editorialImage) : value;
    }
    if (Array.isArray(value)) return Promise.all(value.map(item => walk(item)));
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) {
        out[k] = await walk(v, !!options?.bildUpload && value === args && k === "image_base64");
      }
      return out;
    }
    return value;
  };
  return (await walk(args)) as Record<string, unknown>;
}

/**
 * One line for the model, added to the description of a tool that takes a file as base64: which argument, and
 * how a workspace file is given. Empty for every other tool.
 */
export function fileArgHint(inputSchema: unknown): string {
  const props = (inputSchema as { properties?: Record<string, { type?: unknown; description?: unknown }> } | null)?.properties;
  if (!props || typeof props !== "object") return "";
  const hints: string[] = [];
  for (const [name, p] of Object.entries(props)) {
    if (!p || typeof p !== "object" || (p.type !== undefined && p.type !== "string")) continue;
    const text = `${name} ${typeof p.description === "string" ? p.description : ""}`;
    if (!/base64|data[ _-]?ur[il]/i.test(text)) continue;
    const dataUrl = /data[ _-]?ur[il]|data:/i.test(text);
    hints.push(`${name}: "${dataUrl ? "workspace" : "workspace-base64"}:/workspace/sökväg"`);
  }
  if (hints.length === 0) return "";
  return ` En fil ur arbetsytan skickar du genom att som värde ange ${hints.join(" eller ")} – hubben lägger in filens innehåll (högst ${MAX_SENT_FILE_BYTES / 1024 / 1024} MB). Skriv aldrig base64 själv.`;
}
