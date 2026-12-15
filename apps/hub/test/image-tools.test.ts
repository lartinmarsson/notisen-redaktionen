import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { models } from "../src/db/schema.js";
import { editImage, ImageEditError, imageSize } from "../src/files/image-edit.js";
import { workspaceRoot } from "../src/gateway/tools/workspace.js";
import type { ChatMessage } from "../src/providers/types.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/** Pictures as files: fetch_image, edit_image (gateway/tools/image-files.ts) and the exact editing itself (files/image-edit.ts). */

/** An upright picture, 300×600: red, with a green band across the top fifth. */
async function upright(): Promise<Buffer> {
  const band = await sharp({ create: { width: 300, height: 120, channels: 3, background: { r: 0, g: 200, b: 0 } } })
    .png()
    .toBuffer();
  return sharp({ create: { width: 300, height: 600, channels: 3, background: { r: 220, g: 0, b: 0 } } })
    .composite([{ input: band, left: 0, top: 0 }])
    .jpeg({ quality: 95 })
    .toBuffer();
}

async function pixel(jpeg: Buffer, x: number, y: number): Promise<[number, number, number]> {
  const { data, info } = await sharp(jpeg).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (y * info.width + x) * info.channels;
  return [data[at]!, data[at + 1]!, data[at + 2]!];
}

describe("editImage", () => {
  it("masks pixels before extending and exports WebP at the requested size", async () => {
    const input = await upright();
    const redacted = await editImage(input, { redact: [{ left: 0, top: 0, width: 100, height: 100 }],
      output: "webp", width: 400, format: { w: 4, h: 1 } });
    expect(await sharp(redacted.data).metadata()).toMatchObject({ format: "webp", width: 400, height: 100 });
    expect((await sharp(redacted.data).stats()).channels.every((channel) => channel.max < 5)).toBe(true);
    await expect(editImage(input, { redact: [{ left: 98, top: 5, width: 4, height: 10 }] })).rejects.toThrow("Maskeringen");
  });

  it("widens an upright picture to a format: the whole picture in the middle, the sides a darker blur of it", async () => {
    const out = await editImage(await upright(), { format: { w: 16, h: 9 }, mode: "extend" });
    expect([out.width, out.height]).toEqual([1067, 600]);
    expect(await imageSize(out.data)).toEqual({ width: 1067, height: 600 });
    expect(out.done.join(" ")).toContain("breddad till 16:9 (sidorna fyllda med suddig kopia av bilden)");
    // The middle is the picture itself: red below the band, green in it.
    const [r, g] = await pixel(out.data, 533, 400);
    expect(r).toBeGreaterThan(200);
    expect(g).toBeLessThan(30);
    expect((await pixel(out.data, 533, 40))[1]).toBeGreaterThan(170);
    // The new side is the same picture blurred and darker: still red, never the plain red of the picture.
    const side = await pixel(out.data, 60, 400);
    expect(side[0]).toBeGreaterThan(120);
    expect(side[0]).toBeLessThan(200);
    expect(side[1]).toBeLessThan(60);
  });

  it("fills with a plain colour when asked, and widens a too wide picture at the top and bottom", async () => {
    const white = await editImage(await upright(), { format: { w: 1, h: 1 }, mode: "extend", background: "white" });
    expect([white.width, white.height]).toEqual([600, 600]);
    expect((await pixel(white.data, 20, 300)).every((c) => c > 240)).toBe(true);

    const wide = await sharp({ create: { width: 800, height: 200, channels: 3, background: { r: 0, g: 0, b: 200 } } })
      .png()
      .toBuffer();
    const out = await editImage(wide, { format: { w: 2, h: 1 }, mode: "extend", background: "black" });
    expect([out.width, out.height]).toEqual([800, 400]);
    expect(out.done.join(" ")).toContain("över- och underkant");
    expect((await pixel(out.data, 400, 20)).every((c) => c < 15)).toBe(true);
    expect((await pixel(out.data, 400, 200))[2]).toBeGreaterThan(180);
  });

  it("crops to a format, cuts out a part, turns and scales down, in that order", async () => {
    const top = await editImage(await upright(), { format: { w: 1, h: 1 }, mode: "crop", focus: "top" });
    expect([top.width, top.height]).toEqual([300, 300]);
    expect((await pixel(top.data, 150, 30))[1]).toBeGreaterThan(170); // the band is kept
    const bottom = await editImage(await upright(), { format: { w: 1, h: 1 }, mode: "crop", focus: "bottom" });
    expect((await pixel(bottom.data, 150, 30))[1]).toBeLessThan(30);

    // The top fifth is the band: cut out, it is all green.
    const band = await editImage(await upright(), { crop: { left: 0, top: 0, width: 100, height: 20 } });
    expect([band.width, band.height]).toEqual([300, 120]);
    expect((await pixel(band.data, 150, 100))[1]).toBeGreaterThan(170);

    const turned = await editImage(await upright(), { rotate: 90, width: 300 });
    expect([turned.width, turned.height]).toEqual([300, 150]);
    expect(turned.done).toEqual(["roterad 90° medurs", "förminskad till 300 px bredd"]);
    // Turned clockwise, the top band is on the right.
    expect((await pixel(turned.data, 290, 75))[1]).toBeGreaterThan(170);

    const same = await editImage(await upright(), { format: { w: 1, h: 2 } });
    expect(same.done).toEqual(["redan i formatet 1:2"]);
    // A small picture is never enlarged.
    expect((await editImage(await upright(), { width: 2000 })).width).toBe(300);
  });

  it("reads an AVIF, turns a phone picture the way it was taken, and refuses what is not a picture", async () => {
    const avif = await sharp(await upright())
      .avif()
      .toBuffer();
    expect((await editImage(avif, { width: 150 })).height).toBe(300);
    // Orientation 6: stored lying down, shown upright.
    const phone = await sharp({ create: { width: 600, height: 300, channels: 3, background: { r: 9, g: 9, b: 9 } } })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    expect(await imageSize(phone)).toEqual({ width: 300, height: 600 });
    const out = await editImage(phone, { width: 150 });
    expect([out.width, out.height]).toEqual([150, 300]);
    await expect(editImage(Buffer.from("inte en bild"), { width: 100 })).rejects.toBeInstanceOf(ImageEditError);
    await expect(editImage(await upright(), { crop: { left: 99, top: 99, width: 1, height: 1 } })).rejects.toThrow("för litet");
  });
});

let t: TestHub;
let martin: Client;
let fredrik: Client;
let web: Server;
let webUrl: string;
let botId: string;
let PICTURE: Buffer;
const asked: string[] = [];

beforeAll(async () => {
  PICTURE = await upright();
  web = createServer((req, res) => {
    asked.push(req.url ?? "");
    if (req.url === "/bilder/Panghus%20fasad.jpg") {
      res.writeHead(200, { "content-type": "image/jpeg" });
      return res.end(PICTURE);
    }
    if (req.url === "/flyttad") {
      res.writeHead(302, { location: "/bilder/Panghus%20fasad.jpg" });
      return res.end();
    }
    if (req.url === "/sida") {
      res.writeHead(200, { "content-type": "text/html" });
      return res.end("<html><body>En sida</body></html>");
    }
    if (req.url === "/jatte.jpg") {
      res.writeHead(200, { "content-type": "image/jpeg" });
      return res.end(Buffer.alloc(21 * 1024 * 1024, 1));
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((r) => web.listen(0, "127.0.0.1", r));
  webUrl = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;
  t = await startHub();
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

async function call(name: string, args: Record<string, unknown>) {
  t.script.push({ toolCalls: [{ name, args }] }, { text: "Klart." });
  const run = await martin.waitForRun((await martin.send(botId, `Hämta bilden på ${webUrl}/flyttad och ${webUrl}/sida och ${webUrl}/jatte.jpg`)).runId!);
  expect(run.status).toBe("completed");
  return toolResult(t.script.requests.at(-1)!);
}

const pictures = (c: Client) => path.join(workspaceRoot(t.hub.ctx.config.dataDir, c.user.id), "bilder");

describe("fetch_image and edit_image", () => {
  it("fetches a picture (through a redirect) into bilder/, shows it to the model, and the bot then widens it", async () => {
    const fetched = await call("fetch_image", { url: `${webUrl}/flyttad` });
    const saved = fetched.content.match(/sparad som (\/workspace\/bilder\/\d{4}-\d\d-\d\d-panghus-fasad-[0-9a-f]{4}\.jpg) \(300×600 px, \d+ kB\)/);
    expect(saved, fetched.content).not.toBeNull();
    expect(fetched.content).toContain("upphovsrätt");
    expect(fetched.images).toHaveLength(1);
    expect(fetched.images![0]!.mediaType).toBe("image/jpeg");
    // The saved file is the original, byte for byte.
    expect((await readFile(path.join(pictures(martin), path.basename(saved![1]!)))).equals(PICTURE)).toBe(true);

    const edited = await call("edit_image", { path: saved![1], format: "16:9", width: 800 });
    const out = edited.content.match(/sparad som (\/workspace\/bilder\/[a-z0-9-]*panghus-fasad-[0-9a-f]{4}-redigerad-[0-9a-f]{4}\.jpg) \(800×450 px, \d+ kB\)/);
    expect(out, edited.content).not.toBeNull();
    expect(edited.content).toContain("breddad till 16:9");
    expect(edited.content).toContain(`Originalet ${saved![1]} är orört`);
    expect(edited.images).toHaveLength(1);
    expect(await imageSize(await readFile(path.join(pictures(martin), path.basename(out![1]!))))).toEqual({ width: 800, height: 450 });
    // A cut-out as one short string, and a turn.
    const cut = await call("edit_image", { path: saved![1], crop: "0, 0, 100, 20", rotate: 90 });
    expect(cut.content, cut.content).toContain("(600×60 px");
    expect(cut.content).toContain("roterad 90° medurs; utsnitt 600×60 px");
    // Still there, untouched.
    expect((await readFile(path.join(pictures(martin), path.basename(saved![1]!)))).equals(PICTURE)).toBe(true);
    // Nothing landed with anybody else.
    expect(await readdir(pictures(fredrik)).catch(() => [])).toEqual([]);
  });

  it("says no in words: not a picture, too large, no action, a file that is missing or outside", async () => {
    expect((await call("fetch_image", { url: `${webUrl}/sida` })).content).toContain("leder inte till en bild (text/html)");
    expect((await call("fetch_image", { url: `${webUrl}/jatte.jpg` })).content).toContain("större än 20 MB");
    expect((await call("edit_image", { path: "/workspace/bilder/x.jpg" })).content).toContain("Ange minst en åtgärd");
    expect((await call("edit_image", { path: "/workspace/bilder/finns-inte.jpg", width: 200 })).content).toContain("finns inte i arbetsytan");
    expect((await call("edit_image", { path: "/etc/passwd", width: 200 })).content).toMatch(/arbetsytan/);
    expect((await call("edit_image", { path: "/workspace/bilder/x.jpg", format: "40:1" })).content).toContain("mellan 1:4 och 4:1");
    expect((await call("edit_image", { path: "/workspace/bilder/x.jpg", format: "bred" })).content).toContain("mellan 1:4 och 4:1");
    expect((await call("edit_image", { path: "/workspace/bilder/x.jpg", crop: "50,0,80,100" })).content).toContain("ska rymmas i bilden");
    expect((await call("edit_image", { path: "/workspace/bilder/x.jpg", rotate: 45 })).content).toContain("90, 180 eller 270");
  });
});
