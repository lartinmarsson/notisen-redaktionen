import { randomBytes } from "node:crypto";
import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { browserScreenshots } from "../../db/schema.js";
import { toJpeg } from "../../files/image-convert.js";
import { editImage, ImageEditError, imageSize } from "../../files/image-edit.js";
import { checkRoom, workspaceFullMessage } from "../../files/quota.js";
import { attachedImageType } from "../../providers/openai-compatible.js";
import { defineTool, type ToolContext, ToolError, type ToolOutput } from "../types.js";
import { imageSlug } from "./create-image.js";
import { fetchBytes } from "./web-fetch.js";
import { ensureRoot, resolveInWorkspace, workspaceRoot } from "./workspace.js";

/**
 * Pictures as files in the owner's workspace: fetch one from an address (fetch_image) and edit one exactly
 * (edit_image). Both save under bilder/ and show the result to the model, so the bot can check it and then hand
 * it over (share_file) or send it to an app (connectors/file-args.ts).
 */

/** A larger picture is neither fetched nor edited. */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 20_000;

const EXTENSION: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", AVIF: "avif", HEIC: "heic" };

const kb = (bytes: number) => (bytes >= 1024 ? `${Math.round(bytes / 1024)} kB` : `${bytes} byte`);

/** Saves a picture as bilder/<name> in the owner's workspace and returns the path as the bot writes it. */
export async function saveToPictures(ctx: ToolContext, name: string, data: Buffer): Promise<string> {
  const { dataDir } = ctx.app.config;
  const room = await checkRoom(dataDir, ctx.ownerId, ctx.app.config.workspace.maxTotalBytes, data.length);
  if (!room.ok) throw new ToolError(workspaceFullMessage(room.used, data.length, room.limit), { code: "workspace_full" });
  const root = workspaceRoot(dataDir, ctx.ownerId);
  await mkdir(root, { recursive: true });
  // "bilder" may be a link someone made in the workspace: the picture must still land inside it.
  const dir = path.join(await realpath(root), "bilder");
  await mkdir(dir, { recursive: true });
  if (!(await realpath(dir)).startsWith((await realpath(root)) + path.sep)) {
    throw new ToolError("Mappen bilder i arbetsytan pekar utanför arbetsytan.");
  }
  await writeFile(path.join(dir, name), data);
  return `/workspace/bilder/${name}`;
}

/** Stores a picture for the model to see with the tool's result (a smaller JPEG of it), or null when it cannot be shown. */
export async function showToModel(ctx: ToolContext, data: Buffer): Promise<string | null> {
  const jpeg = await toJpeg(data);
  if (!jpeg) return null;
  const [row] = await ctx.app.db
    .insert(browserScreenshots)
    .values({ ownerId: ctx.ownerId, botId: ctx.botId, runId: ctx.runId, purpose: "model", mime: "image/jpeg", data: jpeg })
    .returning({ id: browserScreenshots.id });
  return row!.id;
}

const stamp = () => new Date().toISOString().slice(0, 10);
const tail = () => randomBytes(2).toString("hex");

export const fetchImageTool = defineTool({
  name: "fetch_image",
  description: "Spara en bild från bildfilens egen adress i arbetsytan (bilder/). Du ser bilden.",
  schema: z.object({ url: z.string().min(1).max(2000) }),
  toolClass: "read",
  categories: [],
  returnsExternalContent: true,
  addressArg: "url",
  ownerPrivate: true,
  notInScan: true,
  statusLine: (a) => {
    try {
      return `Hämtar en bild från ${new URL(a.url).host} …`;
    } catch {
      return "Hämtar en bild …";
    }
  },
  summarize: (a) => `Hämta bilden ${a.url} och spara den i arbetsytan`,
  async execute(args, ctx): Promise<ToolOutput> {
    const res = await fetchBytes(args.url, { allowLoopback: ctx.app.config.webFetchAllowLoopback }, ctx.signal, {
      maxBytes: MAX_IMAGE_BYTES,
      accept: "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.9,*/*;q=0.5",
      timeoutMs: FETCH_TIMEOUT_MS,
    });
    const type = attachedImageType(res.body);
    if (!type) {
      throw new ToolError(
        `Adressen leder inte till en bild (${res.contentType || "okänd typ"}). Ange bildfilens egen adress; den står ofta i sidans bildlänkar (web_fetch eller browser_read).`,
      );
    }
    const ext = EXTENSION["mime" in type ? type.mime : type.unsupported] ?? "bin";
    const fromUrl = decodeURIComponent(path.posix.basename(new URL(res.url).pathname)).replace(/\.[a-z0-9]{2,5}$/i, "");
    const name = `${stamp()}-${imageSlug(fromUrl)}-${tail()}.${ext}`;
    const shown = await saveToPictures(ctx, name, res.body);
    const size = await imageSize(res.body);
    const id = await showToModel(ctx, res.body);
    return {
      text:
        `Bilden är sparad som ${shown} (${size ? `${size.width}×${size.height} px, ` : ""}${kb(res.body.length)}) från ${res.url}.` +
        `${id ? " Den följer med här så att du ser den om modellen kan se bilder." : " Du kan inte se den själv."}` +
        " Kontrollera att bilden får användas (upphovsrätt, pressbild eller fri licens) och vem som ska anges som fotograf innan den publiceras.",
      imageIds: id ? [id] : [],
    };
  },
});

/** A cut-out as "left,top,width,height" in percent: one short string costs far less prompt than four numbers with limits. */
const CROP = /^(\d{1,3}),(\d{1,3}),(\d{1,3}),(\d{1,3})$/;

export const editImageTool = defineTool({
  name: "edit_image",
  description:
    'Redigera till ny fil i bilder/. Format t.ex. "16:9". crop och redact i procent från vänster,topp,bredd,höjd.',
  schema: z.object({
    path: z.string().min(1).max(500),
    format: z.string().max(5).optional(),
    mode: z.enum(["extend", "crop"]).optional(),
    crop: z.string().max(15).optional(),
    rotate: z.number().int().optional().describe("90/180/270° medurs"),
    width: z.number().int().min(100).max(4096).optional(),
    output: z.enum(["jpg", "webp"]).optional(),
    background: z.enum(["blur", "black", "white"]).optional(),
    focus: z.enum(["auto", "center", "top", "bottom", "left", "right"]).optional(),
    redact: z.array(z.string().max(15)).min(1).max(12).optional().describe("Svarta fält före rotation. Granska resultatet."),
  }),
  toolClass: "write",
  categories: [],
  ownerPrivate: true,
  statusLine: () => "Redigerar bilden …",
  summarize: (a) => `Redigera bilden ${a.path}${a.format ? ` till formatet ${a.format}` : ""}`,
  async execute(args, ctx): Promise<ToolOutput> {
    if (!args.format && !args.crop && !args.rotate && !args.width && !args.output && !args.redact) {
      throw new ToolError("Ange minst en åtgärd: format, crop, rotate, width, output eller redact.");
    }
    if (args.focus && (!args.format || args.mode !== "crop")) throw new ToolError("focus kräver format och mode crop.");
    const redact = args.redact?.map((value) => {
      const m = CROP.exec(value.replace(/\s+/g, ""));
      if (!m) throw new ToolError("Skriv varje maskering som vänster,topp,bredd,höjd i procent.");
      return { left: Number(m[1]), top: Number(m[2]), width: Number(m[3]), height: Number(m[4]) };
    });
    if (args.background && (!args.format || args.mode === "crop")) throw new ToolError("background kräver format och mode extend.");
    let format: { w: number; h: number } | undefined;
    if (args.format) {
      const m = /^(\d{1,2}):(\d{1,2})$/.exec(args.format.trim());
      const [w, h] = [Number(m?.[1]), Number(m?.[2])];
      if (!m || !w || !h || w / h > 4 || h / w > 4) throw new ToolError('Formatet skrivs bredd:höjd och ska ligga mellan 1:4 och 4:1, t.ex. "16:9".');
      format = { w, h };
    }
    let crop: { left: number; top: number; width: number; height: number } | undefined;
    if (args.crop) {
      const m = CROP.exec(args.crop.replace(/\s+/g, ""));
      const [left, top, width, height] = [Number(m?.[1]), Number(m?.[2]), Number(m?.[3]), Number(m?.[4])];
      if (!m || left > 99 || top > 99 || width < 1 || height < 1 || left + width > 100 || top + height > 100) {
        throw new ToolError('Utsnittet skrivs "vänster,topp,bredd,höjd" i procent av bilden, t.ex. "0,0,100,60", och ska rymmas i bilden.');
      }
      crop = { left, top, width, height };
    }
    if (args.rotate !== undefined && args.rotate !== 90 && args.rotate !== 180 && args.rotate !== 270) {
      throw new ToolError("rotate ska vara 90, 180 eller 270.");
    }
    const root = await ensureRoot(ctx);
    const file = await resolveInWorkspace(root, args.path);
    const s = await stat(file).catch(() => null);
    if (!s?.isFile()) throw new ToolError(`Filen ${args.path} finns inte i arbetsytan. Kontrollera sökvägen med list_files.`);
    if (s.size > MAX_IMAGE_BYTES) throw new ToolError(`Bilden är för stor att redigera (${kb(s.size)}, max ${kb(MAX_IMAGE_BYTES)}).`);
    let edited;
    try {
      edited = await editImage(await readFile(file), {
        output: args.output, redact, focus: args.focus, background: args.background,
        ...(args.rotate ? { rotate: args.rotate as 90 | 180 | 270 } : {}),
        ...(crop ? { crop } : {}),
        ...(format ? { format, mode: args.mode ?? "extend" } : {}),
        ...(args.width ? { width: args.width } : {}),
      });
    } catch (err) {
      if (err instanceof ImageEditError) throw new ToolError(err.message);
      throw err;
    }
    const stem = path.basename(file).replace(/\.[a-z0-9]{2,5}$/i, "");
    const name = `${imageSlug(stem).slice(0, 30)}-redigerad-${tail()}.${args.output ?? "jpg"}`;
    const shown = await saveToPictures(ctx, name, edited.data);
    const id = await showToModel(ctx, edited.data);
    return {
      text:
        `Den redigerade bilden är sparad som ${shown} (${edited.width}×${edited.height} px, ${kb(edited.data.length)}). ` +
        `Gjort: ${edited.done.join("; ")}. Originalet ${args.path} är orört.` +
        `${id ? " Bilden följer med här: kontrollera att inget viktigt har hamnat utanför." : ""}`,
      imageIds: id ? [id] : [],
    };
  },
});
