import { deflateRawSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DOCX_READ_CHARS, DocxError, extractDocx, formatDocxRead } from "../src/files/docx.js";
import { unexpectedErrorText } from "../src/lib/errors.js";
import type { ChatMessage } from "../src/providers/types.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/** A zip with the given files (deflated), as Word writes a .docx. */
function makeZip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(content, "utf8");
    const packed = deflateRawSync(raw);
    const nameBuf = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, packed);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(nameBuf.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBuf);
    offset += 30 + nameBuf.length + packed.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

const p = (text: string, style?: string) =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

function makeDocx(body: string): Buffer {
  return makeZip({
    "[Content_Types].xml": "<Types/>",
    "word/styles.xml": "<w:styles/>",
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8"?><w:document><w:body>${body}</w:body></w:document>`,
  });
}

describe("the Word reader", () => {
  it("takes out headings, paragraphs, breaks and tables as plain text", () => {
    const docx = makeDocx(
      p("Botplan för Notisen", "Heading1") +
        p("Jag tror att Notisen Media &amp; AB är ett &quot;ovanligt&quot; bra bolag.") +
        "<w:p/>" +
        "<w:p><w:r><w:t>Rad ett</w:t><w:br/><w:t>Rad två</w:t><w:tab/><w:t>efter tabb</w:t></w:r></w:p>" +
        `<w:tbl><w:tr><w:tc>${p("Roll")}</w:tc><w:tc>${p("Ansvar")}</w:tc></w:tr><w:tr><w:tc>${p("CEO")}</w:tc><w:tc>${p("Helheten")}</w:tc></w:tr></w:tbl>` +
        p("Slut &#229;&#xE4;ö"),
    );
    expect(extractDocx(docx)).toBe(
      [
        "# Botplan för Notisen",
        'Jag tror att Notisen Media & AB är ett "ovanligt" bra bolag.',
        "",
        "Rad ett\nRad två\tefter tabb",
        "Roll | Ansvar",
        "CEO | Helheten",
        "Slut åäö",
      ].join("\n"),
    );
  });

  it("never gives a NUL, cuts a long text with a note, and says an empty file in words", () => {
    const text = extractDocx(makeDocx(p("före&#0;efter")));
    expect(text).toBe("föreefter");
    const long = formatDocxRead("x".repeat(DOCX_READ_CHARS + 10));
    expect(long).toContain(`[Texten är avkortad: ${DOCX_READ_CHARS} av ${DOCX_READ_CHARS + 10} tecken visas.]`);
    expect(formatDocxRead(extractDocx(makeDocx("<w:p/>")))).toContain("ingen text");
  });

  it("a file that is not a Word file is said in words", () => {
    expect(() => extractDocx(Buffer.from("bara text"))).toThrow(DocxError);
    expect(() => extractDocx(makeZip({ "annat.xml": "<x/>" }))).toThrow(DocxError);
  });
});

describe("an unexpected error's text", () => {
  it("is short, and a failed query is never shown with its parameters", () => {
    const failed = Object.assign(new Error('Failed query: update "runs" set "state" = $1\nparams: {"history":["hemligt samtal"]}'), {
      cause: new Error("unsupported Unicode escape sequence"),
    });
    const text = unexpectedErrorText(failed);
    expect(text).toBe("databasen tog inte emot en ändring (unsupported Unicode escape sequence)");
    expect(text).not.toContain("hemligt");
    expect(unexpectedErrorText(new Error("x".repeat(1000))).length).toBeLessThan(310);
  });
});

describe("read_file on a Word file", () => {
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

  it("an attached .docx is read as text, and the run finishes", async () => {
    await upload("bifogat/x/plan.docx", makeDocx(p("Botplan", "Rubrik1") + p("CEO leder teamet.")));
    const bot = await martin.createBot(t, { selfCheck: "off" });
    t.script.push({ toolCalls: [{ name: "read_file", args: { path: "/workspace/bifogat/x/plan.docx" } }] }, { text: "Planen är läst." });
    const res = await martin.post(`/bots/${bot.id}/messages`, { text: "Här är en fil.", files: ["bifogat/x/plan.docx"] });
    expect(res.status).toBe(201);
    const run = await martin.waitForRun(res.body.runId);
    expect(run.status).toBe("completed");
    const [read] = toolResults(t.script.requests[1]!);
    expect(read).toContain("# Botplan\nCEO leder teamet.");
    expect(read).not.toContain("PK");
  });

  it("a binary file is refused in words instead of read as noise, and the run finishes", async () => {
    // What used to fail the whole run: bytes with NUL in them, read as text and stored with the run.
    await upload("gammal.doc", Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0]), Buffer.from("text i en gammal fil")]));
    await upload("trasig.docx", Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0, 1, 2, 3]));
    const bot = await martin.createBot(t, { selfCheck: "off" });
    t.script.push(
      { toolCalls: [{ name: "read_file", args: { path: "gammal.doc" } }] },
      { toolCalls: [{ name: "read_file", args: { path: "trasig.docx" } }] },
      { text: "Jag kunde inte läsa filerna." },
    );
    const run = await martin.waitForRun((await martin.send(bot.id, "Läs")).runId!);
    expect(run.status).toBe("completed");
    const [old, broken] = toolResults(t.script.requests[2]!);
    expect(old).toContain("är ingen textfil");
    expect(old).toContain("spara filen som .docx");
    expect(broken).toContain("går inte att läsa som en Word-fil");
  });
});
