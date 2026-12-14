import { createHash } from "node:crypto";

/**
 * A picture in a format models do not take (AVIF, and HEIC where the image library can read it) made into a
 * JPEG the model can see. Pictures saved from the web are often AVIF whatever the file is called.
 *
 * The image library (sharp) is loaded on first use: if it is missing or cannot read the picture the answer is
 * null and the caller tells the model that it cannot see the picture, as before.
 */

/** The longest side of the JPEG given to the model. */
const MAX_SIDE = 2048;
/** A picture with more pixels than this is not converted (a small file can unpack to a huge picture). */
const MAX_PIXELS = 60_000_000;
/** Converted pictures are remembered by their content: the same picture is sent with every model call of a run. */
const REMEMBERED = 12;

const remembered = new Map<string, Buffer | null>();

type Sharp = typeof import("sharp").default;
let library: Promise<Sharp | null> | null = null;

/** The image library, or null when it is not installed. */
export function loadSharp(): Promise<Sharp | null> {
  library ??= import("sharp").then(
    (m) => m.default,
    () => null,
  );
  return library;
}

/**
 * The picture as a JPEG (at most MAX_SIDE on its longest side unless `maxSide` says otherwise, turned the way
 * it was taken), or null.
 */
export async function toJpeg(data: Buffer, opts: { maxSide?: number; quality?: number } = {}): Promise<Buffer | null> {
  const side = opts.maxSide ?? MAX_SIDE;
  const quality = opts.quality ?? 85;
  const key = `${createHash("sha1").update(data).digest("hex")}:${side}:${quality}`;
  if (remembered.has(key)) return remembered.get(key)!;
  const sharp = await loadSharp();
  let jpeg: Buffer | null = null;
  if (sharp) {
    try {
      jpeg = await sharp(data, { limitInputPixels: MAX_PIXELS, failOn: "error" })
        .rotate()
        .resize({ width: side, height: side, fit: "inside", withoutEnlargement: true })
        .flatten({ background: "#ffffff" })
        .jpeg({ quality })
        .toBuffer();
    } catch {
      jpeg = null;
    }
  }
  remembered.set(key, jpeg);
  if (remembered.size > REMEMBERED) remembered.delete(remembered.keys().next().value!);
  return jpeg;
}
