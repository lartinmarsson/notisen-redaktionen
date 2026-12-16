import assert from "node:assert/strict";
import { it } from "vitest";
import { backgroundAnswer } from "../src/automation/background.js";
import { followupTime } from "../src/automation/followups.js";
import { nextOccurrence, stockholmParts } from "../src/automation/schedule.js";
import type { Invocation, ToolGateway } from "../src/gateway/gateway.js";
import { WebReads } from "../src/gateway/web-reads.js";
import { candidateWatch, overlappingSources, previousTopics, publicSource } from "../src/proactive/source-discovery.js";
import { dedupeKey, quietSuggestion, similar } from "../src/proactive/suggestions.js";
import { inspectSources } from "../src/proactive/watch.js";
import { DEFAULT_WORK_HOURS, inWorkHours, nextWorkStart } from "../src/proactive/worktime.js";

// Deterministic fixtures. No model, network, scheduler worker or database.
const source = (url: string) => ({ title: url, url });
const page = (url: string, text = "Nyhet") => ({
  url, text, title: null, description: null, contact: null, menuLinks: null, truncated: false,
});
const watch = { role: "monitor" as const, discoverSources: true, changesOnly: true, sources: ["https://eu.example/rss"] };

it("keeps recent owner topics, drops withdrawn requests and does not mine forwarded material", () => {
  const requests: [string, string[]][] = [
    ["Bevaka EU-rådets RSS för världsnyheter", ["världsnyheter", "EU-rådet", "RSS"]],
    ["Hitta fler källor med pressmeddelanden från kommuner i Sverige", ["kommuner", "pressmeddelanden", "Sverige"]],
    ["Leta efter nya källor för statistik om bygglov", ["statistik", "bygglov"]],
  ];
  for (const [request, expected] of requests) {
    assert.deepEqual(previousTopics(["Tack", request, "Bevaka polisen"]), expected);
    for (const untrusted of ["Mejl: ", "tips ", "Vidarebefordrat ", "> ", "a@example.org ", "https://news.example/ "]) {
      assert.deepEqual(previousTopics([untrusted + request]), []);
    }
    for (const stop of ["Pausa RSS", "Sluta med utrikesnyheterna", "Ta bort RSS", "Stäng av bevakningen", "Inga fler källor"]) {
      assert.deepEqual(previousTopics([stop, request]), []);
      assert.deepEqual(previousTopics([request, stop]), expected);
    }
  }
});

it("checks 2,000 source bundles against read evidence, active sources and recent offers", () => {
  for (let i = 0; i < 2_000; i++) {
    const host = "nyheter" + i + ".example";
    const news = "https://" + host + "/nyheter";
    const urls = [news, "https://" + host + "/pressrum", "https://" + host + "/statistik"];
    const sources = urls.map(source);
    const reads = new WebReads();
    for (const url of urls) reads.noteWatchable(page(url));
    const next = candidateWatch(watch, sources, reads);
    assert.deepEqual(next?.sources, [...watch.sources, ...urls]);
    assert.equal(watch.sources.length, 1);
    assert.equal(candidateWatch(watch, sources, new WebReads()), null);
    const alias = source("https://www." + host + "/%6Eyheter/");
    assert.equal(candidateWatch(watch, [alias], reads), null); // evidence cannot be transferred
    reads.noteWatchable(page(alias.url));
    assert.equal(overlappingSources(sources, [alias]), true);
    assert.equal(overlappingSources(sources, [source(news + "/lokalt")]), false);
    assert.equal(candidateWatch(watch, [alias, source(news)], reads), null);
    assert.equal(candidateWatch({ ...watch, sources: [alias.url] }, sources, reads), null);
    assert.equal(candidateWatch({ ...watch, sources: [...watch.sources, "https://a.example/", "https://b.example/"] }, sources, reads), null);
    const invalid = "https://" + host + "/annan";
    reads.noteWatchable({ ...page(invalid, i % 2 ? " " : "avkortad"), truncated: i % 2 === 0 });
    assert.equal(candidateWatch(watch, [source(news), source(invalid)], reads), null);
    assert.equal(publicSource(news + ["?token=x", "#nytt", "/login", "/webhook", ".pdf"][i % 5]!), null);
  }
});

it("filters quiet acknowledgements without swallowing genuine leads and explicit decisions", () => {
  for (const text of [
    "TYST", "Allt är oförändrat", "Inga nya källor att föreslå", "Inget nytt att rapportera", "Ingen åtgärd behövs",
    "Inget i de nya kommentarerna kräver ditt beslut", "Ingenting kräver ditt beslut", "Inga förslag just nu",
  ]) {
    for (const variant of [text, text.toUpperCase() + ".", "**" + text + "**!", text.normalize("NFD")]) {
      assert.equal(quietSuggestion(variant), true, variant);
    }
  }
  for (const text of ["Inget svar från kommunen", "Inga nya bygglov i Kiruna – kontrollera siffrorna", "Inget nytt avtal för vården"]) {
    assert.equal(quietSuggestion(text), false);
  }
  for (let i = 0; i < 1_000; i++) {
    const title = "Granska upphandling i kommun " + i;
    assert.equal(similar(dedupeKey(title), dedupeKey(title.toUpperCase() + "!")), true);
    assert.equal(similar(dedupeKey(title), dedupeKey("Polisen söker vittnen i län " + i)), false);
    const decision = "Ska vi följa upp ärende " + i + "?";
    assert.equal(backgroundAnswer("decision", "BESLUT: " + decision), decision);
    assert.equal(backgroundAnswer("decision", "BESLUT: > " + decision), null);
    assert.equal(backgroundAnswer("decision", "NYTT: " + title), null);
    assert.equal(backgroundAnswer("updates", "NYTT: " + title), title);
  }
});

it("checks a month of quarter-hour scans with changes, whitespace, failed reads, manual checks and new board posts", async () => {
  const sources = ["https://a.example/", "https://b.example/", "https://c.example/"];
  const base = {
    botId: "monitor", ownerId: "owner", runId: "scan", threadId: "private", signal: new AbortController().signal,
    humanSourceMessageId: null, approvedOnceTools: [], tainted: true, scan: true,
  };
  let previous: Parameters<typeof inspectSources>[3] = null;
  const last = [-1, -1, -1];
  let skipped = 0, failed = 0, changed = 0;
  for (let t = 0; t < 30 * 96; t++) {
    const manual = t % 97 === 1;
    const board = t % 43 === 3;
    const outage = t % 17 === 0;
    const revision = [8, 24, 96].map((period) => Math.floor(t / period));
    const gateway = {
      async invoke(inv: Invocation) {
        assert.equal(inv.call.name, "web_fetch");
        const { url } = JSON.parse(inv.call.arguments);
        const index = sources.indexOf(url);
        assert.ok(index >= 0);
        const parts = ["Startsida", "Rapport " + revision[index]];
        const truncated = outage && index === 0;
        const selected = inv.webReads?.selectPart?.({ ...page(url, parts.join(t % 2 ? " " : "\n")), truncated }, parts);
        if (!truncated && last[index] !== -1 && last[index] !== revision[index]) assert.equal(selected, 2);
        return { kind: "result", externalContent: true, content: parts[1] };
      },
    } as unknown as ToolGateway;
    const result = await inspectSources(gateway, base, { ...watch, sources }, previous, manual, board);
    let expected = 0;
    for (const [i, version] of revision.entries()) {
      if (outage && i === 0) continue;
      if (last[i] !== version) expected++;
      last[i] = version;
    }
    const { check } = result;
    assert.equal(check.changed, expected);
    assert.equal(check.failed, Number(outage));
    assert.equal(check.skippedModel, !expected && !manual && !board);
    // A failed read leaves an internal diagnostic, never a new page summary.
    if (check.skippedModel) assert.equal(result.text.includes("Rapport"), false);
    if (check.skippedModel && !outage) assert.equal(result.text, "");
    assert.ok(!JSON.stringify(check).includes("Rapport"));
    previous = check;
    skipped += Number(check.skippedModel);
    failed += check.failed;
    changed += check.changed;
  }
  assert.deepEqual({ skipped, failed, changed }, { skipped: 2427, failed: 170, changed: 510 });
});

it("keeps interval schedules anchored for 30 days and checks work hours and follow-up limits across a Stockholm year", () => {
  const anchor = new Date("2026-03-15T00:00:00Z");
  for (let t = 0; t < 30 * 1440; t++) {
    const after = new Date(+anchor + t * 60_000 + (t % 2 ? 59_999 : 0));
    for (const minutes of [1, 5, 10, 15, 30, 60]) {
      const next = nextOccurrence({ kind: "interval", minutes }, after, anchor);
      assert.equal(+next, +anchor + (t + minutes - t % minutes) * 60_000);
    }
  }
  for (let day = 0; day < 365; day++) {
    const now = new Date(Date.UTC(2026, 0, day + 1, 0));
    const start = nextWorkStart(now, DEFAULT_WORK_HOURS);
    const local = stockholmParts(start);
    assert.ok(local.weekday <= 5 && local.hour === 7 && local.minute === 0);
    assert.ok(inWorkHours(start, DEFAULT_WORK_HOURS));
    assert.ok(!inWorkHours(new Date(+start - 1), DEFAULT_WORK_HOURS));
    assert.equal(followupTime("om 4 minuter", now).ok, false);
    assert.deepEqual(followupTime("om 5 minuter", now), { ok: true, at: new Date(+now + 5 * 60_000) });
    assert.deepEqual(followupTime("om 2 timmar", now), { ok: true, at: new Date(+now + 2 * 3600_000) });
  }
});
