import { ImportMemoryResponseSchema, MemoryNoteSchema } from "@redaktionen/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { events, memoryNotes } from "../src/db/schema.js";
import { MAX_IMPORT_ENTRIES, MAX_IMPORT_ENTRY_CHARS, parseMemoryExport } from "../src/services/memory-import.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

describe("parseMemoryExport", () => {
  it("reads the requested format: one fenced block, a header per category, dated and undated lines", () => {
    const pasted = [
      "Here is everything I have stored about you:",
      "",
      "```",
      "## Instructions",
      "[2025-03-14] - Prefers short answers without bullet lists",
      "[unknown] - Writes in Swedish",
      "",
      "## Identity",
      "[2024-11-02] - Lives in Luleå",
      "## Projects",
      "[2025-06-01] - Notisen: local news sites, live, moved to own CMS",
      "```",
      "",
      "Nothing else remains.",
    ].join("\n");
    expect(parseMemoryExport(pasted)).toEqual([
      { date: "2025-03-14", text: "Prefers short answers without bullet lists" },
      { date: null, text: "Writes in Swedish" },
      { date: "2024-11-02", text: "Lives in Luleå" },
      { date: "2025-06-01", text: "Notisen: local news sites, live, moved to own CMS" },
    ]);
  });

  it("reads bullet lists without dates and skips category lines", () => {
    const pasted = [
      "**Work**",
      "- Runs a media company",
      "* Knows TypeScript",
      "Preferences:",
      "• Likes coffee",
      "1. Has two children",
      "2) Plays tennis",
      "---",
    ].join("\r\n");
    expect(parseMemoryExport(pasted).map((e) => e.text)).toEqual([
      "Runs a media company",
      "Knows TypeScript",
      "Likes coffee",
      "Has two children",
      "Plays tennis",
    ]);
    expect(parseMemoryExport(pasted).every((e) => e.date === null)).toBe(true);
  });

  it("takes dates with or without brackets and bullets, and drops impossible ones", () => {
    expect(parseMemoryExport("- [2023-01-05] Started at Notisen\n2022-08-30: Moved to Kiruna\n[2024-13-40] - Odd date")).toEqual([
      { date: "2023-01-05", text: "Started at Notisen" },
      { date: "2022-08-30", text: "Moved to Kiruna" },
      { date: null, text: "Odd date" },
    ]);
  });

  it("cuts long entries and ignores empty input", () => {
    const [e] = parseMemoryExport(`- ${"a".repeat(3000)}`);
    expect(e!.text.length).toBe(MAX_IMPORT_ENTRY_CHARS);
    expect(e!.text.endsWith("…")).toBe(true);
    expect(parseMemoryExport("\n\n```\n```\n")).toEqual([]);
  });
});

let t: TestHub;
let martin: Client;
let fredrik: Client;

beforeAll(async () => {
  t = await startHub();
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
});
afterAll(() => t.close());
beforeEach(() => t.script.reset());

async function userNotes(c: Client) {
  return (await c.get("/memory?scope=user")).body.notes.map((n: unknown) => MemoryNoteSchema.parse(n));
}

describe("POST /memory/import", () => {
  it("saves user-scope notes for the caller only, marked as imported, in pasted order; bots see them", async () => {
    const ws = await martin.ws();
    const res = await martin.post("/memory/import", {
      text: "```\n## Identity\n[2025-02-01] - Importtest: bor i Boden\n[unknown] - Importtest: dricker te\n```",
    });
    expect(res.status).toBe(200);
    expect(ImportMemoryResponseSchema.parse(res.body)).toEqual({ added: 2, duplicates: 0, overLimit: 0 });
    await ws.waitFor((e) => e.type === "memory.changed" && e.change === "created" && e.botId === null);
    ws.close();

    const mine = (await userNotes(martin)).filter((n: { text: string }) => n.text.includes("Importtest"));
    expect(mine.map((n: { text: string }) => n.text)).toEqual(["[2025-02-01] Importtest: bor i Boden", "Importtest: dricker te"]);
    for (const n of mine) {
      expect(n).toMatchObject({ scope: "user", botId: null, createdByBotId: null, sourceMessageId: null, createdBy: "import" });
      expect(n.updatedAt).toBe(n.createdAt);
    }
    expect((await userNotes(fredrik)).some((n: { text: string }) => n.text.includes("Importtest"))).toBe(false);

    const [logged] = await t.hub.ctx.db
      .select()
      .from(events)
      .where(and(eq(events.type, "memory.imported"), eq(events.ownerId, martin.user.id)));
    expect(logged).toMatchObject({ actorType: "user", actorId: martin.user.id });
    expect(JSON.stringify(logged!.payload)).not.toContain("Boden");

    const bot = await martin.createBot(t);
    await martin.waitForRun((await martin.send(bot.id, "Hej")).runId!);
    expect(t.script.requests[0]![0]!.content as string).toContain("[2025-02-01] Importtest: bor i Boden");
  });

  it("skips entries that match an active note or repeat in the paste", async () => {
    const first = await fredrik.post("/memory/import", { text: "- Dubbeltest: gillar kaffe\n- Dubbeltest: spelar golf." });
    expect(first.body).toEqual({ added: 2, duplicates: 0, overLimit: 0 });
    const again = await fredrik.post("/memory/import", {
      text: "[2024-05-05] - dubbeltest:  GILLAR kaffe\n- Dubbeltest: spelar golf\n- Dubbeltest: ny sak\n- Dubbeltest: ny sak",
    });
    expect(again.body).toEqual({ added: 1, duplicates: 3, overLimit: 0 });
    const texts = (await userNotes(fredrik)).map((n: { text: string }) => n.text).filter((x: string) => x.includes("ubbeltest"));
    expect(texts).toEqual(["Dubbeltest: gillar kaffe", "Dubbeltest: spelar golf.", "Dubbeltest: ny sak"]);
  });

  it("caps one import", async () => {
    const lines = Array.from({ length: MAX_IMPORT_ENTRIES + 5 }, (_, i) => `- Taktest ${i}`).join("\n");
    const res = await fredrik.post("/memory/import", { text: lines });
    expect(res.body).toEqual({ added: MAX_IMPORT_ENTRIES, duplicates: 0, overLimit: 5 });
    const rows = await t.hub.ctx.db
      .select({ id: memoryNotes.id })
      .from(memoryNotes)
      .where(and(eq(memoryNotes.ownerId, fredrik.user.id), eq(memoryNotes.createdBy, "import")));
    expect(rows.length).toBeGreaterThanOrEqual(MAX_IMPORT_ENTRIES);
  });

  it("needs a signed-in person and text; nothing in the body can aim it at someone else", async () => {
    const anon = await fetch(`${t.baseUrl}/memory/import`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "- Anontest" }),
    });
    expect(anon.status).toBe(401);
    expect((await martin.post("/memory/import", { text: "   " })).status).toBe(400);

    const res = await fredrik.post("/memory/import", { text: "- Riktattest: hemlis", ownerId: martin.user.id, userId: martin.user.id });
    expect(res.status).toBe(200);
    expect((await userNotes(martin)).some((n: { text: string }) => n.text.includes("Riktattest"))).toBe(false);
    expect((await userNotes(fredrik)).some((n: { text: string }) => n.text.includes("Riktattest"))).toBe(true);
  });
});
