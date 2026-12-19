import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { vi } from "vitest";
import * as desk from "../../src/automation/desk-access.js";
import * as draw from "../../src/gateway/tools/create-image.js";
import { bots, botConnectors, connectorConnections, connectors, connectorTools } from "../../src/db/schema.js";
import { sha256 } from "../../src/lib/crypto.js";
import { TINY_PNG_B64 } from "./fake-openai.js";
import type { Client, TestHub } from "./harness.js";

// Real connector resolution and tool rules. No provider, CMS or upload traffic.
export async function illustrator(t: TestHub, owner: Client, editor: string, riks: string) {
  const { db } = t.hub.ctx;
  const ralle = await owner.createBot(t, { startWithoutApps: true });
  await db.update(bots).set({ name: "Ricke Riks - Test " + editor.slice(0, 6) }).where(eq(bots.id, editor));
  await db.update(bots).set({ name: "Ralle Redaktör", autonomy: "free" }).where(eq(bots.id, ralle.id));
  const connectorId = randomUUID();
  await db.insert(connectors).values({ id: connectorId, name: "Bildhantering", slug: "bildhantering",
    kind: "remote", authMode: "oauth", iconInitial: "B", iconColor: "#123456",
    url: "https://yrzhxuzgfucoyarmxcee.supabase.co/functions/v1/mcp" });
  await db.insert(connectorConnections).values({ connectorId, userId: owner.user.id, status: "connected" });
  await db.insert(botConnectors).values({ connectorId, botId: ralle.id, access: "read_write" });
  await db.insert(connectorTools).values({ connectorId, name: "upload_image", modelName: "bildhantering__upload_image",
    description: "Bild", toolClass: "write", suggestedClass: "write", categories: ["send_external"], suggestedCategories: [],
    reviewed: true, reviewedHash: sha256("upload"), contentHash: sha256("upload"),
    inputSchema: { type: "object", properties: {}, additionalProperties: true } });
  const enable = vi.spyOn(desk, "activeDesk").mockResolvedValue({ owner: owner.user.id, editor, social: randomUUID(),
    account: "b".repeat(24), since: Date.now(), pins: { riks__get_article: riks + "/1/abc" } });
  const render = vi.spyOn(draw, "renderImage").mockResolvedValue({ data: Buffer.from(TINY_PNG_B64, "base64"), mime: "image/png", ext: "png" });
  return { render, connectorId, close: async () => {
    render.mockRestore();
    enable.mockRestore();
    await db.update(bots).set({ name: "Test " + ralle.id, archived: true }).where(eq(bots.id, ralle.id));
    await db.delete(connectors).where(eq(connectors.id, connectorId));
  } };
}
