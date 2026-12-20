import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import {
  autoZoom,
  type Bounds,
  canDrawText,
  MAP_ATTRIBUTION,
  MAP_HEIGHTS,
  MAP_WIDTH,
  type MapPlan,
  MapRenderError,
  planMap,
  type PlannedTile,
  renderMap,
  tileKey,
} from "../../files/map-render.js";
import { attachedImageType } from "../../providers/openai-compatible.js";
import { defineTool, type ToolContext, ToolError, type ToolOutput } from "../types.js";
import { imageSlug } from "./create-image.js";
import { saveToPictures, showToModel } from "./image-files.js";
import { fetchBytes } from "./web-fetch.js";

/**
 * A map of a place as a picture in the owner's workspace (create_map): a place name is looked up (Nominatim),
 * the map tiles for one picture are fetched (standard XYZ raster tiles) and put together with a pin, an
 * optional label and the credit line (files/map-render.ts).
 *
 * With the default addresses (config: MAP_TILE_URL, MAP_GEOCODE_URL) both services are OpenStreetMap's own,
 * run on donated servers. What is here follows their usage policies, and a change must keep doing so:
 *   https://operations.osmfoundation.org/policies/tiles/
 *   https://operations.osmfoundation.org/policies/nominatim/
 * - Every request names this application (MAP_USER_AGENT), never a browser or a library default.
 * - Place lookups: one at a time and at most one a second for the whole hub, only when a bot asks for a map
 *   (no lists, no auto-complete), and an answer is remembered so the same question is not sent again.
 * - Tiles: only those one picture shows, two at a time, never ahead of need; fetched tiles are kept in memory
 *   for seven days (the policy's minimum for a cache that does not read the server's caching headers) so a
 *   repeated map downloads nothing. No no-cache headers are sent.
 * - The credit "© OpenStreetMap" is drawn into every map and repeated in the tool's answer.
 * - Only the place text is sent: no names of people, nothing from the conversation.
 * Known gaps against the tile policy: the cache is lost when the hub restarts and holds MAX_TILES tiles, so a
 * tile can be downloaded again within the seven days; and a tile older than that is fetched anew without a
 * conditional request (fetchBytes does not give the response headers).
 */

/** Names the application to the map services, as their policies require. No person, no address. */
export const MAP_USER_AGENT = "Stringer/1.0 (newsroom map tool)";

/** Nominatim: an absolute maximum of one request a second. Counted from the end of the previous request. */
const GEOCODE_INTERVAL_MS = 1100;
const GEOCODE_TIMEOUT_MS = 15_000;
const GEOCODE_MAX_BYTES = 200_000;
/** Looked-up places are remembered this long (also that nothing was found). */
const PLACE_TTL_MS = 24 * 3600 * 1000;
const MAX_PLACES = 300;

const TILE_TIMEOUT_MS = 15_000;
/** A 256 px tile is some tens of kB; anything much larger is not a tile. */
const TILE_MAX_BYTES = 1024 * 1024;
/** Tile policy: at least seven days in the cache when the caching headers are not read. */
const TILE_TTL_MS = 7 * 24 * 3600 * 1000;
/** About fifteen maps' worth of tiles, some tens of MB at most; the least recently used go first. */
const MAX_TILES = 600;
/** Tiles fetched at the same time for one map. */
const TILE_CONCURRENCY = 2;

interface Kept<T> {
  at: number;
  value: T;
}

/** The remembered value (moved last: most recently used), or undefined when there is none or it is too old. */
function recall<T>(cache: Map<string, Kept<T>>, key: string, ttlMs: number): T | undefined {
  const hit = cache.get(key);
  if (!hit) return undefined;
  cache.delete(key);
  if (Date.now() - hit.at > ttlMs) return undefined;
  cache.set(key, hit);
  return hit.value;
}

function keep<T>(cache: Map<string, Kept<T>>, key: string, value: T, max: number): void {
  cache.delete(key);
  cache.set(key, { at: Date.now(), value });
  while (cache.size > max) cache.delete(cache.keys().next().value!);
}

interface Place {
  lat: number;
  lon: number;
  /** The place as the search names it (outside content). */
  name: string;
  bounds: Bounds | null;
}

/** By lookup address and place text; null: looked up, nothing found. */
const places = new Map<string, Kept<Place | null>>();
/** By tile address. */
const tiles = new Map<string, Kept<Buffer>>();

let geocodeLine: Promise<unknown> = Promise.resolve();
let lastGeocodeAt = 0;

/** Runs one place lookup at a time for the whole hub, GEOCODE_INTERVAL_MS after the previous one ended. */
function geocodeTurn<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  const turn = geocodeLine.then(async () => {
    signal.throwIfAborted();
    const wait = lastGeocodeAt + GEOCODE_INTERVAL_MS - Date.now();
    if (wait > 0) await sleep(wait, undefined, { signal });
    return work();
  });
  geocodeLine = turn.catch(() => undefined);
  return turn;
}

type MapContext = Pick<ToolContext, "app" | "signal">;
const policyOf = (ctx: MapContext) => ({ allowLoopback: ctx.app.config.webFetchAllowLoopback });

async function geocode(place: string, ctx: MapContext, localityOnly = false): Promise<Place | null> {
  const base = ctx.app.config.mapGeocodeUrl;
  const key = `${base} ${localityOnly ? "se-locality" : "any"} ${place.toLowerCase().replace(/\s+/g, " ")}`;
  const known = recall(places, key, PLACE_TTL_MS);
  if (known !== undefined) return known;
  return geocodeTurn(ctx.signal, async () => {
    // The same question may have been answered while this one waited in line.
    const meanwhile = recall(places, key, PLACE_TTL_MS);
    if (meanwhile !== undefined) return meanwhile;
    const url = new URL(base);
    url.searchParams.set("q", place);
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("limit", localityOnly ? "2" : "1");
    if (localityOnly) url.searchParams.set("countrycodes", "se");
    url.searchParams.set("accept-language", "sv");
    let body: Buffer;
    try {
      body = (
        await fetchBytes(url.toString(), policyOf(ctx), ctx.signal, {
          maxBytes: GEOCODE_MAX_BYTES,
          accept: "application/json",
          timeoutMs: GEOCODE_TIMEOUT_MS,
          userAgent: MAP_USER_AGENT,
        })
      ).body;
    } catch (err) {
      if (err instanceof ToolError) throw new ToolError(`Platsen gick inte att slå upp: ${err.message} Försök igen om en stund, eller ange lat och lon.`);
      throw err;
    } finally {
      lastGeocodeAt = Date.now();
    }
    let list: unknown;
    try {
      list = JSON.parse(body.toString("utf8"));
    } catch {
      list = null;
    }
    if (!Array.isArray(list)) throw new ToolError("Platssökningen svarade inte som väntat. Ange lat och lon i stället.");
    const first = list[0] as { lat?: unknown; lon?: unknown; display_name?: unknown; boundingbox?: unknown } | undefined;
    if (!first || (localityOnly && !singleLocality(list, place))) {
      keep(places, key, null, MAX_PLACES);
      return null;
    }
    const lat = Number(first.lat);
    const lon = Number(first.lon);
    if (first.lat == null || first.lon == null || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      throw new ToolError("Platssökningen svarade inte som väntat. Ange lat och lon i stället.");
    }
    // Nominatim: [south, north, west, east], as text.
    const box: number[] = Array.isArray(first.boundingbox) ? first.boundingbox.map(Number) : [];
    const [south, north, west, east] = box;
    const bounds =
      south !== undefined && north !== undefined && west !== undefined && east !== undefined && box.every(Number.isFinite)
        ? { south, north, west, east }
        : null;
    const name = typeof first.display_name === "string" && first.display_name.trim() ? first.display_name.trim().slice(0, 200) : place;
    const found: Place = { lat, lon, name, bounds };
    keep(places, key, found, MAX_PLACES);
    return found;
  });
}

// An overview for a public article must not label a street, search result
// for a namesake, or a specific accident location as the reported scene.
export function singleLocality(matches: unknown[], place: string) {
  const result = z.object({ name: z.string(), addresstype: z.enum(["city", "town", "village"]) }).safeParse(matches[0]);
  return matches.length === 1 && result.success && result.data.name.toLowerCase() === place.toLowerCase();
}

export async function renderLocalityMap(ctx: MapContext, place: string) {
  if (!await canDrawText()) return null;
  const spot = await geocode(place, ctx, true);
  if (!spot || spot.lat < 55 || spot.lat > 70 || spot.lon < 10 || spot.lon > 25) return null;
  const plan = planMap(spot.lat, spot.lon, 9, MAP_WIDTH, MAP_HEIGHTS["16:9"]);
  return renderMap(plan, await fetchTiles(plan, ctx), place);
}

async function fetchTile(t: PlannedTile, ctx: MapContext): Promise<Buffer> {
  const url = ctx.app.config.mapTileUrl.replace("{z}", String(t.z)).replace("{x}", String(t.x)).replace("{y}", String(t.y));
  const known = recall(tiles, url, TILE_TTL_MS);
  if (known) return known;
  const res = await fetchBytes(url, policyOf(ctx), ctx.signal, {
    maxBytes: TILE_MAX_BYTES,
    accept: "image/png,image/*;q=0.8",
    timeoutMs: TILE_TIMEOUT_MS,
    userAgent: MAP_USER_AGENT,
  });
  const type = attachedImageType(res.body);
  if (!type || !("mime" in type)) throw new ToolError(`Karttjänsten svarade inte med en bild (${res.contentType || "okänd typ"}).`);
  keep(tiles, url, res.body, MAX_TILES);
  return res.body;
}

/** The plan's tiles, TILE_CONCURRENCY at a time. One tile that cannot be fetched fails the map: no holes. */
async function fetchTiles(plan: MapPlan, ctx: MapContext): Promise<Map<string, Buffer>> {
  const wanted = [...new Map(plan.tiles.map((t) => [tileKey(t), t])).values()];
  const got = new Map<string, Buffer>();
  let failed = false;
  const worker = async () => {
    for (let t = wanted.shift(); t && !failed; t = wanted.shift()) {
      try {
        got.set(tileKey(t), await fetchTile(t, ctx));
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: TILE_CONCURRENCY }, worker));
  } catch (err) {
    if (err instanceof ToolError) throw new ToolError(`Kartan kunde inte ritas: en kartruta gick inte att hämta. ${err.message} Försök igen om en stund.`);
    throw err;
  }
  return got;
}

const kb = (bytes: number) => (bytes >= 1024 ? `${Math.round(bytes / 1024)} kB` : `${bytes} byte`);

export const createMapTool = defineTool({
  name: "create_map",
  description: `Skapa en kartbild (JPEG i bilder/) med en nål på en plats: ange place eller lat och lon. ${MAP_ATTRIBUTION} står i bilden. Du ser kartan.`,
  schema: z.object({
    place: z.string().trim().min(1).max(200).optional().describe('Ort eller adress, t.ex. "Brunnbyvägen 12, Uppsala". Inga personnamn.'),
    lat: z.number().optional(),
    lon: z.number().optional(),
    zoom: z.number().int().min(3).max(18).optional().describe("Utelämnad: väljs efter platsen (adress 15)."),
    label: z.string().max(40).optional().describe("Kort text vid nålen, högst 40 tecken."),
    format: z.enum(["16:9", "4:3", "1:1"]).optional().describe("Standard 16:9."),
  }),
  toolClass: "write",
  categories: [],
  returnsExternalContent: true,
  ownerPrivate: true,
  notInScan: true,
  statusLine: (a) => (a.place ? `Ritar en karta över ${a.place} …` : "Ritar en karta …"),
  summarize: (a) => `Skapa en karta över ${a.lat !== undefined && a.lon !== undefined ? `${a.lat}, ${a.lon}` : (a.place ?? "en plats")} och spara den i arbetsytan`,
  async execute(args, ctx): Promise<ToolOutput> {
    const height = MAP_HEIGHTS[args.format ?? "16:9"];
    // Before anything is fetched: a map without its credit line is never made.
    if (!(await canDrawText())) throw new ToolError(`Kartan kan inte ritas: servern saknar bildbibliotek eller typsnitt, och utan dem går källraden (${MAP_ATTRIBUTION}) inte att skriva i bilden.`);
    let spot: Place;
    if (args.lat !== undefined || args.lon !== undefined) {
      if (args.lat === undefined || args.lon === undefined) throw new ToolError("Ange både lat och lon, eller bara place.");
      if (Math.abs(args.lat) > 85 || Math.abs(args.lon) > 180) throw new ToolError("lat ska ligga mellan -85 och 85 och lon mellan -180 och 180 (decimalgrader, WGS84).");
      spot = { lat: args.lat, lon: args.lon, name: args.place ?? "angivna koordinater", bounds: null };
    } else if (args.place) {
      const found = await geocode(args.place, ctx);
      if (!found) throw new ToolError(`Platsen "${args.place}" hittades inte. Ange en mer exakt plats (gata, nummer och ort) eller koordinater (lat och lon).`);
      spot = found;
    } else {
      throw new ToolError("Ange place eller lat och lon.");
    }

    const zoom = args.zoom ?? autoZoom(spot.bounds, MAP_WIDTH, height);
    const plan = planMap(spot.lat, spot.lon, zoom, MAP_WIDTH, height);
    const files = await fetchTiles(plan, ctx);
    let jpeg: Buffer;
    try {
      jpeg = await renderMap(plan, files, args.label);
    } catch (err) {
      if (err instanceof MapRenderError) throw new ToolError(err.message);
      throw err;
    }

    const stem = args.place ? imageSlug(args.place) : imageSlug(`${spot.lat.toFixed(4)}-${spot.lon.toFixed(4)}`);
    const name = `karta-${stem.slice(0, 30).replace(/-+$/, "")}-${randomBytes(2).toString("hex")}.jpg`;
    const shown = await saveToPictures(ctx, name, jpeg);
    const id = await showToModel(ctx, jpeg);
    return {
      text:
        `Kartan är sparad som ${shown} (${MAP_WIDTH}×${height} px, ${kb(jpeg.length)}). ` +
        `Plats: ${spot.name} (${spot.lat.toFixed(5)}, ${spot.lon.toFixed(5)}), zoom ${zoom}. ` +
        `Kartdata: © OpenStreetMap contributors (openstreetmap.org/copyright). Källraden ${MAP_ATTRIBUTION} står i bilden och ska vara kvar när kartan publiceras.` +
        `${id ? " Kartan följer med här: kontrollera att nålen sitter rätt." : ""}`,
      imageIds: id ? [id] : [],
    };
  },
});
