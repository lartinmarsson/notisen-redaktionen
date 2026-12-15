import { describe, expect, it, vi } from "vitest";
import { HOUSING_SOURCE, housingEvidence, housingSelection } from "../src/gateway/tools/scb-housing.js";
import { RecentReads } from "../src/gateway/web-reads.js";
import { startHub } from "./support/harness.js";

const query = "https://www.statistikdatabasen.scb.se/api/v2/tables/TAB4193/data?valuecodes%5BRegion%5D=0330&valuecodes%5BTid%5D=2022,2023,2024,2025&outputformat=csv";
const axis = (index: Record<string, number>, label = {}) => ({ category: { index, label } });
const dataset = {
  label: "Antal lägenheter i nybyggda hus",
  id: ["Region", "Hustyp", "Upplatelseform", "ContentsCode", "Tid"],
  size: [2, 2, 3, 1, 2],
  dimension: {
    Region: axis({ "00": 0, "0330": 1 }, { "00": "Riket", "0330": "Knivsta" }),
    Hustyp: axis({ FLERBO: 0, SMÅHUS: 1 }),
    Upplatelseform: axis({ "1": 0, "2": 1, "3": 2 }),
    ContentsCode: axis({ "0000005O": 0 }),
    Tid: axis({ "2025": 0, "2024": 1 }),
  },
  value: [...Array(12).fill(99), 1, 2, 3, 4, 5, 6, 7, 8, 0, 10, null, 12],
  note: ["Korrigering av tidigare uppgifter."],
  extension: { px: { tableid: "TAB4193" } },
};
const body = JSON.stringify(dataset);

describe("SCB public housing table", () => {
  it("uses codes for region, house type, tenure and year and preserves notes and missing cells", () => {
    const selection = housingSelection(query)!;
    expect(selection).toEqual({ region: "0330", years: ["2022", "2023", "2024", "2025"] });
    const text = housingEvidence(body, selection);
    expect(text).toContain("0330 Knivsta");
    expect(text).toContain("2022 | Året saknas");
    expect(text).toContain("2024 | 8, 10, 12 | 2, 4, 6");
    expect(text).toContain("2025 | 7, 0, .. | 1, 3, 5");
    expect(text).toContain(dataset.note[0]);
    expect(text).toContain(HOUSING_SOURCE);
    expect(housingEvidence(body, housingSelection("scb:TAB4193:00")!)).toContain("2024 | 99, 99, 99");
    expect(() => housingEvidence("{}", selection)).toThrow("format");
    expect(() => housingEvidence(JSON.stringify({ ...dataset, value: [] }), selection)).toThrow("format");
    expect(() => housingEvidence(body, { region: "0000", years: null })).toThrow("Regionkoden");
  });

  it("does not generalize to other URLs, filters or tables", () => {
    for (const raw of [query + "&extra=secret", query + "&lang=en", query + "&outputformat=csv",
      query + "#fragment", query.replace("0330", "free-text"), query.replace("2022", "anything"),
      query.replace(".scb.se", ".scb.se.example.test"), query.replace("TAB4193", "TAB1234"),
      "scb:TAB4193:0330?x=3", "https://statistikdatabasen.scb.se/"]) {
      expect(housingSelection(raw)).toBeNull();
    }
  });

  it("after external content reads only the fixed file, and still asks for an arbitrary query", async () => {
    const t = await startHub();
    const seen: string[] = [];
    // Stop before any network I/O. Inspect the actual source passed to the web read cache.
    const stub = vi.spyOn(RecentReads.prototype, "get").mockImplementation(async (url) => {
      seen.push(url);
      return { url, text: url === HOUSING_SOURCE ? body : "En annan källa", truncated: false };
    });
    try {
      const owner = await t.login("Martin");
      const bot = await owner.createBot(t);
      const read = (url: string) => ({ toolCalls: [{ name: "web_fetch", args: { url } }] });
      t.script.push(read("https://example.test/"), read(query), read(query + "&extra=1"));
      const runId = (await owner.send(bot.id, "Jämför nybyggen med SCB.")).runId!;
      await owner.waitForRun(runId, ["waiting_approval"]);
      expect(seen).toEqual(["https://example.test/", HOUSING_SOURCE]);
      expect(JSON.stringify(t.script.requests.at(-1))).toContain("0330 Knivsta");
      const approvals = (await owner.get("/approvals?status=pending")).body.approvals;
      expect(approvals).toHaveLength(1);
      expect(approvals[0].reason).toBe("external_content");
      expect(approvals[0].summary).toContain("&extra=1");
    } finally {
      stub.mockRestore();
      await t.close();
    }
  });
});
