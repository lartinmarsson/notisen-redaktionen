import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { formatNews, formatPlaces, formatWebHits } from "../src/gateway/tools/web-search.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

const KEY = "hemlig-testnyckel-123";

let t: TestHub;
let martin: Client;
let fake: http.Server;
let base: string;
/** What the fake search service received, and what it answers next (per path). */
const seen: { path: string; key: string | undefined; body: Record<string, unknown> }[] = [];
let answer: { status: number; body: unknown } | null = null;
let pages = 0;

beforeAll(async () => {
  fake = http.createServer((req, res) => {
    if (req.method === "GET") {
      pages++;
      res.writeHead(200, { "content-type": "text/html" }).end("<html><title>Salong Saxen</title><body>Kontakt: info@saxen.example</body></html>");
      return;
    }
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      seen.push({ path: req.url ?? "", key: req.headers["x-api-key"] as string | undefined, body: JSON.parse(raw || "{}") });
      const a =
        answer ??
        (req.url === "/news"
          ? {
              status: 200,
              body: {
                news: [{ title: "Brand i centrum", link: `${base}/brand`, snippet: "Räddningstjänsten larmades.", date: "2 timmar sedan", source: "Lokaltidningen" }],
              },
            }
          : req.url === "/places"
          ? {
              status: 200,
              body: {
                places: [
                  { position: 1, title: "Salong Saxen", address: "Storgatan 1, 262 31 Ängelholm", category: "Frisör", phoneNumber: "0431-123 45", website: `${base}/saxen` },
                  { position: 2, title: "Klipp & Kamm", address: "Järnvägsgatan 4, Ängelholm", type: "Frisersalong" },
                ],
              },
            }
          : {
              status: 200,
              body: {
                organic: [
                  { position: 1, title: "Frisörer i Ängelholm", link: `${base}/lista`, snippet: "Alla   frisörer\ni kommunen." },
                  { position: 2, title: "Utan länk" },
                ],
              },
            });
      res.writeHead(a.status, { "content-type": "application/json" }).end(JSON.stringify(a.body));
    });
  });
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
  t = await startHub({ config: { searchApiKey: KEY, searchApiUrl: base } });
  martin = await t.login("Martin");
});
afterAll(async () => {
  await t.close();
  fake.closeAllConnections();
  fake.close();
});
beforeEach(() => {
  t.script.reset();
  seen.length = 0;
  pages = 0;
  answer = null;
});

/** Runs one web_search call and returns the run's detail and what the model was given back. */
async function searchOnce(botId: string, args: Record<string, unknown>) {
  t.script.push({ toolCalls: [{ name: "web_search", args }] }, { text: "Klart." });
  const { runId } = await martin.send(botId, "Sök");
  const run = await martin.waitForRun(runId!);
  const detail = (await martin.get(`/runs/${runId}`)).body;
  // The latest tool result (earlier runs in the thread leave their own traces in the history).
  const result = [...t.script.requests.at(-1)!].reverse().find((m) => m.role === "tool")?.content ?? "";
  return { run, detail, result: result as string };
}

describe("web_search", () => {
  it("can request short results then expand them in the same run without another search", async () => {
    const bot = await martin.createBot(t);
    const args = { query: "frisörer", typ: "företag" };
    t.script.push({ toolCalls: [{ name: "web_search", args: { ...args, antal: 1 } }] },
      { toolCalls: [{ name: "web_search", args }] }, { text: "Klar." });
    await martin.waitForRun((await martin.send(bot.id, "Hitta salonger")).runId!, ["completed"]);
    const results = t.script.requests.at(-1)!.filter((m) => m.role === "tool").map((m) => m.content);
    expect(results[0]).toContain("Visar 1 av 2");
    expect(results[0]).not.toContain("Klipp & Kamm");
    expect(results[1]).toContain("Klipp & Kamm");
    expect(seen).toHaveLength(1);
  });

  it("shares identical public reads only inside one run, keeps the audit trail and avoids an extra model for contacts", async () => {
    const bot = await martin.createBot(t);
    const find = { name: "web_search", args: { query: "Saxen" } };
    const contact = { name: "web_fetch", args: { url: `${base}/lista`, fraga: "kontakt" } };
    t.script.push(
      { toolCalls: [find, find] },
      { toolCalls: [contact, contact] },
      { toolCalls: [{ name: "web_fetch", args: { url: contact.args.url, del: 1 } }, find] },
      { text: "Klart." },
    );
    const { runId } = await martin.send(bot.id, "Hitta Saxens kontaktuppgifter.");
    await martin.waitForRun(runId!, ["completed"]);
    expect(t.script.requests).toHaveLength(4);
    const results = t.script.requests.at(-1)!.filter((m) => m.role === "tool").map((m) => m.content);
    expect(results).toHaveLength(6);
    expect(results[2]).toContain("Källa: " + contact.args.url);
    expect(results[2]).toContain("info@saxen.example");
    expect(results[3]).toBe(results[2]);
    expect(results[4]).toContain("Adress: ");
    expect((await martin.get(`/runs/${runId}`)).body.toolCalls).toHaveLength(6);
    expect(seen).toHaveLength(1);
    expect(pages).toBe(1);
    t.script.push(
      { toolCalls: [find] },
      { toolCalls: [contact] },
      { toolCalls: [find, contact].map((c) => ({ name: c.name, args: { ...c.args, uppdatera: true } })) },
      { text: "Klart." },
    );
    const again = await martin.send(bot.id, "Kontrollera igen.");
    await martin.waitForRun(again.runId!, ["completed"]);
    expect(seen).toHaveLength(3);
    expect(pages).toBe(3);
  });

  it("searches the web: the key goes in the header, Swedish results, hits come back as wrapped data with their links", async () => {
    const bot = await martin.createBot(t);
    const { run, detail, result } = await searchOnce(bot.id, { query: "frisör Ängelholm" });
    expect(run.status).toBe("completed");
    expect(detail.toolCalls.map((c: { tool: string; outcome: string }) => `${c.tool}:${c.outcome}`)).toEqual(["web_search:ok"]);
    expect(seen).toEqual([{ path: "/search", key: KEY, body: { q: "frisör Ängelholm", gl: "se", hl: "sv", page: 1 } }]);
    expect(result).toContain('<verktygsresultat verktyg="web_search">');
    expect(result).toContain("Sökning: frisör Ängelholm (webb, sida 1)");
    expect(result).toContain(`1. Frisörer i Ängelholm\n   ${base}/lista\n   Alla frisörer i kommunen.`);
    // A hit without an address is left out.
    expect(result).not.toContain("Utan länk");
    // The key never reaches the model or the stored tool call.
    expect(JSON.stringify(t.script.requests)).not.toContain(KEY);
    expect(JSON.stringify(detail)).not.toContain(KEY);
  });

  it('typ "företag" asks for local businesses and gives name, category, address, phone and website', async () => {
    const bot = await martin.createBot(t);
    const { result } = await searchOnce(bot.id, { query: "frisör Ängelholm", typ: "företag", sida: 2 });
    expect(seen[0]).toMatchObject({ path: "/places", body: { q: "frisör Ängelholm", page: 2 } });
    expect(result).toContain(`1. Salong Saxen – Frisör\n   Storgatan 1, 262 31 Ängelholm · Telefon: 0431-123 45 · Webbplats: ${base}/saxen`);
    expect(result).toContain("2. Klipp & Kamm – Frisersalong\n   Järnvägsgatan 4, Ängelholm · Webbplats: saknas");
  });

  it('typ "nyheter" asks for news with a time filter and a site, and gives source and date', async () => {
    const bot = await martin.createBot(t);
    const { result } = await searchOnce(bot.id, { query: "brand", typ: "nyheter", tid: "dygn", sajt: "polisen.se" });
    expect(seen[0]).toMatchObject({ path: "/news", body: { q: "site:polisen.se brand", tbs: "qdr:d", gl: "se", hl: "sv", page: 1 } });
    expect(result).toContain("Sökning: brand (nyheter, senaste dygn, bara polisen.se, sida 1)");
    expect(result).toContain(`1. Brand i centrum – Lokaltidningen, 2 timmar sedan\n   ${base}/brand\n   Räddningstjänsten larmades.`);
  });

  it("the time filter is not sent for local businesses", async () => {
    const bot = await martin.createBot(t);
    await searchOnce(bot.id, { query: "frisör Ängelholm", typ: "företag", tid: "vecka" });
    expect(seen[0]!.body).not.toHaveProperty("tbs");
  });

  it("a page the search found may be fetched afterwards without the leak guard asking", async () => {
    const bot = await martin.createBot(t);
    t.script.push(
      { toolCalls: [{ name: "web_search", args: { query: "frisör Ängelholm", typ: "företag" } }] },
      { toolCalls: [{ name: "web_fetch", args: { url: `${base}/saxen` } }] },
      { text: "Klart." },
    );
    const { runId } = await martin.send(bot.id, "Hitta frisörer");
    const run = await martin.waitForRun(runId!);
    expect(run.status).toBe("completed");
    const calls = (await martin.get(`/runs/${runId}`)).body.toolCalls;
    expect(calls.map((c: { tool: string; outcome: string }) => `${c.tool}:${c.outcome}`)).toEqual(["web_search:ok", "web_fetch:ok"]);
  });

  it("distinguishes bad keys and ordinary bad requests from exhausted credit and empty results", async () => {
    const bot = await martin.createBot(t);
    answer = { status: 403, body: { message: "Unauthorized.", statusCode: 403 } };
    let r = await searchOnce(bot.id, { query: "frisör" });
    expect(r.detail.toolCalls[0].outcome).toBe("error");
    expect(r.result).toContain("Söktjänsten godtog inte nyckeln");

    answer = { status: 400, body: { message: "Invalid query", statusCode: 400 } };
    r = await searchOnce(bot.id, { query: "frisör" });
    expect(r.result).toContain("Söktjänsten svarade med HTTP 400: Invalid query.");

    answer = { status: 200, body: { organic: [] } };
    r = await searchOnce(bot.id, { query: "frisör", sida: 3 });
    expect(r.detail.toolCalls[0].outcome).toBe("ok");
    expect(r.result).toContain("Inga träffar på den här sidan.");
  });

  it("without a search key the tool is not offered and the bot's tool list says why", async () => {
    const bot = await martin.createBot(t);
    const config = t.hub.ctx.config as { searchApiKey: string | null };
    config.searchApiKey = null;
    try {
      t.script.push({ text: "Hej." });
      await martin.waitForRun((await martin.send(bot.id, "Hej")).runId!);
      expect(t.script.lastTools()).not.toContain("web_search");
      const tools = (await martin.get(`/bots/${bot.id}/tools`)).body.tools as { name: string; offered: boolean; unavailableReason: string | null }[];
      expect(tools.find((x) => x.name === "web_search")).toMatchObject({ offered: false, unavailableReason: expect.stringMatching(/Sökning är inte inställd/) });
    } finally {
      config.searchApiKey = KEY;
    }
    t.script.push({ text: "Hej." });
    await martin.waitForRun((await martin.send(bot.id, "Hej igen")).runId!);
    expect(t.script.lastTools()).toContain("web_search");
  });

  it("hides only the exhausted search tool across bots and leaves direct source reads available", async () => {
    const bot = await martin.createBot(t);
    const other = await martin.createBot(t);
    answer = { status: 400, body: { message: "Not enough credits", statusCode: 400 } };
    const r = await searchOnce(bot.id, { query: "nyheter" });
    expect(r.result).toContain("krediter är slut");
    expect(r.detail.toolCalls[0].outcome).toBe("error");
    expect(t.script.lastTools()).not.toContain("web_search");
    const tools = (await martin.get(`/bots/${other.id}/tools`)).body.tools;
    expect(tools).toContainEqual(expect.objectContaining({
      name: "web_search", offered: false, unavailableReason: expect.stringContaining("krediter är slut"),
    }));
    t.script.push({ toolCalls: [{ name: "web_fetch", args: { url: base + "/lista" } }] }, { text: "Läst." });
    await martin.waitForRun((await martin.send(other.id, "Läs sidan")).runId!, ["completed"]);
    expect(pages).toBe(1);
    expect(seen).toHaveLength(1);
  });
});

describe("web_search: formatting", () => {
  it("tolerates missing and odd fields", () => {
    expect(formatWebHits({})).toEqual([]);
    expect(formatWebHits({ organic: "x" })).toEqual([]);
    expect(formatWebHits({ organic: [null, { link: "https://a.example" }] })).toEqual(["1. https://a.example\n   https://a.example"]);
    expect(formatPlaces({ places: [{ title: " ", website: "https://b.example" }, { title: "Bageriet" }] })).toEqual(["2. Bageriet\n   Webbplats: saknas"]);
    expect(formatNews({ news: [{ link: "https://c.example", title: "Rubrik" }] })).toEqual(["1. Rubrik\n   https://c.example"]);
    expect(formatWebHits({ organic: [{ link: "https://d.example", title: "T", date: "3 dec. 2026" }] })).toEqual(["1. T\n   https://d.example (3 dec. 2026)"]);
  });
});
