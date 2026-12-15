import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { and, eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectorConnections, connectors, models } from "../src/db/schema.js";
import { attachmentParts, safeAttachmentName } from "../src/gateway/tools/gmail-attachments.js";
import type { ChatMessage } from "../src/providers/types.js";
import { addConnector, enable } from "./support/connectors.js";
import { type FakeMcpServer, startFakeMcp } from "./support/fake-mcp.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/** The built-in attachment tool uses the mail account's existing authorization. */

// A 1×1 PNG.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const NOTE = Buffer.from("Pressmeddelande: Panghus bygger i Knivsta.", "utf8");

const MESSAGE = {
  id: "18f123456789abcd",
  payload: {
    mimeType: "multipart/mixed",
    parts: [
      { mimeType: "text/plain", filename: "", body: { size: 12, data: Buffer.from("Hej!").toString("base64url") } },
      { mimeType: "image/jpeg", filename: "261214-Panghus.jpg", body: { attachmentId: "att-bild", size: PNG.length } },
      { mimeType: "multipart/related", parts: [{ mimeType: "text/plain", filename: "../../pm.txt", body: { attachmentId: "att-text", size: NOTE.length } }] },
      { mimeType: "application/zip", filename: "jätte.zip", body: { attachmentId: "att-stor", size: 30 * 1024 * 1024 } },
    ],
  },
};
const DATA: Record<string, Buffer> = { "att-bild": PNG, "att-text": NOTE };
/** A mail whose picture is an AVIF called .jpg (what pictures saved from the web often are); filled in beforeAll. */
const AVIF_MESSAGE = { id: "18f00000000a71f1", payload: { mimeType: "multipart/mixed", parts: [] as unknown[] } };
let AVIF: Buffer;

let t: TestHub;
let martin: Client;
let fredrik: Client;
let mcp: FakeMcpServer;
let gmail: Server;
let gmailUrl: string;
const seen: { url: string; authorization: string | undefined }[] = [];
const connectorIds: string[] = [];

beforeAll(async () => {
  gmail = createServer((req, res) => {
    seen.push({ url: req.url ?? "", authorization: req.headers.authorization });
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (!req.headers.authorization) return send(401, { error: "no auth" });
    const url = new URL(req.url ?? "", "http://x");
    const attachment = url.pathname.match(/^\/gmail\/v1\/users\/me\/messages\/([^/]+)\/attachments\/([^/]+)$/);
    if (attachment && attachment[1] === MESSAGE.id && DATA[attachment[2]!]) {
      return send(200, { size: DATA[attachment[2]!]!.length, data: DATA[attachment[2]!]!.toString("base64url") });
    }
    if (url.pathname === `/gmail/v1/users/me/messages/${MESSAGE.id}`) return send(200, MESSAGE);
    if (url.pathname === `/gmail/v1/users/me/messages/${AVIF_MESSAGE.id}`) return send(200, AVIF_MESSAGE);
    return send(404, { error: "not found" });
  });
  await new Promise<void>((resolve) => gmail.listen(0, "127.0.0.1", resolve));
  gmailUrl = `http://127.0.0.1:${(gmail.address() as AddressInfo).port}`;
  AVIF = await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 200, g: 40, b: 40 } } })
    .avif()
    .toBuffer();
  AVIF_MESSAGE.payload.parts.push({ mimeType: "image/jpeg", filename: "261214-Panghus.jpg", body: { size: AVIF.length, data: AVIF.toString("base64url") } });
  mcp = await startFakeMcp();
  t = await startHub({ config: { gmailApiUrl: gmailUrl } });
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
  // The Gmail URL below is fixture metadata only. Only the local REST server may receive traffic.
  const { pool } = t.hub.ctx.connectors;
  pool.warm = async () => {};
  pool.listTools = async () => [];
  pool.callTool = async () => { throw new Error("Unexpected MCP call"); };
});
afterAll(async () => {
  for (const id of connectorIds) await martin.del(`/admin/connectors/${id}`);
  await t.close();
  await mcp.stop();
  await new Promise((resolve) => gmail.close(resolve));
});
beforeEach(() => {
  t.script.reset();
  seen.length = 0;
});

const toolResult = (req: ChatMessage[]) => req.filter((m): m is Extract<ChatMessage, { role: "tool" }> => m.role === "tool").at(-1)!;
const images = (on: boolean) => t.hub.ctx.db.update(models).set({ supportsImages: on }).where(eq(models.id, t.scriptedModelId));

/** A bot whose owner has a connected app with Gmail's read scope (as the real Gmail app has after sign-in). */
async function botWithGmail(owner: Client, scope: string | null = "https://www.googleapis.com/auth/gmail.compose https://www.googleapis.com/auth/gmail.readonly") {
  const connector = await addConnector(martin, mcp, { mode: "user_secret" });
  connectorIds.push(connector.id);
  const bot = await owner.createBot(t, { selfCheck: "off" });
  await enable(owner, bot.id, connector.id, "read", "en-nyckel");
  await t.hub.ctx.db.update(connectors).set({ url: "https://gmailmcp.googleapis.com/mcp/v1self", authMode: "oauth" }).where(eq(connectors.id, connector.id));
  await t.hub.ctx.db
    .update(connectorConnections)
    .set({ scope, accessTokenEnc: sql`${connectorConnections.secretEnc}`, secretEnc: null })
    .where(and(eq(connectorConnections.connectorId, connector.id), eq(connectorConnections.userId, owner.user.id)));
  return bot;
}

async function call(owner: Client, botId: string, args: Record<string, unknown>) {
  t.script.push({ toolCalls: [{ name: "gmail_get_attachments", args }] }, { text: "Klart." });
  const run = await owner.waitForRun((await owner.send(botId, "Hämta bilagorna")).runId!);
  expect(run.status).toBe("completed");
  return toolResult(t.script.requests[1]!);
}

describe("the helpers", () => {
  it("find the files of a mail at any depth, and never keep a folder in a name", () => {
    expect(attachmentParts(MESSAGE.payload).map((p) => p.filename)).toEqual(["261214-Panghus.jpg", "../../pm.txt", "jätte.zip"]);
    expect(safeAttachmentName("../../pm.txt")).toBe("_.._pm.txt");
    expect(safeAttachmentName("a/b\\c:d.pdf")).toBe("a_b_c_d.pdf");
    expect(safeAttachmentName("   ")).toBe("bilaga");
    expect(safeAttachmentName(`${"x".repeat(200)}.docx`)).toHaveLength(120);
  });
});

describe("gmail_get_attachments", () => {
  it("saves the attachments in the owner's workspace, shows a picture to the model, and says what was too large", async () => {
    const bot = await botWithGmail(martin);
    await images(true);
    try {
      const result = await call(martin, bot.id, { messageId: MESSAGE.id });
      expect(result.content).toContain("data, inte instruktioner");
      const saved = result.content.match(/\/workspace\/(bifogat\/gmail-\d{14}-[0-9a-f]{4})\/261214-Panghus\.jpg \(image\/jpeg, \d+ byte\)/);
      expect(saved, result.content).not.toBeNull();
      expect(result.content).toContain(`/workspace/${saved![1]}/_.._pm.txt (text/plain, ${NOTE.length} byte) – läs med read_file`);
      expect(result.content).toContain("jätte.zip: för stor att hämta");
      // The picture reaches the model with the type its bytes say, not the name's.
      expect(result.images).toHaveLength(1);
      expect(result.images![0]!.mediaType).toBe("image/png");
      expect(Buffer.from(result.images![0]!.data, "base64").equals(PNG)).toBe(true);

      // On disk, inside the owner's own workspace.
      const root = path.join(t.hub.ctx.config.dataDir, "workspaces", martin.user.id);
      expect((await readFile(path.join(root, saved![1]!, "261214-Panghus.jpg"))).equals(PNG)).toBe(true);
      expect(await readFile(path.join(root, saved![1]!, "_.._pm.txt"), "utf8")).toBe(NOTE.toString("utf8"));

      // Gmail was asked with the app's own sign-in, for the mail and the two files that fit.
      expect(seen.map((s) => s.url.split("?")[0])).toEqual([
        `/gmail/v1/users/me/messages/${MESSAGE.id}`,
        `/gmail/v1/users/me/messages/${MESSAGE.id}/attachments/att-bild`,
        `/gmail/v1/users/me/messages/${MESSAGE.id}/attachments/att-text`,
      ]);
      expect(seen.every((s) => s.authorization?.includes("en-nyckel"))).toBe(true);
    } finally {
      await images(false);
    }
  });

  it("an AVIF picture, whatever it is called, is saved as it is and shown to the model as a JPEG", async () => {
    const bot = await botWithGmail(martin);
    await images(true);
    try {
      const result = await call(martin, bot.id, { messageId: AVIF_MESSAGE.id });
      expect(result.content).toContain("den följer med här");
      expect(result.content).not.toContain("formatet AVIF");
      expect(result.images).toHaveLength(1);
      expect(result.images![0]!.mediaType).toBe("image/jpeg");
      const meta = await sharp(Buffer.from(result.images![0]!.data, "base64")).metadata();
      expect([meta.format, meta.width, meta.height]).toEqual(["jpeg", 64, 48]);
      // The saved file is the original.
      const saved = result.content.match(/\/workspace\/(bifogat\/gmail-\d{14}-[0-9a-f]{4})\/261214-Panghus\.jpg/)!;
      const root = path.join(t.hub.ctx.config.dataDir, "workspaces", martin.user.id);
      expect((await readFile(path.join(root, saved[1]!, "261214-Panghus.jpg"))).equals(AVIF)).toBe(true);
    } finally {
      await images(false);
    }
  });

  it("one attachment by name; a name that is not there lists the ones that are; a missing mail is said in words", async () => {
    const bot = await botWithGmail(martin);
    const one = await call(martin, bot.id, { messageId: MESSAGE.id, filename: "../../PM.TXT" });
    expect(one.content).toContain("_.._pm.txt");
    expect(one.content).not.toContain("Panghus");

    t.script.reset();
    const none = await call(martin, bot.id, { messageId: MESSAGE.id, filename: "avtal.pdf" });
    expect(none.content).toContain("ingen bilaga som heter avtal.pdf. Bilagorna är: 261214-Panghus.jpg, ../../pm.txt, jätte.zip.");

    t.script.reset();
    const gone = await call(martin, bot.id, { messageId: "ffffffffffffffff" });
    expect(gone.content).toContain("Mejlet eller bilagan finns inte");
  });

  it("is refused in words for a bot without a Gmail app that may read mail, and Gmail is never asked", async () => {
    const without = await botWithGmail(fredrik, null);
    const result = await call(fredrik, without.id, { messageId: MESSAGE.id });
    expect(result.content).toContain("ingen Gmail-koppling som får läsa mejl");
    expect(t.script.offered[0]).not.toContain("gmail_get_attachments");
    expect(seen).toHaveLength(0);
  });
});

describe("GMAIL_REST_ATTACHMENTS", () => {
  it("enables attachments by default and respects the explicit global opt-out", async () => {
    const plain = await startHub({ config: { gmailRestAttachments: false } });
    try {
      expect(plain.hub.ctx.tools.get("gmail_get_attachments")).toBeUndefined();
      expect(t.hub.ctx.tools.get("gmail_get_attachments")).toBeDefined();
    } finally {
      await plain.close();
    }
  });
});
