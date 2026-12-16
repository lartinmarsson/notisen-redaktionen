import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { notifications, suggestions } from "../src/db/schema.js";
import { RecentReads } from "../src/gateway/web-reads.js";
import { toolCall } from "./support/connectors.js";
import { startHub } from "./support/harness.js";

it("Nyhetsbevakaren asks once about three verified sources at 08:15, then checks them quietly after acceptance", async () => {
  let now = new Date("2026-03-23T07:14:59Z"); // Monday, 08:14:59 Stockholm
  const t = await startHub({
    clock: { now: () => new Date(now) },
    config: { searchApiKey: "test-only", searchApiUrl: "https://search.example" },
  });
  const { db, scans, engine } = t.hub.ctx;
  const sources = [
    { title: "Myndighetens nyheter", url: "https://myndighet.example/nyheter" },
    { title: "EU-rådets beslut", url: "https://eu.example/beslut" },
    { title: "Statistikmyndighetens RSS", url: "https://statistik.example/rss" },
  ];
  const urls = sources.map(s => s.url);
  const fetched: string[] = [];
  // Only replace the search results and page data at the in-run read cache.
  // Real web_search yields links and web_fetch records evidence in the gateway.
  const reads = vi.spyOn(RecentReads.prototype, "get").mockImplementation(async (key) => {
    if (key.startsWith('["search",')) return sources.map(s => s.title + "\n" + s.url).join("\n\n");
    const source = sources.find(s => s.url === key);
    if (!source) throw new Error("Unexpected read: " + key);
    fetched.push(key);
    return {
      ...source, text: source.title + " · Senaste officiella besked 23 mars 2026.",
      contact: null, description: null, menuLinks: null, truncated: false,
    };
  });
  let disableScan: (() => Promise<unknown>) | undefined;
  try {
    const martin = await t.login("Martin");
    const fredrik = await t.login("Fredrik");
    const monitor = await martin.createBot(t, { name: "Nyhetsbevakaren", selfCheck: "off" });
    const peer = await martin.createBot(t, { selfCheck: "off" });
    const base = "/bots/" + monitor.id;
    const scanPath = base + "/scan";
    disableScan = () => martin.patch(scanPath, { enabled: false });
    const schedule = { kind: "weekly", days: [1, 2, 3, 4, 5, 6, 7], times: ["08:15"] };
    const sourceCriteria = "myndigheter, nyheter, EU, RSS";
    const watch = { role: "monitor", discoverSources: true, sourceCriteria, sources: [], changesOnly: false };
    const settings = await martin.patch(scanPath, { enabled: true, schedule, watch });
    expect(settings.body.scan).toMatchObject({ enabled: true, watch, schedule, nextScanAt: "2026-03-23T07:15:00.000Z" });
    const peerPath = "/bots/" + peer.id + "/scan";
    const peerBefore = (await martin.get(peerPath)).body.scan;
    const notes = () => db.select().from(notifications).where(eq(notifications.botId, monitor.id));
    const offers = () => db.select().from(suggestions).where(eq(suggestions.botId, monitor.id));
    const messages = async () => (await martin.get(base + "/messages")).body.messages;
    const tick = async (iso: string) => {
      now = new Date(iso);
      await scans.tick();
      await engine.idle();
    };
    await tick(now.toISOString());
    expect(t.script.requests).toHaveLength(0);
    expect(await notes()).toHaveLength(0);

    const search = toolCall("web_search", { query: "myndigheter nyheter EU RSS", antal: 3 });
    const propose = (items: typeof sources) => toolCall("create_suggestion", {
      title: "Nya officiella källor", why: "Daterade originalbesked om myndighetsnyheter, EU-beslut och statistik.",
      action: "Bevaka de här sidorna", sources: items, proposeSources: true,
    });
    t.script.push(
      search, propose(sources.slice(0, 1)), // search hits alone are not evidence
      ...sources.map(({ url }) => toolCall("web_fetch", { url })),
      propose(sources), { text: "Klart." },
    );
    await tick("2026-03-23T07:15:00Z");
    expect(JSON.stringify(t.script.requests[0])).toContain(sourceCriteria);
    expect(JSON.stringify(t.script.requests[2])).toContain("precis läst med web_fetch");
    expect(fetched).toEqual(urls);
    expect(t.script.remaining).toBe(0);
    expect((await martin.get(base + "/scans")).body.scans).toMatchObject([
      { status: "completed", manual: false, suggestions: 1 },
    ]);
    const [offer] = await offers();
    expect(offer).toMatchObject({ ownerId: martin.user.id, status: "open", urgent: false });
    expect(offer!.sources.map(s => s.url)).toEqual(urls);
    expect((await martin.get(scanPath)).body.scan).toMatchObject({
      watch, nextScanAt: "2026-03-24T07:15:00.000Z",
    });
    const onlyOneQuestion = async () => {
      expect(await messages()).toMatchObject([{ kind: "suggestion", senderType: "bot", suggestionId: offer!.id }]);
      expect(await notes()).toMatchObject([{
        userId: martin.user.id, kind: "suggestion", linkId: offer!.id, deliveredAt: expect.any(Date),
      }]);
    };
    await onlyOneQuestion();
    const accept = "/suggestions/" + offer!.id + "/accept";
    const turns = t.script.requests.length;
    expect((await fredrik.post(accept, {})).status).toBe(404);
    expect((await martin.post(accept, {})).body.suggestion).toMatchObject({ status: "accepted", runId: null });
    expect((await martin.post(accept, {})).status).toBe(409);
    expect(t.script.requests).toHaveLength(turns);
    expect((await martin.get(scanPath)).body.scan.watch).toEqual({ ...watch, sources: urls });
    expect((await martin.get(peerPath)).body.scan).toEqual(peerBefore);

    // The following morning: scheduled reads plus a fresh, but duplicate, finding.
    // Even a model trying to turn its empty check into a suggestion stays quiet.
    t.script.reset();
    fetched.length = 0;
    t.script.push(
      search, toolCall("web_fetch", { url: urls[0] }), propose(sources.slice(0, 1)),
      toolCall("create_suggestion", {
        title: "Inga nya källor att föreslå.", why: "Oförändrat.", action: "Fortsätt bevaka", sources,
      }),
      { text: "Inget att föreslå." },
    );
    await tick("2026-03-24T07:15:00Z");
    await tick("2026-03-24T07:15:15Z");
    expect(t.script.remaining).toBe(0);
    expect(fetched.slice(0, 3).sort()).toEqual([...urls].sort());
    expect(JSON.stringify(t.script.requests[3])).toContain("bara nya offentliga https-sidor");
    expect(JSON.stringify(t.script.requests[4])).toContain("utan en konkret ny åtgärd");
    expect((await martin.get(base + "/scans")).body.scans).toMatchObject([
      { status: "completed", manual: false, suggestions: 0 },
      { status: "completed", manual: false, suggestions: 1 },
    ]);
    expect(await offers()).toMatchObject([{ id: offer!.id, status: "accepted" }]);
    await onlyOneQuestion();
  } finally {
    reads.mockRestore();
    try { await disableScan?.(); } finally { await t.close(); }
  }
});
