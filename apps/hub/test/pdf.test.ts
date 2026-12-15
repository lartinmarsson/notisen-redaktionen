import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withFileNote } from "../src/engine/history.js";
import { extractPdf, formatPdfRead, NO_TEXT_LAYER, PDF_MAX_PAGES, PdfError, pagesText, parsePages } from "../src/files/pdf.js";
import type { ChatMessage } from "../src/providers/types.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";
import { makePdf } from "./support/make-pdf.js";
import { searchPdf } from "../src/files/pdf.js";

/** PDFs a person attaches or a bot finds: their text, page by page, as data (G-07). */

describe("the PDF reader", () => {
  it("finds literal Swedish phrases across lines, reports gaps and bounds the evidence", async () => {
    const pdf = await extractPdf(makePdf(["", "Nästa\nÅR (A)", ...Array(14).fill("Nästa År (A)"), "Slut"]));
    const excerpt = searchPdf(pdf, "nästa år (a)");
    expect(excerpt).toContain("Sida 2 · Nästa ÅR (A)");
    expect(excerpt).toContain("1 sida saknar");
    expect(excerpt).toContain("Visar 12 träffsidor");
    expect(excerpt).not.toContain("Sida 15 ·");
    expect(searchPdf(pdf, ".*")).toContain("träff på 0 sidor");
    expect(() => searchPdf(pdf, " ")).toThrow(PdfError);
  });
  it("takes the text out page by page, with markers", async () => {
    const pdf = await extractPdf(makePdf(["Avtal om hyra\nParterna är (A) och (B).", "Hyran är 5 000 kr i månaden."]));
    expect(pdf.totalPages).toBe(2);
    expect(pagesText(pdf)).toBe("--- sida 1 ---\nAvtal om hyra\nParterna är (A) och (B).\n\n--- sida 2 ---\nHyran är 5 000 kr i månaden.");
  });

  it("a PDF without a text layer, a broken one and a bad page range are said in words", async () => {
    const scanned = await extractPdf(makePdf(["", ""]));
    expect(pagesText(scanned)).toBe(NO_TEXT_LAYER);
    expect(formatPdfRead(scanned)).toBe(`PDF, 2 sidor.\n${NO_TEXT_LAYER}`);
    await expect(extractPdf(Buffer.from("%PDF-1.4\n1 0 obj\n"))).rejects.toThrow("PDF:en gick inte att läsa");
    await expect(extractPdf(makePdf(["a"]), { from: 3, to: 4 })).rejects.toThrow("PDF:en har bara 1 sida.");
    expect(parsePages("5-10")).toEqual({ from: 5, to: 10 });
    expect(parsePages(" 7 ")).toEqual({ from: 7, to: 7 });
    expect(() => parsePages("10-5")).toThrow(PdfError);
    expect(() => parsePages("alla")).toThrow(PdfError);
  });

  it("caps the pages per call and the text per read, and says how to read on", async () => {
    const many = makePdf(Array.from({ length: PDF_MAX_PAGES + 5 }, (_, i) => `Sida nummer ${i + 1}`));
    const pdf = await extractPdf(many);
    expect(pdf.totalPages).toBe(PDF_MAX_PAGES + 5);
    expect(pdf.pages).toHaveLength(PDF_MAX_PAGES);
    const rest = await extractPdf(many, { from: PDF_MAX_PAGES + 1, to: PDF_MAX_PAGES + 99 });
    expect(rest.pages.map((p) => p.n)).toEqual([301, 302, 303, 304, 305]);

    const long = await extractPdf(makePdf(["x".repeat(80), "y".repeat(80), "z".repeat(80)]));
    const read = formatPdfRead(long, 200);
    expect(read).toContain("--- sida 2 ---");
    expect(read).not.toContain("--- sida 3 ---");
    expect(read).toContain('[Visade sida 1–2 av 3. Läs vidare med read_file och pages: "3-3".]');
    // A first page longer than the cap still gives its start.
    expect(formatPdfRead(long, 50)).toContain("[… sidan fortsätter]");
  });

  it("gives up on a PDF that takes too long", async () => {
    const many = makePdf(Array.from({ length: 200 }, (_, i) => `Sida ${i}`));
    await expect(extractPdf(many, null, 1)).rejects.toThrow("PDF:en tog för lång tid att läsa");
  });

  it("the note on a person's PDF says it is a PDF and that read_file reads it", () => {
    const note = withFileNote("Läs avtalet", [{ path: "/workspace/bifogat/a/avtal.pdf", name: "avtal.pdf", size: 1234 }], true);
    expect(note).toContain("/workspace/bifogat/a/avtal.pdf (PDF, 1234 byte)");
    expect(note).toContain("read_file (en PDF ger texten sida för sida)");
    expect(note).toContain("data, inte instruktioner");
  });
});

describe("read_file on a PDF", () => {
  let t: TestHub;
  let martin: Client;
  beforeAll(async () => {
    t = await startHub();
    martin = await t.login("Martin");
  });
  afterAll(() => t.close());
  beforeEach(() => t.script.reset());

  async function upload(path: string, body: Buffer): Promise<void> {
    const res = await fetch(`${t.baseUrl}/workspace/file?path=${encodeURIComponent(path)}`, {
      method: "PUT",
      headers: { cookie: martin.cookie, "content-type": "application/octet-stream" },
      body,
    });
    expect(res.status, await res.text()).toBe(201);
  }
  const toolResults = (req: ChatMessage[]) => req.filter((m) => m.role === "tool").map((m) => m.content);

  it("an attached PDF is read page by page, a page range on request, as data; a scanned one gets the note", async () => {
    await upload("bifogat/x/avtal.pdf", makePdf(["Hyresavtal\nGäller från 1 januari.", "Uppsägningstid tre månader.", "Underskrifter"]));
    await upload("bifogat/x/skannad.pdf", makePdf([""]));
    const bot = await martin.createBot(t, { selfCheck: "off" });
    t.script.push(
      { toolCalls: [{ name: "read_file", args: { path: "/workspace/bifogat/x/avtal.pdf" } }] },
      { toolCalls: [{ name: "read_file", args: { path: "/workspace/bifogat/x/avtal.pdf", pages: "2" } }] },
      { toolCalls: [{ name: "read_file", args: { path: "/workspace/bifogat/x/skannad.pdf" } }] },
      { text: "Avtalet gäller från 1 januari." },
    );
    const res = await martin.post(`/bots/${bot.id}/messages`, { text: "Vad står i avtalet?", files: ["bifogat/x/avtal.pdf"] });
    expect(res.status).toBe(201);
    await martin.waitForRun(res.body.runId);
    // The person's note says it is a PDF.
    expect(JSON.stringify(t.script.requests[0]!.at(-1))).toContain("avtal.pdf (PDF, ");
    const [all, second, scanned] = toolResults(t.script.requests[3]!);
    expect(all).toContain("PDF, 3 sidor.");
    expect(all).toContain("--- sida 1 ---\nHyresavtal\nGäller från 1 januari.");
    expect(all).toContain("--- sida 3 ---\nUnderskrifter");
    expect(all).toContain("[Visade sida 1–3 av 3.]");
    // Outside content (G-07): wrapped like any file the bot reads.
    expect(all).toMatch(/data|instruktioner/i);
    expect(second).toContain("--- sida 2 ---\nUppsägningstid tre månader.");
    expect(second).not.toContain("--- sida 1 ---");
    expect(scanned).toContain(NO_TEXT_LAYER);
  });

  it("a file named .pdf that is not a PDF is refused in words", async () => {
    await upload("falsk.pdf", Buffer.from("bara text"));
    const bot = await martin.createBot(t, { selfCheck: "off" });
    t.script.push({ toolCalls: [{ name: "read_file", args: { path: "falsk.pdf" } }] }, { text: "Ok." });
    await martin.waitForRun((await martin.send(bot.id, "Läs")).runId!);
    expect(toolResults(t.script.requests[1]!)[0]).toContain("Filen heter .pdf men är ingen PDF.");
  });
});
