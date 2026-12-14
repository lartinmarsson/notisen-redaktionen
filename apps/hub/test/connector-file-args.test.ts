import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { fileArgHint, hasFileRefs } from "../src/connectors/file-args.js";
import type { ChatMessage } from "../src/providers/types.js";
import { addConnector, enable, modelName, review, toolCall } from "./support/connectors.js";
import { type FakeMcpServer, startFakeMcp } from "./support/fake-mcp.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/** A file from the owner's workspace as an argument to an app's tool (connectors/file-args.ts). */

// A 1×1 PNG.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

let t: TestHub;
let martin: Client;
let fredrik: Client;
let fake: FakeMcpServer;
let connectorId: string;
let uploadTool: string;
let findTool: string;
let botId: string;

async function upload(c: Client, path: string, body: Buffer): Promise<void> {
  const res = await fetch(`${t.baseUrl}/workspace/file?path=${encodeURIComponent(path)}`, {
    method: "PUT",
    headers: { cookie: c.cookie, "content-type": "application/octet-stream" },
    body,
  });
  expect(res.status, await res.text()).toBe(201);
}

beforeAll(async () => {
  fake = await startFakeMcp({
    noDefaultTools: true,
    extraTools: [
      { name: "upload_image", description: "Upload an image.", params: ["image_base64", "byline", "raw_base64"], readOnly: false },
      { name: "find_image", description: "Find an image.", params: ["q"], readOnly: true },
    ],
  });
  t = await startHub();
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
  const connector = await addConnector(martin, fake);
  connectorId = connector.id;
  const bot = await martin.createBot(t, { selfCheck: "off" });
  botId = bot.id;
  await enable(martin, botId, connectorId);
  // A reviewed write tool without categories runs without asking; the asking kind is tried below.
  await review(martin, connectorId, "upload_image", { toolClass: "write", categories: [] });
  await review(martin, connectorId, "find_image", { toolClass: "read", categories: [] });
  uploadTool = await modelName(martin, connectorId, "upload_image");
  findTool = await modelName(martin, connectorId, "find_image");
});
afterAll(async () => {
  await t.close();
  await fake.stop();
});
beforeEach(() => {
  t.script.reset();
  fake.calls.length = 0;
});

const toolResult = (req: ChatMessage[]) => req.filter((m): m is Extract<ChatMessage, { role: "tool" }> => m.role === "tool").at(-1)!.content;

async function call(tool: string, args: Record<string, unknown>) {
  t.script.push(toolCall(tool, args), { text: "Klart." });
  const run = await martin.waitForRun((await martin.send(botId, "Ladda upp")).runId!);
  expect(run.status).toBe("completed");
  return toolResult(t.script.requests.at(-1)!);
}

describe("the helpers", () => {
  it("find a reference at any depth, and write the hint only for a tool that takes a file", () => {
    expect(hasFileRefs({ a: "workspace:/workspace/x.jpg" })).toBe(true);
    expect(hasFileRefs({ a: [{ b: "workspace-base64:x.pdf" }] })).toBe(true);
    expect(hasFileRefs({ a: "en text om workspace:/workspace/x.jpg mitt i" })).toBe(false);
    expect(hasFileRefs({ a: 3, b: null })).toBe(false);

    expect(fileArgHint({ properties: { q: { type: "string", description: "Search text" } } })).toBe("");
    const hint = fileArgHint({
      properties: {
        image_url: { type: "string", description: "Public HTTP(S) URL of the image." },
        image_base64: { type: "string", description: "Image as a data URL, e.g. data:image/jpeg;base64,..." },
        file: { type: "string", description: "The file, base64 encoded." },
      },
    });
    expect(hint).toContain('image_base64: "workspace:/workspace/sökväg"');
    expect(hint).toContain('file: "workspace-base64:/workspace/sökväg"');
    expect(hint).not.toContain("image_url");
  });
});

describe("a workspace file as a tool argument", () => {
  it("reaches the app as a data URL or as bare base64; the model, the log and the record keep the reference", async () => {
    await upload(martin, "bilder/hus.png", PNG);
    const result = await call(uploadTool, {
      image_base64: "workspace:/workspace/bilder/hus.png",
      raw_base64: "workspace-base64:bilder/hus.png",
      byline: "Pressbild: Panghus",
    });
    expect(result).toContain("ok upload_image");
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]!.args).toEqual({
      image_base64: `data:image/png;base64,${PNG.toString("base64")}`,
      raw_base64: PNG.toString("base64"),
      byline: "Pressbild: Panghus",
    });
    // What the model sent is what it sees again, and what the tool call's record holds.
    const sentAgain = JSON.stringify(t.script.requests[1]);
    expect(sentAgain).toContain("workspace:/workspace/bilder/hus.png");
    expect(sentAgain).not.toContain(PNG.toString("base64"));
    const runs = (await martin.get(`/bots/${botId}/runs`)).body.runs as { id: string }[];
    const record = JSON.stringify((await martin.get(`/runs/${runs[0]!.id}`)).body);
    expect(record).toContain("workspace:/workspace/bilder/hus.png");
    expect(record).not.toContain(PNG.toString("base64"));
  });

  it("an AVIF, whatever it is called, is sent as a JPEG", async () => {
    const avif = await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 200, g: 40, b: 40 } } })
      .avif()
      .toBuffer();
    await upload(martin, "bifogat/p/261214-Panghus.jpg", avif);
    await call(uploadTool, { image_base64: "workspace:/workspace/bifogat/p/261214-Panghus.jpg", byline: "Pressbild" });
    const sent = fake.calls[0]!.args.image_base64 as string;
    expect(sent.startsWith("data:image/jpeg;base64,")).toBe(true);
    const meta = await sharp(Buffer.from(sent.slice("data:image/jpeg;base64,".length), "base64")).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(["jpeg", 64, 48]);
  });

  it("the tool's description tells the model how, for a writing tool that takes base64", async () => {
    await call(uploadTool, { byline: "x" });
    const specs = t.script.offeredSpecs[0]!;
    const described = (name: string) => specs.find((x) => x.name === name)!.description;
    expect(described(uploadTool)).toContain('image_base64: "workspace-base64:/workspace/sökväg"');
    expect(described(uploadTool)).toContain("Skriv aldrig base64 själv");
    expect(described(findTool)).not.toContain("workspace");
  });

  it("is refused in words, and the app is never called: a missing file, a path outside, a reading tool", async () => {
    expect(await call(uploadTool, { image_base64: "workspace:/workspace/bilder/finns-inte.png" })).toContain("finns inte i arbetsytan");
    expect(await call(uploadTool, { image_base64: "workspace:/etc/passwd" })).toContain("ligger inte i arbetsytan");
    expect(await call(uploadTool, { image_base64: "workspace:../../../etc/passwd" })).toContain("arbetsytan");
    expect(await call(findTool, { q: "workspace:/workspace/bilder/hus.png" })).toContain("inställt som läsande");
    expect(fake.calls).toHaveLength(0);
  });

  it("only ever reads the bot owner's own workspace", async () => {
    await upload(fredrik, "hemligt/fredriks.png", PNG);
    expect(await call(uploadTool, { image_base64: "workspace:/workspace/hemligt/fredriks.png" })).toContain("finns inte i arbetsytan");
    expect(fake.calls).toHaveLength(0);
  });
});
