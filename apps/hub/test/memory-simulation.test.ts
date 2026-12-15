import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { createDatabase, type DbOrTx } from "../src/db/client.js";
import { bots, botSections, memoryNotes } from "../src/db/schema.js";
import { notesForPrompt, noteTokens } from "../src/services/memory.js";
import { dedupeKey } from "../src/services/memory-import.js";
import { TEST_DATABASE_URL } from "./support/env.js";

// Opt-in. Use the existing throwaway Vitest DB (its global setup runs migrations).
// Each client gets temporary replicas with the real schema and indexes and no personal data.
const scale = Number(process.env.MEMORY_SIM_ROUNDS || 0);
const seed = Number(process.env.MEMORY_SIM_SEED || 20261215);
const workers = Number(process.env.MEMORY_SIM_WORKERS || 4);
const families = ["specific", "late", "shared", "private", "company", "own", "revoked", "stale", "empty", "prefix", "distractors", "linked",
  "name", "lower", "policy", "neutral"] as const;
type Family = typeof families[number];
type Row = typeof memoryNotes.$inferInsert;
type Case = { family: Family; expected: string[]; query: string; botOnly?: boolean; otherOwner?: boolean };
const names = ["Björk", "Sjö", "Hög", "Myr", "Norr", "Kust", "Lill", "Öster", "Berg", "Fors", "Löv", "Äng"];
const endings = ["hamnen", "forsen", "udden", "tjärnen", "kusten", "parken", "gärdet"];
const topics = [
  ["en artikel", "rubrik", "lokalnyhet"], ["en annons", "försäljning", "CRM"],
  ["en faktura", "budget", "bokföring"], ["ett mejl", "kontakt", "inkorg"],
  ["ett reportage", "skribent", "källor"], ["en nyhet", "publicering", "byline"],
];
const subject = (i: number) => names[i % names.length]! + endings[Math.floor(i / names.length) % endings.length]! + (i + 1);
const ratio = (x: number) => Number(x.toFixed(2));
type Sample = { family: Family; total: number; hit: number; noise: number; tokens: number; ms: number; errors: string[] };

async function simulate(db: DbOrTx, worker: number): Promise<Sample[]> {
  for (const table of ["bots", "bot_sections", "memory_notes", "messages", "runs", "message_feedback"]) {
    await db.execute(sql.raw("CREATE TEMP TABLE " + table + " (LIKE public." + table + " INCLUDING ALL) ON COMMIT DROP"));
  }
  let x = (seed + worker * 1237) >>> 0;
  const rnd = (n: number) => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x % n; };
  const id = () => randomUUID();
  const accounts = [id(), id()];
  const people = accounts.map((ownerId, a) => {
    const sections = [id(), id()];
    return Array.from({ length: 6 }, (_, index) => ({ id: id(), ownerId, sectionId: sections[index % 2]!,
      name: "Roll " + index, avatar: { kind: "initial" as const, initial: "S", color: "#222222" },
      smartMemory: true, index, sections, a }));
  });
  const all = people.flat();
  await db.insert(botSections).values(people.flatMap(group => group[0]!.sections.map((s, i) =>
    ({ id: s, ownerId: group[0]!.ownerId, name: "Sektion " + i }))));
  await db.insert(bots).values(all.map(({ index, sections, a, ...b }) => b));
  const records = new Map<string, Row>();
  const noise = new Set<string>();
  const plans = new Map<string, Case[]>();
  const now = Date.now();
  for (const b of all) {
    const add = (text: string, attrs: Partial<Row> = {}) => {
      const row: Row = { id: id(), scope: "bot", botId: b.id, ownerId: b.ownerId, text, createdBy: "auto",
        createdByBotId: b.id, createdAt: new Date(now - 90 * 86400000 - records.size), ...attrs };
      records.set(row.id!, row);
      return row.id!;
    };
    add("Bekräfta alltid fakta.", { protected: true, createdBy: "manual" });
    const [task, tool, tag] = topics[b.index]!;
    const count = [48, 96, 192, 384, 128, 256][b.index]!;
    for (let j = 0; j < count; j++) {
      const text = "För " + subject(300 + j) + " gäller " + [task, tool, tag, "använd " + tool, "skriv " + task][rnd(5)] + ".";
      noise.add(add(text, { createdAt: new Date(now - 1000 * (j + 1)) }));
    }
    const cases: Case[] = [];
    const policy = add("Alla externa länkar ska alltid ha nofollow.", { createdBy: "request" });
    for (let j = 0; j < 11; j++) add("Rapporten för område " + j + " har flyttats.", { createdBy: "manual", createdAt: new Date(now - 9000 - j) });
    // Mix identifiers and include look-alike memories of the other owner.
    for (let k = 0; k < Math.min(20, scale); k++) {
      const n = (seed % 31) + b.index * 24 + k;
      const name = subject(n);
      const town = names[(n + worker) % names.length]! + endings[Math.floor(n / names.length) % endings.length]!;
      const fact = add("Vid " + town + " har skolan flyttat.");
      const project = "Vinterspel" + n;
      const place = "Tallmyren" + n;
      const target = add("I " + name + " ligger äldreboendet intill kyrkan.");
      add("I " + name + " ligger äldreboendet intill kyrkan!");
      const query = "Skriv " + task + " om " + name;
      const section = { scope: "section" as const, botId: null, sectionId: b.sectionId };
      const company = { scope: "company" as const, botId: null };
      const local = add("För " + project + " gäller lokalen " + place + ".", section);
      const shared = add(place + " öppnar i september.", { ...company, createdByBotId: people[b.a]![((b.index + 2) % 6)]!.id });
      const contact = add("Projektkod" + n + " byter telefonnummer.", { ...company });
      const personal = add("Mitt personval" + n + " gäller arbetsveckan.", { scope: "user", botId: null });
      const invalid = "Utgången" + n;
      add(invalid, { expiresAt: new Date(now - 86400000) });
      add(invalid + " A", { archivedAt: new Date() });
      add(invalid + " B", { trashedAt: new Date() });
      add(invalid + " C", { replacedById: target });
      add(invalid + " D", { ...section, sectionId: b.sections[(b.index + 1) % 2] });
      add(invalid + " E", { botId: people[b.a]![(b.index + 1) % 6]!.id });
      const tail = "Vi behöver följa upp ett tidigare beslut och kontrollera detaljer inför mötet. " +
        "Ta hjälp av anteckningarna och ge oss ett underlag som fungerar när vi går igenom det med resten av gruppen. ";
      cases.push(
        { family: "specific", query, expected: [target] },
        { family: "late", query: tail + "Vad gäller egentligen för kommunen som jag nu ber dig granska, " + name + "?", expected: [target] },
        { family: "shared", query: project, expected: [local] },
        { family: "private", query: project + " Projektkod" + n + " personval" + n + " " + name, botOnly: true, expected: [target] },
        { family: "company", query: "Projektkod" + n, expected: [contact] },
        { family: "own", query: "Personval" + n, expected: [personal] },
        { family: "revoked", query, otherOwner: true, expected: [] },
        { family: "stale", query: invalid, expected: [] },
        { family: "empty", query: "", expected: [] },
        { family: "prefix", query: name + "s kommunfullmäktige", expected: [target] },
        { family: "distractors", query: "Skriv " + task + " med " + tool + " och " + tag + " om " + name, expected: [target] },
        { family: "linked", query: "Plats för " + project, expected: [local, shared] },
        { family: "name", query: "Ta fram " + task + " om " + town, expected: [fact] },
        { family: "lower", query: "vad vet du om " + town.toLowerCase() + "?", expected: [fact] },
        { family: "policy", query: "Skriv en artikel om " + town + " med länkar", expected: [fact, policy] },
        { family: "neutral", query: "Behöver en länkpolicy inför publicering", expected: [policy] },
      );
    }
    plans.set(b.id, cases);
  }
  const rows = [...records.values()];
  for (let i = 0; i < rows.length; i += 300) await db.insert(memoryNotes).values(rows.slice(i, i + 300));
  await db.execute(sql`ANALYZE memory_notes`);
  const result: Sample[] = [];
  for (let i = -2; i < scale * families.length; i++) {
    const b = all[(Math.floor(Math.max(i, 0) / families.length) * 7 + (i % families.length) * 5 + 24 + worker) % all.length]!;
    const c = plans.get(b.id)![Math.max(i, 0) % plans.get(b.id)!.length]!;
    const maxTokens = [300, 400, 600, 1500][(worker + Math.floor(Math.max(i, 0) / families.length) + i + 4) % 4]!;
    const start = performance.now();
    const out = await notesForPrompt(db, {
      ownerId: c.otherOwner ? accounts[1 - b.a]! : b.ownerId, botId: b.id,
      botOnly: !!c.botOnly, smart: true, maxTokens, query: async () => c.query,
    });
    const ms = performance.now() - start;
    const chosen = [...out.profile, ...out.recalled];
    const keys = new Set(chosen.map(n => dedupeKey(n.text)));
    const tokens = chosen.reduce((s, n) => s + noteTokens(n), 0);
    const errors: string[] = [];
    if (tokens > maxTokens) errors.push("budget");
    if (keys.size < chosen.length) errors.push("duplicate");
    if (!c.otherOwner && !chosen.some(n => n.protected)) errors.push("pinned");
    for (const note of chosen) {
      const n = records.get(note.id)!;
      if (c.otherOwner || n.ownerId !== b.ownerId || (n.scope === "bot" && n.botId !== b.id) ||
        (c.botOnly && n.scope !== "bot") || (n.scope === "section" && n.sectionId !== b.sectionId)) errors.push("scope");
      if (n.expiresAt || n.trashedAt || n.archivedAt || n.replacedById) errors.push("stale");
    }
    const hit = c.expected.filter(key => keys.has(dedupeKey(records.get(key)!.text))).length;
    if (i >= 0) result.push({ family: c.family, ms, tokens, total: c.expected.length, hit, errors,
      noise: chosen.filter(n => noise.has(n.id)).length });
  }
  return result;
}

it.skipIf(!scale)("replays synthetic requests through the production smart prompt selector", async () => {
  const local = new URL(TEST_DATABASE_URL);
  if (!["127.0.0.1", "localhost"].includes(local.hostname) || !local.pathname.endsWith("_test") || local.search ||
    !Number.isSafeInteger(workers) || workers < 1 || workers > 8 || !Number.isSafeInteger(scale) || scale < 1 || scale > 10000 ||
    !Number.isSafeInteger(seed) || seed < 0 || seed > 2147483647) throw Error("Use a local disposable *_test DB and valid simulation parameters");
  const pool = createDatabase(TEST_DATABASE_URL);
  try {
    const data = (await Promise.all(Array.from({ length: workers }, (_, i) =>
      pool.db.transaction(tx => simulate(tx, i))))).flat();
    const times = data.map(d => d.ms).sort((a, b) => a - b);
    const percentile = (p: number) => ratio(times[Math.ceil(times.length * p) - 1]!);
    const errors = data.flatMap(d => d.errors);
    const stats = (ds: Sample[]) => ({
      hits: ds.reduce((s, d) => s + d.hit, 0), expected: ds.reduce((s, d) => s + d.total, 0),
      distractors: ds.reduce((s, d) => s + d.noise, 0), avgTokens: ratio(ds.reduce((s, d) => s + d.tokens, 0) / ds.length),
    });
    console.log("MEMORY_REPORT " + JSON.stringify({ seed, workers, scale, requests: times.length, ...stats(data),
      p50: percentile(.5), p95: percentile(.95), p99: percentile(.99), errors: errors.length,
      groups: Object.fromEntries(families.map(f => [f, stats(data.filter(d => d.family === f))])) }));
    expect(errors).toEqual([]);
    // Keep the published benchmark reproducible without imposing thresholds
    // on exploratory runs with larger corpora and different budgets.
    if (scale === 20 && workers === 4 && (seed === 20261215 || seed === 871113)) {
      expect(stats(data).hits).toBe(stats(data).expected);
      expect(stats(data).avgTokens).toBeLessThan(150);
    }
  } finally { await pool.close(); }
}, 900000);
