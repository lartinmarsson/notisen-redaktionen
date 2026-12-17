import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildSystemPrompt } from "../src/engine/prompt.js";
import { normalizeKey, parseCsv, sourceCountAnswer, sourceCountQuestion, tableAppendTool, tableReadTool, workFilesLine } from "../src/gateway/tools/table.js";
import { workspaceRoot } from "../src/gateway/tools/workspace.js";
import type { ToolContext } from "../src/gateway/types.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/** Plan step R4: the work file (table_append, table_read) and the prompt's line about it. */

let dataDir: string;
let root: string;
const OWNER = "owner-r4";
const ctx = (maxTotalBytes = 10 * 1024 * 1024) =>
  ({ app: { config: { dataDir, workspace: { maxTotalBytes, uploadMaxBytes: 1024 } } }, ownerId: OWNER }) as unknown as ToolContext;

const append = async (args: Record<string, unknown>, c = ctx()) => (await tableAppendTool.execute(tableAppendTool.schema.parse(args), c)) as string;
const read = async (args: Record<string, unknown>) => (await tableReadTool.execute(tableReadTool.schema.parse(args), ctx())) as string;
const raw = (f: string) => readFile(path.join(root, f), "utf8");

beforeAll(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "r4-"));
  root = workspaceRoot(dataDir, OWNER);
});
afterAll(() => rm(dataDir, { recursive: true, force: true }));
beforeEach(async () => {
  await rm(root, { recursive: true, force: true });
  await mkdir(root, { recursive: true });
});

describe("table_append", () => {
  it("a new file needs columns; källa is added; a BOM and CRLF so Excel opens å/ä/ö", async () => {
    await expect(append({ fil: "bolag.csv", rader: [{ namn: "A" }] })).rejects.toThrow(/Filen är ny: ange kolumner/);
    const out = await append({
      fil: "bolag.csv",
      kolumner: ["namn", "orgnr"],
      rader: [{ namn: "Ängelholms Bygg AB", orgnr: "556677-8899", källa: "https://a.se" }],
    });
    expect(out).toBe(
      "Skapade /workspace/bolag.csv med kolumnerna namn, orgnr, källa. Lade till 1 rader (0 dubbletter hoppades över). Filen har nu 1 rader.",
    );
    const text = await raw("bolag.csv");
    expect(text.charCodeAt(0)).toBe(0xfeff);
    expect(text).toBe("\uFEFFnamn,orgnr,källa\r\nÄngelholms Bygg AB,556677-8899,https://a.se\r\n");
  });

  it("de-duplicates on the first column (company form and case ignored), also within one call", async () => {
    await append({ fil: "bolag.csv", kolumner: ["namn", "telefon"], rader: [{ namn: "Ängelholms Bygg AB", källa: "https://a.se" }] });
    const out = await append({
      fil: "bolag.csv",
      rader: [
        { namn: "ängelholms bygg", källa: "https://b.se" },
        { namn: "Ängelholms  Bygg Aktiebolag", källa: "https://c.se" },
        { namn: "Kullabygdens Måleri HB", telefon: 431123456, källa: "https://d.se" },
        { namn: "kullabygdens måleri", källa: "https://e.se" },
      ],
    });
    expect(out).toBe("Lade till 1 rader (3 dubbletter hoppades över). Filen har nu 2 rader.");
    expect(normalizeKey("Foo AB (publ)")).toBe("foo");
    expect(normalizeKey("556677-8899")).toBe(normalizeKey("5566778899"));
    const [, ...rows] = parseCsv(await raw("bolag.csv"));
    expect(rows).toEqual([
      ["Ängelholms Bygg AB", "", "https://a.se"],
      ["Kullabygdens Måleri HB", "431123456", "https://d.se"],
    ]);
  });

  it("an explicit key column; an unknown key column is refused", async () => {
    await append({ fil: "p.csv", kolumner: ["namn", "orgnr"], nyckel: "orgnr", rader: [{ namn: "A", orgnr: "556677-8899", källa: "x" }] });
    const out = await append({ fil: "p.csv", nyckel: "orgnr", rader: [{ namn: "A (annat namn)", orgnr: "5566778899", källa: "y" }, { namn: "A", orgnr: "1", källa: "z" }] });
    expect(out).toBe("Lade till 1 rader (1 dubbletter hoppades över). Filen har nu 2 rader.");
    await expect(append({ fil: "p.csv", nyckel: "webb", rader: [{ namn: "B" }] })).rejects.toThrow(/Kolumnen webb finns inte/);
  });

  it("rows without a source are kept but counted; unknown columns are reported", async () => {
    const out = await append({
      fil: "bolag.csv",
      kolumner: ["namn"],
      rader: [{ namn: "A", källa: "https://a.se" }, { namn: "B" }, { namn: "C", källa: "  ", webb: "c.se" }],
    });
    expect(out).toContain("Lade till 3 rader (0 dubbletter hoppades över). Filen har nu 3 rader.");
    expect(out).toContain("2 av raderna saknar källa");
    expect(out).toContain("Okända kolumner hoppades över: webb.");
    // Columns named in kolumner on an existing file are added; old rows get an empty cell.
    const more = await append({ fil: "bolag.csv", kolumner: ["namn", "webb"], rader: [{ namn: "D", webb: "d.se", källa: "https://d.se" }] });
    expect(more).toContain("Nya kolumner: webb.");
    const [header, ...rows] = parseCsv(await raw("bolag.csv"));
    expect(header).toEqual(["namn", "källa", "webb"]);
    expect(rows.at(-1)).toEqual(["D", "https://d.se", "d.se"]);
  });

  it("quotes commas, quotes and line breaks, and reads them back", async () => {
    const tricky = { namn: 'Bygg, Måleri & "Snickeri"', beskrivning: "rad ett\nrad två", källa: "https://x.se/?a=1,2" };
    await append({ fil: "q.csv", kolumner: ["namn", "beskrivning"], rader: [tricky] });
    const text = await raw("q.csv");
    expect(text).toContain('"Bygg, Måleri & ""Snickeri""","rad ett\nrad två","https://x.se/?a=1,2"');
    expect(parseCsv(text)[1]).toEqual([tricky.namn, tricky.beskrivning, tricky.källa]);
    // A second append keeps the row intact.
    await append({ fil: "q.csv", rader: [{ namn: "Annat", källa: "y" }] });
    expect(parseCsv(await raw("q.csv"))).toHaveLength(3);
  });

  it("a semicolon file keeps its delimiter", async () => {
    await writeFile(path.join(root, "excel.csv"), "namn;källa\r\nA;x\r\n");
    await append({ fil: "excel.csv", rader: [{ namn: "B", källa: "y" }] });
    expect(await raw("excel.csv")).toBe("\uFEFFnamn;källa\r\nA;x\r\nB;y\r\n");
  });

  it("refuses paths outside the workspace and files that are not .csv; at most 200 rows per call; the quota holds", async () => {
    await expect(append({ fil: "../annan/bolag.csv", kolumner: ["namn"], rader: [{ namn: "A" }] })).rejects.toThrow(/utanför arbetsytan/);
    await expect(append({ fil: "/etc/bolag.csv", kolumner: ["namn"], rader: [{ namn: "A" }] })).rejects.toThrow(/utanför arbetsytan/);
    await expect(append({ fil: "bolag.txt", kolumner: ["namn"], rader: [{ namn: "A" }] })).rejects.toThrow(/\.csv-fil/);
    expect(() => tableAppendTool.schema.parse({ fil: "a.csv", kolumner: ["namn"], rader: Array.from({ length: 201 }, (_, i) => ({ namn: `${i}` })) })).toThrow();
    await expect(append({ fil: "a.csv", kolumner: ["namn"], rader: [{ namn: "x".repeat(200) }] }, ctx(100))).rejects.toThrow(/Arbetsytan är full/);
  });
});

describe("table_read", () => {
  it("returns header and rows as a markdown table with the total, and pages", async () => {
    const rader = Array.from({ length: 30 }, (_, i) => ({ namn: `Bolag ${i + 1}`, ort: i === 0 ? "Ängelholm | centrum" : "Ängelholm", källa: `https://k.se/${i + 1}` }));
    await append({ fil: "mapp/bolag.csv", kolumner: ["namn", "ort"], rader });
    const all = await read({ fil: "mapp/bolag.csv" });
    expect(all.split("\n")[0]).toBe("/workspace/mapp/bolag.csv: 30 rader, kolumner: namn, ort, källa. Visar rad 1–30.");
    expect(all).toContain("| # | namn | ort | källa |");
    expect(all).toContain("| 1 | Bolag 1 | Ängelholm \\| centrum | https://k.se/1 |");
    const page = await read({ fil: "mapp/bolag.csv", från: 11, antal: 10 });
    expect(page.split("\n")[0]).toBe("/workspace/mapp/bolag.csv: 30 rader, kolumner: namn, ort, källa. Visar rad 11–20. Läs vidare med från: 21.");
    expect(page).toContain("| 11 | Bolag 11 |");
    expect(page).not.toContain("| 21 |");
    expect(await read({ fil: "mapp/bolag.csv", från: 31 })).toContain("Det finns inga rader från rad 31.");
    await expect(read({ fil: "saknas.csv" })).rejects.toThrow(/finns inte/);
    await expect(read({ fil: "../x.csv" })).rejects.toThrow(/utanför arbetsytan/);
  });
});

describe("the prompt's line about work files", () => {
  it("lists recent CSV files with rows and columns, newest first, at most five; older than 7 days are left out", async () => {
    const now = new Date();
    await append({ fil: "bolag.csv", kolumner: ["namn", "orgnr", "telefon", "webbplats"], rader: [{ namn: "A", källa: "x" }, { namn: "B", källa: "y" }] });
    await writeFile(path.join(root, "gammal.csv"), "a,b\r\n1,2\r\n");
    const old = new Date(now.getTime() - 8 * 86_400_000);
    await utimes(path.join(root, "gammal.csv"), old, old);
    await writeFile(path.join(root, "anteckning.txt"), "inte en tabell");
    const line = await workFilesLine(dataDir, OWNER, undefined, now);
    expect(line).toMatch(/^Arbetsfiler: bolag\.csv \(2 rader: namn, orgnr, telefon, webbplats, källa\), ändrad i dag \d\d:\d\d\.$/);
    for (let i = 0; i < 6; i++) await writeFile(path.join(root, `f${i}.csv`), "x\r\n1\r\n");
    expect((await workFilesLine(dataDir, OWNER, undefined, now))!.split("; ")).toHaveLength(5);
  });

  it("is worked out once per run, so the prompt stays the same through the run", async () => {
    await append({ fil: "bolag.csv", kolumner: ["namn"], rader: [{ namn: "A", källa: "x" }] });
    const first = await workFilesLine(dataDir, OWNER, "run-1");
    await append({ fil: "bolag.csv", rader: [{ namn: "B", källa: "y" }] });
    expect(await workFilesLine(dataDir, OWNER, "run-1")).toBe(first);
    expect(await workFilesLine(dataDir, OWNER, "run-2")).toContain("bolag.csv (2 rader");
    await rm(root, { recursive: true, force: true });
    expect(await workFilesLine(dataDir, OWNER, "run-3")).toBeNull();
  });

  it("stands in the prompt's changing tail, after the date and the memory, never in the stable start", () => {
    const line = "Arbetsfiler: bolag.csv (47 rader: namn, orgnr, källa), ändrad i dag 14:02.";
    const base = {
      bot: { name: "Anka", label: null, area: null, instructions: null, isPrimary: false, browserEnabled: false } as never,
      owner: { name: "Martin" } as never,
      notes: [],
      now: new Date(),
    };
    const sys = buildSystemPrompt({ ...base, workFiles: line });
    const without = buildSystemPrompt(base);
    expect(sys).toContain(line);
    expect(sys.indexOf(line)).toBeGreaterThan(sys.indexOf("I dag är det"));
    expect(sys.indexOf(line)).toBeGreaterThan(sys.indexOf("Ditt eget minne:"));
    // Everything before the date is the same with and without the line (the cached prefix).
    const prefix = (s: string) => s.slice(0, s.indexOf("I dag är det"));
    expect(prefix(sys)).toBe(prefix(without));
    expect(prefix(sys)).toContain("spara dem löpande med table_append");
    // Hidden when a colleague's bot asks.
    const crossOwner = buildSystemPrompt({
      ...base,
      workFiles: line,
      exchange: { kind: "ask", crossOwner: true, askerBotName: "B", askerOwnerName: "Fredrik" } as never,
    });
    expect(crossOwner).not.toContain(line);
  });
});

describe("source register inventory", () => {
  it.each(["Du har väl 80 sajter i listan att kolla från", "Hur många källor har vi i källregistret?",
    "Har du 80 olika källor på listan?", "Hur många sajter finns det i listan?"])("counts %s", text => {
    expect(sourceCountQuestion(text)).toBe(true);
  });
  it.each(["Kolla alla 80 sajter i listan", "Hur många sajter finns i listan? Sök nu.",
    "Du har väl 80 sajter i listan att kolla från, börja med dem", "Hur många jobb finns det i listan?",
    "Hur många källor har du redan kollat i dag?", "Hur många av källorna bevakas?"])("keeps %s in regular chat", text => {
    expect(sourceCountQuestion(text)).toBe(false);
  });
  it("counts unique addresses and never copies a row, owner data or a formula into the reply", async () => {
    await writeFile(path.join(root, "källregister.csv"), 'Källa;URL\n"A\nB";https://example.test\nPublicera;https://example.test/\nC;javascript:alert(1)');
    expect(await sourceCountAnswer(dataDir, OWNER)).toBe("Källregistret har 3 rader med 1 unik webbadress. Jag har bara räknat i listan.");
    expect(await sourceCountAnswer(dataDir, "other")).toContain("inget läsbart");
    await writeFile(path.join(root, "andra-kallista.csv"), "Källa,URL");
    expect(await sourceCountAnswer(dataDir, OWNER)).toContain("flera källregister");
  });
});

describe("through the gateway", () => {
  let t: TestHub;
  let martin: Client;
  beforeAll(async () => {
    t = await startHub();
    martin = await t.login("Martin");
  });
  afterAll(() => t.close());

  it("answers the actual 80-site question from the file without a model, tool loop or handoff", async () => {
    const bot = await martin.createBot(t, { name: "Nyhetsbevakare", selfCheck: "off" });
    const dir = workspaceRoot(t.hub.ctx.config.dataDir, martin.user.id);
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, "notisen-kallregister-riks-och-internationellt.csv");
    await writeFile(file, "Källa,URL\n" + Array.from({ length: 80 }, (_, i) => "Källa " + i + ",https://example.test/" + i).join("\n"));
    const extra = path.join(dir, "notisen-kallregister-varlden.csv");
    await writeFile(extra, "källa,adress\n" + Array.from({ length: 17 }, (_, i) => "Källa " + i + ",https://example.test/" + i).join("\n"));
    try {
      const before = t.script.requests.length;
      const run = await martin.waitForRun((await martin.send(bot.id, "Du har väl 80 sajter i listan att kolla från")).runId!);
      expect(run.status).toBe("completed");
      expect(t.script.requests).toHaveLength(before);
      expect((await martin.get("/runs/" + run.id)).body.toolCalls).toEqual([]);
      const { messages } = (await martin.get("/bots/" + bot.id + "/messages")).body;
      expect(messages.at(-1).text).toContain("80 rader med 80 unika webbadresser");
      expect(messages.at(-1).text).toContain("världslistan har 17 rader");
      expect(messages.at(-1).text).not.toContain("97");
    } finally {
      await rm(file, { force: true });
      await rm(extra, { force: true });
    }
  });

  it("table_append runs without approval and table_read reads it back in the same run", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    t.script.push(
      { toolCalls: [{ name: "table_append", args: { fil: "r4-bolag.csv", kolumner: ["namn"], rader: [{ namn: "A", källa: "https://a.se" }] } }] },
      { toolCalls: [{ name: "table_read", args: { fil: "r4-bolag.csv" } }] },
      { text: "Klart." },
    );
    const run = await martin.waitForRun((await martin.send(bot.id, "Samla bolag")).runId!, ["completed", "failed", "stopped"], 20_000);
    expect(run.status).toBe("completed");
    const calls = (await martin.get(`/runs/${run.id}`)).body.toolCalls as { tool: string; outcome: string; approvalId: string | null }[];
    expect(calls.map((c) => [c.tool, c.outcome, c.approvalId])).toEqual([
      ["table_append", "ok", null],
      ["table_read", "ok", null],
    ]);
    const last = t.script.requests.at(-1)!;
    const toolTexts = last.filter((m) => m.role === "tool").map((m) => String(m.content));
    expect(toolTexts.some((c) => c.includes("Lade till 1 rader"))).toBe(true);
    expect(toolTexts.some((c) => c.includes("| 1 | A | https://a.se |"))).toBe(true);
    await rm(path.join(workspaceRoot(t.hub.ctx.config.dataDir, t.users.Martin!.id), "r4-bolag.csv"), { force: true });
  });
});
