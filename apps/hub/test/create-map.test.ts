import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { models } from "../src/db/schema.js";
import { imageSize } from "../src/files/image-edit.js";
import {
  autoZoom,
  canDrawText,
  fitZoom,
  labelBox,
  MAP_HEIGHTS,
  MAP_WIDTH,
  type MapFormat,
  type MapPlan,
  MapRenderError,
  overlaySvg,
  planMap,
  renderMap,
  tileAt,
  tileKey,
  worldPixel,
} from "../src/files/map-render.js";
import { createMapTool, MAP_USER_AGENT } from "../src/gateway/tools/create-map.js";
import { builtinTools } from "../src/gateway/tools/index.js";
import { workspaceRoot } from "../src/gateway/tools/workspace.js";
import type { ChatMessage } from "../src/providers/types.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/** Maps as pictures: the tile arithmetic and the drawing (files/map-render.ts) and the tool create_map (gateway/tools/create-map.ts). */

type Rgb = { r: number; g: number; b: number };
const SEA: Rgb = { r: 120, g: 170, b: 210 };
const LAND: Rgb = { r: 90, g: 140, b: 80 };

const flatTile = (c: Rgb) => sharp({ create: { width: 256, height: 256, channels: 3, background: c } }).png().toBuffer();

async function pixel(jpeg: Buffer, x: number, y: number): Promise<[number, number, number]> {
  const { data, info } = await sharp(jpeg).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (y * info.width + x) * info.channels;
  return [data[at]!, data[at + 1]!, data[at + 2]!];
}

const isColour = (p: [number, number, number], c: Rgb, slack = 12) => Math.abs(p[0] - c.r) <= slack && Math.abs(p[1] - c.g) <= slack && Math.abs(p[2] - c.b) <= slack;
const isPinRed = (p: [number, number, number]) => p[0] > 180 && p[1] < 90 && p[2] < 90;
const isLight = (p: [number, number, number], over = 200) => p.every((c) => c > over);

/** How many pixels of a part of the picture are dark (text). */
async function darkPixels(jpeg: Buffer, part: { left: number; top: number; width: number; height: number }): Promise<number> {
  const { data, info } = await sharp(jpeg).extract(part).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let dark = 0;
  for (let i = 0; i < data.length; i += info.channels) if (data[i]! < 110 && data[i + 1]! < 110 && data[i + 2]! < 110) dark++;
  return dark;
}

/** A chessboard of sea and land tiles for a plan: a tile put in the wrong place shows. */
async function chessboard(plan: MapPlan): Promise<Map<string, Buffer>> {
  const [sea, land] = [await flatTile(SEA), await flatTile(LAND)];
  return new Map(plan.tiles.map((t) => [tileKey(t), (t.x + t.y) % 2 === 0 ? sea : land]));
}

describe("map arithmetic (Web Mercator, 256 px tiles)", () => {
  it("finds a place on the world's picture, its tile and the pixel within the tile", () => {
    // The standard formulas: x = (lon + 180) / 360 · 256 · 2^z, y = (1 − asinh(tan(lat)) / π) / 2 · 256 · 2^z.
    // Chicago at zoom 3 is the worked example in the usual tile documentation: pixel (525, 761), tile (2, 2).
    const chicago = worldPixel(41.85, -87.65, 3);
    expect(chicago.x).toBeCloseTo(525.3689, 3);
    expect(chicago.y).toBeCloseTo(761.3994, 3);
    expect(tileAt(41.85, -87.65, 3)).toEqual({ x: 2, y: 2, offsetX: 13, offsetY: 249 });
    // The middle of the world at zoom 1 is the corner where the four tiles meet.
    expect(tileAt(0, 0, 1)).toEqual({ x: 1, y: 1, offsetX: 0, offsetY: 0 });
    // Uppsala at street level, Luleå further out, and the southern and eastern half of the world.
    expect(tileAt(59.8586, 17.6389, 15)).toEqual({ x: 17989, y: 9541, offsetX: 136, offsetY: 128 });
    expect(tileAt(65.5848, 22.1547, 12)).toEqual({ x: 2300, y: 1050, offsetX: 18, offsetY: 6 });
    expect(tileAt(-33.8688, 151.2093, 10)).toEqual({ x: 942, y: 614, offsetX: 27, offsetY: 126 });
  });

  it("plans exactly the tiles one picture shows, with the point in the middle", () => {
    const plan = planMap(59.8586, 17.6389, 15, 1600, 900);
    expect(plan.pin.x).toBeCloseTo(800.16, 1);
    expect(plan.pin.y).toBeCloseTo(450.43, 1);
    // 7 columns × 5 rows around tile 17989/9541, each once.
    expect(plan.tiles).toHaveLength(35);
    expect(new Set(plan.tiles.map(tileKey)).size).toBe(35);
    expect([...new Set(plan.tiles.map((t) => t.x))]).toEqual([17986, 17987, 17988, 17989, 17990, 17991, 17992]);
    expect([...new Set(plan.tiles.map((t) => t.y))]).toEqual([9539, 9540, 9541, 9542, 9543]);
    expect(plan.tiles[0]).toEqual({ z: 15, x: 17986, y: 9539, left: -104, top: -190 });
    expect(plan.tiles.at(-1)).toEqual({ z: 15, x: 17992, y: 9543, left: 1432, top: 834 });
    // Every tile touches the picture: none is fetched for nothing.
    for (const t of plan.tiles) {
      expect(t.left > -256 && t.left < 1600 && t.top > -256 && t.top < 900).toBe(true);
    }
    // The pin sits where the tile arithmetic says the point is.
    const at = tileAt(59.8586, 17.6389, 15);
    const home = plan.tiles.find((t) => t.x === at.x && t.y === at.y)!;
    expect(Math.floor(plan.pin.x)).toBe(home.left + at.offsetX);
    expect(Math.floor(plan.pin.y)).toBe(home.top + at.offsetY);
    // The taller formats need more rows, never more than one picture's worth.
    expect(planMap(59.8586, 17.6389, 15, 1600, 1200).tiles).toHaveLength(35);
    expect(planMap(59.8586, 17.6389, 15, 1600, 1600).tiles).toHaveLength(49);
    expect(planMap(65.5848, 22.1547, 12, 1600, 1600).tiles).toHaveLength(64);
  });

  it("goes round the world east–west and stays inside it north–south", () => {
    const east = planMap(0, 179.99, 3, 1600, 900);
    expect([...new Set(east.tiles.map((t) => t.x))]).toEqual([4, 5, 6, 7, 0, 1, 2, 3]);
    expect(east.pin.y).toBe(450);
    const north = planMap(84, 20, 3, 1600, 900);
    expect([...new Set(north.tiles.map((t) => t.y))]).toEqual([0, 1, 2, 3]);
    expect(Math.min(...north.tiles.map((t) => t.top))).toBe(0);
    expect(north.pin.y).toBeCloseTo(62.87, 1);
    const south = planMap(-84, 20, 3, 1600, 900);
    expect([...new Set(south.tiles.map((t) => t.y))]).toEqual([4, 5, 6, 7]);
    expect(south.pin.y).toBeCloseTo(837.13, 1);
  });

  it("chooses the zoom: 15 for a point or a house, the whole area for a place with an extent, within 5–17", () => {
    const municipality = { south: 59.7, north: 60.2, west: 17.2, east: 18.2 };
    expect(fitZoom(municipality, 1600, 900)).toBe(9);
    expect(autoZoom(municipality, 1600, 900)).toBe(9);
    expect(autoZoom(municipality, 1600, 1600)).toBe(10);
    expect(autoZoom(null, 1600, 900)).toBe(15);
    expect(autoZoom({ south: 59.85855, north: 59.85865, west: 17.63885, east: 17.63895 }, 1600, 900)).toBe(15);
    expect(autoZoom({ south: 1, north: 1, west: 2, east: 2 }, 1600, 900)).toBe(15);
    expect(autoZoom({ south: 59.856, north: 59.859, west: 17.63, east: 17.636 }, 1600, 900)).toBe(17);
    expect(autoZoom({ south: 55.3, north: 69.1, west: 10.9, east: 24.2 }, 1600, 900)).toBe(5);
    expect(autoZoom({ south: 35, north: 71, west: -25, east: 45 }, 1600, 900)).toBe(5);
  });

  it("keeps the label's box inside the picture and writes the label as text, not as markup", () => {
    const pin = { x: 800, y: 450 };
    const short = labelBox("Nytt bygge", pin, 1600, 900);
    expect(short.left).toBeGreaterThan(pin.x + 24);
    for (const text of ["Nytt bygge", "W".repeat(40), "Här byggs det nya äldreboendet i Sävja"]) {
      for (const p of [pin, { x: 800, y: 30 }, { x: 800, y: 880 }]) {
        const box = labelBox(text, p, 1600, 900);
        expect(box.left).toBeGreaterThanOrEqual(16);
        expect(box.left + box.width).toBeLessThanOrEqual(1584);
        expect(box.top).toBeGreaterThanOrEqual(16);
        // Clear of the credit line at the bottom.
        expect(box.top + box.height).toBeLessThanOrEqual(900 - 40);
      }
    }
    const plan = planMap(0, 0, 3, 1600, 900);
    const svg = overlaySvg(plan, 'A & B <c> "d"');
    expect(svg).toContain(">A &amp; B &lt;c&gt; &quot;d&quot;</text>");
    expect(svg).toContain(">© OpenStreetMap</text>");
    // No label, no box: but the credit line is always there.
    const bare = overlaySvg(plan, "  \n ");
    expect(bare.match(/<text /g)).toHaveLength(1);
    expect(bare).toContain(">© OpenStreetMap</text>");
  });
});

describe("renderMap", () => {
  it("puts the tiles together at each format's size, with the pin on the point and the credit strip bottom right", async () => {
    for (const format of Object.keys(MAP_HEIGHTS) as MapFormat[]) {
      const height = MAP_HEIGHTS[format];
      // The middle of the world at zoom 3: the point is the corner between four tiles, in the middle of the picture.
      const plan = planMap(0, 0, 3, MAP_WIDTH, height);
      expect(plan.pin).toEqual({ x: 800, y: height / 2 });
      const jpeg = await renderMap(plan, await chessboard(plan));
      expect(await imageSize(jpeg), format).toEqual({ width: 1600, height });
      const mid = height / 2;
      // The four tiles round the point, each in its own place (tile 3/3 and 4/4 are sea, 4/3 and 3/4 land).
      expect(isColour(await pixel(jpeg, 700, mid - 150), SEA), format).toBe(true);
      expect(isColour(await pixel(jpeg, 900, mid - 150), LAND), format).toBe(true);
      expect(isColour(await pixel(jpeg, 700, mid + 150), LAND), format).toBe(true);
      expect(isColour(await pixel(jpeg, 900, mid + 150), SEA), format).toBe(true);
      // The pin: red body above the point, white dot in its head.
      expect(isPinRed(await pixel(jpeg, 800, mid - 28)), format).toBe(true);
      expect(isPinRed(await pixel(jpeg, 800, mid - 66)), format).toBe(true);
      expect(isLight(await pixel(jpeg, 800, mid - 50), 225), format).toBe(true);
      // The credit strip is a light band in the bottom right corner, whatever is under it; beside and above it the map shows.
      const strip = await pixel(jpeg, 1600 - 244, height - 36);
      expect(isLight(strip), format).toBe(true);
      const beside = await pixel(jpeg, 1600 - 270, height - 20);
      const above = await pixel(jpeg, 1600 - 100, height - 60);
      expect(isColour(beside, SEA) || isColour(beside, LAND), format).toBe(true);
      expect(isColour(above, SEA) || isColour(above, LAND), format).toBe(true);
      expect(isLight(beside) || isLight(above), format).toBe(false);
    }
  });

  it("cuts the tiles at the picture's edges exactly (a tile that starts outside the picture)", async () => {
    const plan = planMap(0, 0, 3, 1600, 900);
    // The first column starts 224 px to the left of the picture and the first row 62 px above it.
    expect(plan.tiles[0]).toEqual({ z: 3, x: 0, y: 2, left: -224, top: -62 });
    const jpeg = await renderMap(plan, await chessboard(plan));
    // Tile 0/2 (sea) shows its last 32 columns; tile 1/2 (land) begins at x = 32.
    expect(isColour(await pixel(jpeg, 24, 10), SEA)).toBe(true);
    expect(isColour(await pixel(jpeg, 40, 10), LAND)).toBe(true);
    // Row 2 ends at y = 193: below it tile 0/3 (land).
    expect(isColour(await pixel(jpeg, 10, 180), SEA)).toBe(true);
    expect(isColour(await pixel(jpeg, 10, 210), LAND)).toBe(true);
    // The last column and row are cut on the right and at the bottom.
    expect(isColour(await pixel(jpeg, 1590, 10), LAND)).toBe(true);
    expect(isColour(await pixel(jpeg, 10, 890), LAND)).toBe(true);
  });

  it("draws the label in a light box beside the pin", async () => {
    const plan = planMap(0, 0, 3, 1600, 900);
    const tiles = new Map(plan.tiles.map((t) => [tileKey(t), SEA_TILE]));
    const box = labelBox("Nytt bygge", plan.pin, 1600, 900);
    const without = await renderMap(plan, tiles);
    const withLabel = await renderMap(plan, tiles, "Nytt bygge");
    const inside: [number, number] = [box.left + 6, box.top + 26];
    expect(isColour(await pixel(without, ...inside), SEA)).toBe(true);
    expect(isLight(await pixel(withLabel, ...inside), 225)).toBe(true);
    // Outside the box the map is untouched.
    expect(isColour(await pixel(withLabel, box.left + box.width + 12, box.top + 26), SEA)).toBe(true);
  });

  it("refuses a map with a hole, or with a tile that is no picture", async () => {
    const plan = planMap(0, 0, 3, 1600, 900);
    const tiles = new Map(plan.tiles.map((t) => [tileKey(t), SEA_TILE]));
    tiles.delete("3/4/4");
    await expect(renderMap(plan, tiles)).rejects.toBeInstanceOf(MapRenderError);
    await expect(renderMap(plan, tiles)).rejects.toThrow("Kartrutan 3/4/4 saknas");
    tiles.set("3/4/4", Buffer.from("<html>Service Unavailable</html>"));
    await expect(renderMap(plan, tiles)).rejects.toThrow("Kartrutan 3/4/4 är ingen bild");
  });
});

/** What the fake map services (place search and tile server in one) were asked. */
interface Asked {
  path: string;
  query: URLSearchParams;
  agent: string;
  headers: IncomingHttpHeaders;
  at: number;
}

const ADDRESS = {
  lat: "59.8586",
  lon: "17.6389",
  display_name: "12, Brunnbyvägen, Uppsala, Uppsala kommun, Uppsala län, Sverige",
  boundingbox: ["59.85855", "59.85865", "17.63885", "17.63895"],
};
const AREA = {
  lat: "59.8586",
  lon: "17.6389",
  display_name: "Uppsala kommun, Uppsala län, Sverige",
  boundingbox: ["59.70", "60.20", "17.20", "18.20"],
};
const TILE_PATH = /^\/tiles\/(\d+)\/(\d+)\/(\d+)\.png$/;

let t: TestHub;
let martin: Client;
let fredrik: Client;
let web: Server;
let botId: string;
let SEA_TILE: Buffer;
const asked: Asked[] = [];
/** Tile requests being answered right now, and the most there have been at once. */
let answering = 0;
let mostAtOnce = 0;

beforeAll(async () => {
  SEA_TILE = await flatTile(SEA);
  web = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://map.test");
    asked.push({ path: url.pathname, query: url.searchParams, agent: String(req.headers["user-agent"] ?? ""), headers: req.headers, at: Date.now() });
    if (url.pathname === "/search") {
      const q = url.searchParams.get("q");
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify(q === "Brunnbyvägen 12, Uppsala" ? [ADDRESS] : q === "Uppsala kommun" ? [AREA] : []));
    }
    const tile = TILE_PATH.exec(url.pathname);
    if (!tile) {
      res.writeHead(404);
      return res.end();
    }
    // Zoom 7 is "down": every tile there fails.
    if (tile[1] === "7") {
      res.writeHead(503);
      return res.end();
    }
    answering++;
    mostAtOnce = Math.max(mostAtOnce, answering);
    setTimeout(() => {
      answering--;
      res.writeHead(200, { "content-type": "image/png" });
      res.end(SEA_TILE);
    }, 3);
  });
  await new Promise<void>((r) => web.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;
  t = await startHub({
    config: { mapTileUrl: `${base}/tiles/{z}/{x}/{y}.png`, mapGeocodeUrl: `${base}/search` },
    // Registered here until the tool is in the built-in list (a tool can only be registered once).
    extraTools: builtinTools().some((tool) => tool.name === "create_map") ? [] : [createMapTool],
  });
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
  botId = (await martin.createBot(t, { selfCheck: "off" })).id;
  await t.hub.ctx.db.update(models).set({ supportsImages: true }).where(eq(models.id, t.scriptedModelId));
});
afterAll(async () => {
  await t.close();
  await new Promise((r) => web.close(r));
});
beforeEach(() => {
  t.script.reset();
  asked.length = 0;
});

const toolResult = (req: ChatMessage[]) => req.filter((m): m is Extract<ChatMessage, { role: "tool" }> => m.role === "tool").at(-1)!;

async function call(args: Record<string, unknown>) {
  t.script.push({ toolCalls: [{ name: "create_map", args }] }, { text: "Klart." });
  const run = await martin.waitForRun((await martin.send(botId, "Gör en karta över platsen.")).runId!);
  expect(run.status).toBe("completed");
  return toolResult(t.script.requests.at(-1)!);
}

const pictures = (c: Client) => path.join(workspaceRoot(t.hub.ctx.config.dataDir, c.user.id), "bilder");
const saved = async (c: Client) => (await readdir(pictures(c)).catch(() => [] as string[])).sort();
const lookups = () => asked.filter((a) => a.path === "/search");
const tileRequests = () => asked.filter((a) => TILE_PATH.test(a.path));

describe("create_map", () => {
  it("draws a map of an address into bilder/, shows it to the model, and asks the map services the way their policies require", async () => {
    // The production image and the test runner have fonts: without one the tool refuses (no credit line, no map).
    expect(await canDrawText()).toBe(true);
    const made = await call({ place: "Brunnbyvägen 12, Uppsala", label: "Nytt bygge" });
    const file = made.content.match(/sparad som (\/workspace\/bilder\/karta-brunnbyvagen-12-uppsala-[0-9a-f]{4}\.jpg) \(1600×900 px, \d+ kB\)/);
    expect(file, made.content).not.toBeNull();
    expect(made.content).toContain("Brunnbyvägen, Uppsala, Uppsala kommun, Uppsala län, Sverige (59.85860, 17.63890), zoom 15.");
    expect(made.content).toContain("© OpenStreetMap contributors");
    expect(made.content).toContain("står i bilden");
    expect(made.images).toHaveLength(1);
    expect(made.images![0]!.mediaType).toBe("image/jpeg");

    const jpeg = await readFile(path.join(pictures(martin), path.basename(file![1]!)));
    expect(await imageSize(jpeg)).toEqual({ width: 1600, height: 900 });
    // The pin on the address (the middle), the label's box beside it, and the credit written out bottom right.
    expect(isPinRed(await pixel(jpeg, 800, 422))).toBe(true);
    const box = labelBox("Nytt bygge", { x: 800.16, y: 450.43 }, 1600, 900);
    expect(isLight(await pixel(jpeg, box.left + 6, box.top + 26), 225)).toBe(true);
    expect(await darkPixels(jpeg, { left: box.left, top: box.top, width: box.width, height: box.height })).toBeGreaterThan(30);
    expect(isLight(await pixel(jpeg, 1600 - 244, 900 - 36))).toBe(true);
    expect(await darkPixels(jpeg, { left: 1600 - 248, top: 900 - 38, width: 244, height: 36 })).toBeGreaterThan(30);
    expect(isColour(await pixel(jpeg, 200, 200), SEA)).toBe(true);

    // One question to the place search, with nothing but the place.
    expect(lookups()).toHaveLength(1);
    expect(Object.fromEntries(lookups()[0]!.query)).toEqual({ q: "Brunnbyvägen 12, Uppsala", format: "jsonv2", limit: "1", "accept-language": "sv" });
    // The tiles of one picture and no others: 7 × 5 round the address at zoom 15, each fetched once, two at a time.
    const paths = tileRequests().map((a) => a.path);
    expect(paths).toHaveLength(35);
    expect(new Set(paths).size).toBe(35);
    for (const p of paths) {
      const [, z, x, y] = TILE_PATH.exec(p)!;
      expect(z).toBe("15");
      expect(Number(x) >= 17986 && Number(x) <= 17992, p).toBe(true);
      expect(Number(y) >= 9539 && Number(y) <= 9543, p).toBe(true);
    }
    expect(asked).toHaveLength(36);
    expect(mostAtOnce).toBeLessThanOrEqual(2);
    // Every request names the application (never a browser), and none asks the server to bypass its cache.
    for (const a of asked) {
      expect(a.agent).toBe(MAP_USER_AGENT);
      expect(a.headers["cache-control"]).toBeUndefined();
      expect(a.headers.pragma).toBeUndefined();
    }
    expect(MAP_USER_AGENT).toBe("Stringer/1.0 (newsroom map tool)");

    // The same map again: nothing is asked or downloaded a second time.
    asked.length = 0;
    const again = await call({ place: "Brunnbyvägen 12, Uppsala", label: "Nytt bygge" });
    expect(again.content).toMatch(/sparad som \/workspace\/bilder\/karta-brunnbyvagen-12-uppsala-[0-9a-f]{4}\.jpg \(1600×900 px/);
    expect(asked).toEqual([]);
    // Nothing landed with anybody else.
    expect(await saved(fredrik)).toEqual([]);
  });

  it("takes coordinates without a lookup, in another format, and shows a place with an extent whole", async () => {
    const square = await call({ lat: 65.5848, lon: 22.1547, zoom: 12, format: "1:1" });
    const file = square.content.match(/sparad som (\/workspace\/bilder\/karta-65-5848-22-1547-[0-9a-f]{4}\.jpg) \(1600×1600 px, \d+ kB\)/);
    expect(file, square.content).not.toBeNull();
    expect(square.content).toContain("Plats: angivna koordinater (65.58480, 22.15470), zoom 12.");
    expect(await imageSize(await readFile(path.join(pictures(martin), path.basename(file![1]!))))).toEqual({ width: 1600, height: 1600 });
    expect(lookups()).toEqual([]);
    expect(tileRequests()).toHaveLength(64);
    expect(tileRequests().every((a) => a.path.startsWith("/tiles/12/"))).toBe(true);

    asked.length = 0;
    const area = await call({ place: "Uppsala kommun" });
    expect(area.content, area.content).toContain("Plats: Uppsala kommun, Uppsala län, Sverige (59.85860, 17.63890), zoom 9.");
    expect(lookups()).toHaveLength(1);
    expect(tileRequests().length).toBeLessThanOrEqual(40);
    expect(tileRequests().every((a) => a.path.startsWith("/tiles/9/"))).toBe(true);
  });

  it("says no in words and saves nothing: unknown place, half a coordinate, no place, a tile that cannot be fetched", async () => {
    const before = await saved(martin);
    expect((await call({ place: "Ingenstans 99, Obefintlig" })).content).toContain("hittades inte. Ange en mer exakt plats");
    // Asked again (written a little differently): the answer is remembered, the search is not asked twice.
    expect((await call({ place: "ingenstans 99,  obefintlig" })).content).toContain("hittades inte. Ange en mer exakt plats");
    expect(lookups()).toHaveLength(1);
    expect((await call({ lat: 59.86 })).content).toContain("Ange både lat och lon");
    expect((await call({ label: "Här" })).content).toContain("Ange place eller lat och lon");
    expect((await call({ lat: 95, lon: 10 })).content).toContain("mellan -85 och 85");
    expect(tileRequests()).toEqual([]);

    const down = await call({ lat: 59.86, lon: 17.64, zoom: 7 });
    expect(down.content).toContain("en kartruta gick inte att hämta");
    expect(down.content).toContain("HTTP 503");
    expect(down.images ?? []).toEqual([]);
    // It stops at the first failure instead of asking for the rest of the picture.
    expect(tileRequests().length).toBeGreaterThanOrEqual(1);
    expect(tileRequests().length).toBeLessThanOrEqual(2);
    expect(await saved(martin)).toEqual(before);
  });

  it("never asks the place search more than once a second", async () => {
    await call({ place: "Okänd plats ett" });
    await call({ place: "Okänd plats två" });
    const times = lookups().map((a) => a.at);
    expect(times).toHaveLength(2);
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(1000);
  });
});
