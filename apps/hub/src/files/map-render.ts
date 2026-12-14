import { loadSharp } from "./image-convert.js";

/**
 * A map picture from raster tiles (the tool create_map): the slippy-map arithmetic (Web Mercator, 256 px XYZ
 * tiles), which tiles one picture needs, and the picture itself with a pin, an optional label and the credit
 * line. Nothing here touches the network: the tool fetches the tiles and hands them in.
 */

export const TILE_SIZE = 256;
/** Every map is this wide; the format decides the height. */
export const MAP_WIDTH = 1600;
export const MAP_HEIGHTS = { "16:9": 900, "4:3": 1200, "1:1": 1600 } as const;
export type MapFormat = keyof typeof MAP_HEIGHTS;

/** The credit the tile and data licence requires, drawn into every map (bottom right). */
export const MAP_ATTRIBUTION = "© OpenStreetMap";

/** Web Mercator ends here: the world is a square. */
const MAX_LAT = 85.05112878;
/** A point or an address without a zoom of its own. */
export const POINT_ZOOM = 15;
/** An area found by name is shown whole, but never further out or closer in than this. */
const AREA_MIN_ZOOM = 5;
const AREA_MAX_ZOOM = 17;
/** What shows where a picture reaches past the top or bottom of the world. */
const BACKGROUND = 0xdd;

const FONT = "DejaVu Sans, Liberation Sans, Arial, Helvetica, sans-serif";
const ATTRIBUTION_WIDTH = 252;
const ATTRIBUTION_HEIGHT = 40;
const LABEL_FONT_SIZE = 30;
const LABEL_HEIGHT = 52;
const LABEL_PADDING = 18;
/** The label keeps this far from the picture's edges. */
const EDGE = 16;
/** The pin's head: its middle is this far above the point, and this wide to each side. */
const PIN_HEAD_UP = 50;
const PIN_HEAD_RADIUS = 24;

/** A map that cannot be drawn, with a Swedish reason for the model. */
export class MapRenderError extends Error {}

/** A place on the whole world's picture at a zoom, in pixels from its top left corner. */
export function worldPixel(lat: number, lon: number, zoom: number): { x: number; y: number } {
  const size = TILE_SIZE * 2 ** zoom;
  const phi = (Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * Math.PI) / 180;
  return {
    x: ((lon + 180) / 360) * size,
    y: ((1 - Math.log(Math.tan(phi) + 1 / Math.cos(phi)) / Math.PI) / 2) * size,
  };
}

/** The tile a place is on, and the pixel within that tile. */
export function tileAt(lat: number, lon: number, zoom: number): { x: number; y: number; offsetX: number; offsetY: number } {
  const count = 2 ** zoom;
  const p = worldPixel(lat, lon, zoom);
  const px = Math.floor(p.x);
  const py = Math.min(Math.floor(p.y), TILE_SIZE * count - 1);
  return {
    x: (((Math.floor(px / TILE_SIZE) % count) + count) % count),
    y: Math.floor(py / TILE_SIZE),
    offsetX: ((px % TILE_SIZE) + TILE_SIZE) % TILE_SIZE,
    offsetY: py % TILE_SIZE,
  };
}

export interface PlannedTile {
  z: number;
  x: number;
  y: number;
  /** Where the tile's top left corner lands in the picture (negative: it starts outside). */
  left: number;
  top: number;
}

export interface MapPlan {
  zoom: number;
  width: number;
  height: number;
  /** The point in the picture. */
  pin: { x: number; y: number };
  /** The tiles the picture needs, and no others. */
  tiles: PlannedTile[];
}

export const tileKey = (t: { z: number; x: number; y: number }) => `${t.z}/${t.x}/${t.y}`;

/**
 * The picture with the point in its middle. East and west the world goes round (tile columns wrap); north and
 * south it ends, so there the picture stays inside the world and the pin moves off the middle instead.
 */
export function planMap(lat: number, lon: number, zoom: number, width: number, height: number): MapPlan {
  const count = 2 ** zoom;
  const world = TILE_SIZE * count;
  const centre = worldPixel(lat, lon, zoom);
  const left = Math.round(centre.x - width / 2);
  const top = Math.max(0, Math.min(world - height, Math.round(centre.y - height / 2)));
  const tiles: PlannedTile[] = [];
  for (let ty = Math.floor(top / TILE_SIZE); ty * TILE_SIZE < top + height; ty++) {
    if (ty < 0 || ty >= count) continue;
    for (let tx = Math.floor(left / TILE_SIZE); tx * TILE_SIZE < left + width; tx++) {
      tiles.push({ z: zoom, x: ((tx % count) + count) % count, y: ty, left: tx * TILE_SIZE - left, top: ty * TILE_SIZE - top });
    }
  }
  return { zoom, width, height, pin: { x: centre.x - left, y: centre.y - top }, tiles };
}

/** An area as a place search gives it. */
export interface Bounds {
  south: number;
  north: number;
  west: number;
  east: number;
}

/** The closest zoom at which the area takes up at most `share` of the picture's width and height (Infinity for a point). */
export function fitZoom(b: Bounds, width: number, height: number, share = 0.8): number {
  const a = worldPixel(b.north, b.west, 0);
  const c = worldPixel(b.south, b.east, 0);
  const scale = Math.min((width * share) / Math.abs(c.x - a.x), (height * share) / Math.abs(c.y - a.y));
  return Math.floor(Math.log2(scale));
}

/**
 * The zoom when the bot gave none: a point, or something as small as a house (it would not fill the picture
 * even two steps closer than the closest area zoom), gets POINT_ZOOM so that the surroundings show; an area
 * (a park, a town, a county) is shown whole.
 */
export function autoZoom(bounds: Bounds | null, width: number, height: number): number {
  if (!bounds) return POINT_ZOOM;
  const fit = fitZoom(bounds, width, height);
  if (!(fit <= AREA_MAX_ZOOM + 1)) return POINT_ZOOM;
  return Math.max(AREA_MIN_ZOOM, Math.min(AREA_MAX_ZOOM, fit));
}

const escapeXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
const round1 = (n: number) => Math.round(n * 10) / 10;
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

/** A label as it is drawn: one line, no control characters. Empty when there is nothing to draw. */
export function cleanLabel(label: string | undefined): string {
  return (label ?? "").replace(/\p{Cc}+/gu, " ").replace(/\s+/g, " ").trim();
}

/**
 * A text's width in em, estimated generously for the widest of the fonts asked for (DejaVu Sans). The label is
 * centred in its box, so too high an estimate only gives more margin; too low would let the text out of the box.
 */
function textEm(text: string): number {
  let em = 0;
  for (const ch of text) {
    if (/[mwMW@%]/.test(ch)) em += 1;
    else if (/[\s.,:;!'|()\-ijltfrI]/.test(ch)) em += 0.42;
    else if (/[\p{Lu}\d]/u.test(ch)) em += 0.78;
    else em += 0.64;
  }
  return em;
}

/**
 * Where the label's box goes: to the right of the pin's head, or above the pin when it does not fit there.
 * Always inside the picture and clear of the credit line.
 */
export function labelBox(text: string, pin: { x: number; y: number }, width: number, height: number): { left: number; top: number; width: number; height: number } {
  const boxWidth = Math.min(width - 2 * EDGE, Math.ceil(textEm(text) * LABEL_FONT_SIZE) + 2 * LABEL_PADDING);
  let left = pin.x + PIN_HEAD_RADIUS + 14;
  let top = pin.y - PIN_HEAD_UP - LABEL_HEIGHT / 2;
  if (left + boxWidth > width - EDGE) {
    left = pin.x - boxWidth / 2;
    top = pin.y - PIN_HEAD_UP - PIN_HEAD_RADIUS - 14 - LABEL_HEIGHT;
  }
  return {
    left: Math.round(clamp(left, EDGE, width - EDGE - boxWidth)),
    top: Math.round(clamp(top, EDGE, height - ATTRIBUTION_HEIGHT - EDGE - LABEL_HEIGHT)),
    width: boxWidth,
    height: LABEL_HEIGHT,
  };
}

/** What is drawn on top of the tiles, as an SVG the size of the picture: the pin, the label and the credit line. */
export function overlaySvg(plan: MapPlan, label?: string): string {
  const { width, height } = plan;
  const x = round1(plan.pin.x);
  const y = round1(plan.pin.y);
  const r = PIN_HEAD_RADIUS;
  const up = PIN_HEAD_UP;
  // A drop: from the point up along the left side, over the round head, and down the right side.
  const at = (dx: number, dy: number) => `${round1(x + dx)} ${round1(y - dy)}`;
  const drop = `M ${at(0, 0)} C ${at(-8, 20)} ${at(-r, 30)} ${at(-r, up)} A ${r} ${r} 0 0 1 ${at(r, up)} C ${at(r, 30)} ${at(8, 20)} ${at(0, 0)} Z`;
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<ellipse cx="${x}" cy="${y}" rx="11" ry="4" fill="#000000" fill-opacity="0.25"/>`,
    `<path d="${drop}" fill="#d92d20" stroke="#ffffff" stroke-width="4" stroke-linejoin="round"/>`,
    `<circle cx="${x}" cy="${round1(y - up)}" r="9" fill="#ffffff"/>`,
  ];
  const text = cleanLabel(label);
  if (text) {
    const box = labelBox(text, plan.pin, width, height);
    parts.push(
      `<rect x="${box.left}" y="${box.top}" width="${box.width}" height="${box.height}" rx="10" fill="#ffffff" fill-opacity="0.94" stroke="#1f2933" stroke-opacity="0.35" stroke-width="1.5"/>`,
      `<text x="${box.left + box.width / 2}" y="${round1(box.top + box.height / 2 + LABEL_FONT_SIZE * 0.36)}" text-anchor="middle" font-family="${FONT}" font-size="${LABEL_FONT_SIZE}" fill="#1f2933">${escapeXml(text)}</text>`,
    );
  }
  parts.push(
    `<rect x="${width - ATTRIBUTION_WIDTH}" y="${height - ATTRIBUTION_HEIGHT}" width="${ATTRIBUTION_WIDTH}" height="${ATTRIBUTION_HEIGHT}" fill="#ffffff" fill-opacity="0.82"/>`,
    `<text x="${width - 14}" y="${height - 12}" text-anchor="end" font-family="${FONT}" font-size="24" fill="#1a1a1a">${MAP_ATTRIBUTION}</text>`,
    "</svg>",
  );
  return parts.join("");
}

let textDrawn: Promise<boolean> | null = null;

/**
 * True when the server can draw text. Without an installed font the image library draws none and reports no
 * error, and the map would lack its credit line: the tool asks here first and refuses instead.
 */
export function canDrawText(): Promise<boolean> {
  textDrawn ??= (async () => {
    const sharp = await loadSharp();
    if (!sharp) return false;
    try {
      const svg =
        `<svg xmlns="http://www.w3.org/2000/svg" width="260" height="48"><rect width="260" height="48" fill="#ffffff"/>` +
        `<text x="8" y="34" font-family="${FONT}" font-size="24" fill="#000000">${MAP_ATTRIBUTION}</text></svg>`;
      const { data, info } = await sharp(Buffer.from(svg)).flatten({ background: "#ffffff" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      let dark = 0;
      for (let i = 0; i < data.length; i += info.channels) if (data[i]! < 100) dark++;
      return dark > 50;
    } catch {
      return false;
    }
  })();
  return textDrawn;
}

/** Copies a tile (raw RGB) into the picture, cut where it reaches outside. */
function place(canvas: Buffer, width: number, height: number, tile: Buffer, left: number, top: number): void {
  const x0 = Math.max(0, left);
  const x1 = Math.min(width, left + TILE_SIZE);
  if (x1 <= x0) return;
  for (let y = Math.max(0, top); y < Math.min(height, top + TILE_SIZE); y++) {
    const from = ((y - top) * TILE_SIZE + (x0 - left)) * 3;
    tile.copy(canvas, (y * width + x0) * 3, from, from + (x1 - x0) * 3);
  }
}

/**
 * The map as a JPEG: the plan's tiles (image files by tileKey) put together, with the pin, the label and the
 * credit line on top. A tile that is missing or is no picture fails the whole map: a map with a hole is not
 * published.
 */
export async function renderMap(plan: MapPlan, tiles: ReadonlyMap<string, Buffer>, label?: string): Promise<Buffer> {
  const sharp = await loadSharp();
  if (!sharp) throw new MapRenderError("Bildbiblioteket är inte installerat på servern, så kartan kan inte ritas.");
  const { width, height } = plan;
  const canvas = Buffer.alloc(width * height * 3, BACKGROUND);
  const decoded = new Map<string, Buffer>();
  for (const t of plan.tiles) {
    const key = tileKey(t);
    let raw = decoded.get(key);
    if (!raw) {
      const file = tiles.get(key);
      if (!file) throw new MapRenderError(`Kartrutan ${key} saknas, så kartan kan inte ritas.`);
      try {
        const out = await sharp(file, { limitInputPixels: 4_000_000 })
          .resize(TILE_SIZE, TILE_SIZE, { fit: "fill" })
          .flatten({ background: "#dddddd" })
          .toColourspace("srgb")
          .removeAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true });
        if (out.info.channels !== 3 || out.data.length !== TILE_SIZE * TILE_SIZE * 3) throw new Error("unexpected tile layout");
        raw = out.data;
      } catch {
        throw new MapRenderError(`Kartrutan ${key} är ingen bild, så kartan kan inte ritas.`);
      }
      decoded.set(key, raw);
    }
    place(canvas, width, height, raw, t.left, t.top);
  }
  try {
    return await sharp(canvas, { raw: { width, height, channels: 3 } })
      .composite([{ input: Buffer.from(overlaySvg(plan, label)), left: 0, top: 0 }])
      .jpeg({ quality: 90 })
      .toBuffer();
  } catch {
    throw new MapRenderError("Kartan gick inte att rita.");
  }
}
