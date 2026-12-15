import { loadSharp } from "./image-convert.js";

/**
 * Exact picture editing, done by the hub itself (no image model): turn, cut out a part, fit to a format by
 * cropping or by widening with filled sides, and scale down. Nothing in the picture is made up: widening fills
 * the new sides with a blurred copy of the same picture (what news sites do with an upright photo) or a plain
 * colour.
 *
 * The result is a JPEG or WebP, at most MAX_SIDE on its longest side.
 */

/** The longest side of an edited picture. */
export const MAX_SIDE = 4096;
/** A picture with more pixels than this is not opened (a small file can unpack to a huge picture). */
const MAX_PIXELS = 60_000_000;
/** A cut-out or a result smaller than this on a side is refused: it is a mistake, not a picture. */
const MIN_SIDE = 16;

export interface ImageEdit {
  output?: "jpg" | "webp";
  /** Opaque rectangles on the auto-oriented original, before any crop or compositing. */
  redact?: { left: number; top: number; width: number; height: number }[];
  /** Clockwise, after the picture has been turned the way it was taken. */
  rotate?: 90 | 180 | 270;
  /** A part of the picture, in percent of its width and height. */
  crop?: { left: number; top: number; width: number; height: number };
  /** Width : height of the result. */
  format?: { w: number; h: number };
  /** With a format: keep the whole picture and fill the sides ("extend", the default), or cut it to the format. */
  mode?: "extend" | "crop";
  /** What a crop to a format keeps; "auto" looks for the most interesting part. */
  focus?: "auto" | "center" | "top" | "bottom" | "left" | "right";
  /** What an extension fills the new sides with. */
  background?: "blur" | "white" | "black";
  /** The widest the result may be, in pixels (a smaller picture is not enlarged). */
  width?: number;
}

export interface EditedImage {
  data: Buffer;
  width: number;
  height: number;
  /** What was done, in Swedish, in order. */
  done: string[];
}

/** A picture that cannot be edited, with a Swedish reason for the model. */
export class ImageEditError extends Error {}

interface Raw {
  data: Buffer;
  width: number;
  height: number;
  channels: 3;
}

const POSITION = { center: "centre", top: "north", bottom: "south", left: "west", right: "east" } as const;

export async function editImage(input: Buffer, edit: ImageEdit): Promise<EditedImage> {
  const sharp = await loadSharp();
  if (!sharp) throw new ImageEditError("Bildredigeringen är inte installerad på servern.");
  const from = (r: Raw) => sharp(r.data, { raw: { width: r.width, height: r.height, channels: r.channels } });
  const raw = async (s: ReturnType<typeof sharp>): Promise<Raw> => {
    const { data, info } = await s.removeAlpha().raw().toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height, channels: 3 };
  };
  const done: string[] = [];

  let img: Raw;
  try {
    img = await raw(
      sharp(input, { limitInputPixels: MAX_PIXELS, failOn: "error" })
        .rotate()
        .flatten({ background: "#ffffff" })
        .toColourspace("srgb")
        .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: "inside", withoutEnlargement: true }),
    );
  } catch {
    throw new ImageEditError("Filen gick inte att öppna som bild (PNG, JPEG, WebP, GIF och AVIF går att redigera).");
  }

  for (const rect of edit.redact ?? []) {
    const { left, top, width, height } = rect;
    if (![left, top, width, height].every(Number.isFinite) || left < 0 || top < 0 ||
      width <= 0 || height <= 0 || left + width > 100 || top + height > 100) {
      throw new ImageEditError("Maskeringen måste rymmas i bilden.");
    }
    const x0 = Math.floor(left * img.width / 100);
    const x1 = Math.min(img.width, Math.ceil((left + width) * img.width / 100));
    const y1 = Math.min(img.height, Math.ceil((top + height) * img.height / 100));
    for (let y = Math.floor(top * img.height / 100); y < y1; y++) {
      img.data.fill(0, (y * img.width + x0) * 3, (y * img.width + x1) * 3);
    }
  }
  if (edit.redact?.length) done.push(`svart maskering på ${edit.redact.length} ställen, granska täckningen före användning`);

  if (edit.rotate) {
    img = await raw(from(img).rotate(edit.rotate));
    done.push(`roterad ${edit.rotate}° medurs`);
  }

  if (edit.crop) {
    const c = edit.crop;
    const left = Math.min(img.width - 1, Math.round((c.left / 100) * img.width));
    const top = Math.min(img.height - 1, Math.round((c.top / 100) * img.height));
    const width = Math.min(img.width - left, Math.round((c.width / 100) * img.width));
    const height = Math.min(img.height - top, Math.round((c.height / 100) * img.height));
    if (width < MIN_SIDE || height < MIN_SIDE) throw new ImageEditError("Utsnittet blir för litet. Ange crop i procent av bildens bredd och höjd.");
    img = await raw(from(img).extract({ left, top, width, height }));
    done.push(`utsnitt ${width}×${height} px`);
  }

  if (edit.format) {
    const ratio = edit.format.w / edit.format.h;
    const name = `${edit.format.w}:${edit.format.h}`;
    const wide = img.width / img.height > ratio;
    if (Math.abs(img.width / img.height - ratio) < 0.005) {
      done.push(`redan i formatet ${name}`);
    } else if (edit.mode === "crop") {
      // The picture is too wide: keep the height. Too tall: keep the width.
      const width = wide ? Math.round(img.height * ratio) : img.width;
      const height = wide ? img.height : Math.round(img.width / ratio);
      const focus = edit.focus ?? "auto";
      img = await raw(from(img).resize(width, height, { fit: "cover", position: focus === "auto" ? sharp.strategy.attention : POSITION[focus] }));
      done.push(`beskuren till ${name}`);
    } else {
      // The whole picture is kept and the canvas grows: too tall a picture gets new sides, too wide one gets top and bottom.
      // Size the canvas before allocating it. A 4:1 output from a 4096px portrait
      // would otherwise expand to 16384px across before being shrunk to thumbnail size.
      const desiredWidth = wide ? img.width : Math.round(img.height * ratio);
      const width = Math.min(desiredWidth, edit.width ?? MAX_SIDE, MAX_SIDE, Math.floor(MAX_SIDE * ratio));
      const height = Math.min(MAX_SIDE, Math.round(width / ratio));
      if (width < MIN_SIDE || height < MIN_SIDE) throw new ImageEditError("Bilden blir för liten.");
      if (img.width > width || img.height > height) {
        img = await raw(from(img).resize({ width, height, fit: "inside", withoutEnlargement: true }));
      }
      const background = edit.background ?? "blur";
      let canvas: ReturnType<typeof sharp>;
      if (background === "blur") {
        // Blurred small and scaled up: as soft, and far quicker than blurring the full size.
        const small = await from(img)
          .resize(Math.max(8, Math.round(width / 8)), Math.max(8, Math.round(height / 8)), { fit: "cover" })
          .blur(10)
          .modulate({ brightness: 0.8 })
          .raw()
          .toBuffer({ resolveWithObject: true });
        canvas = sharp(small.data, { raw: { width: small.info.width, height: small.info.height, channels: 3 } }).resize(width, height, { fit: "fill" });
      } else {
        canvas = sharp({ create: { width, height, channels: 3, background: background === "white" ? "#ffffff" : "#000000" } });
      }
      img = await raw(
        canvas.composite([
          {
            input: img.data,
            raw: { width: img.width, height: img.height, channels: 3 },
            left: Math.round((width - img.width) / 2),
            top: Math.round((height - img.height) / 2),
          },
        ]),
      );
      const fill = background === "blur" ? "suddig kopia av bilden" : background === "white" ? "vitt" : "svart";
      done.push(`breddad till ${name} (${wide ? "över- och underkant" : "sidorna"} fyllda med ${fill})`);
    }
  }

  const limit = Math.min(edit.width ?? MAX_SIDE, MAX_SIDE);
  if (img.width > limit || img.height > MAX_SIDE) {
    img = await raw(from(img).resize({ width: limit, height: MAX_SIDE, fit: "inside", withoutEnlargement: true }));
    done.push(`förminskad till ${img.width} px bredd`);
  }
  if (img.width < MIN_SIDE || img.height < MIN_SIDE) throw new ImageEditError("Bilden blir för liten.");

  const data = edit.output === "webp" ? await from(img).webp({ quality: 85, effort: 3 }).toBuffer()
    : await from(img).jpeg({ quality: 90 }).toBuffer();
  if (edit.output === "webp") done.push("exporterad som WebP");
  return { data, width: img.width, height: img.height, done };
}

/** A picture's width and height the way it is shown (turned the way it was taken), or null when it cannot be read. */
export async function imageSize(data: Buffer): Promise<{ width: number; height: number } | null> {
  const sharp = await loadSharp();
  if (!sharp) return null;
  try {
    const m = await sharp(data, { limitInputPixels: MAX_PIXELS }).metadata();
    if (!m.width || !m.height) return null;
    return (m.orientation ?? 1) >= 5 ? { width: m.height, height: m.width } : { width: m.width, height: m.height };
  } catch {
    return null;
  }
}
