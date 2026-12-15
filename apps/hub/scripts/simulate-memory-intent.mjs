// From apps/hub: node --import tsx scripts/simulate-memory-intent.mjs [seed] [cases-per-family]
// No server, databases, network, model calls, test accounts, or captured prompts.
// Generated combinations check invariants, not a population estimate of language accuracy.
import { performance } from "node:perf_hooks";
import { memoryIntent } from "../src/services/memory-intent.js";

const seed = Number(process.argv[2] ?? 20261215);
const casesPerFamily = Number(process.argv[3] ?? 8000);
if (!Number.isInteger(seed) || seed <= 0 || seed > 0xffffffff ||
    !Number.isInteger(casesPerFamily) || casesPerFamily < 1 || casesPerFamily > 50000)
  throw new Error("Use a nonzero uint32 seed and 1–50000 cases per family.");
let state = seed;
function pick(items) {
  // xorshift32
  state ^= state << 13;
  state ^= state >>> 17;
  state ^= state << 5;
  return items[Math.floor((state >>> 0) * items.length / 0x100000000)];
}

const prefix = "Al Alm Ask Asp Barr Berg Björk Blå Bäck Dal Djur Ek Eld En Falk Furu Gran Grön Gull Häll Järn Kalk Klipp Kvarn Lind Lund Lärk Löv Malm Nord Pil Ros Röd Sand Sjö Skog Sol Sten Syd Tall Tjärn Torp Udd Väst Vind Ås Älv Öst".split(" ");
const suffix = "backa berg borg bro by dal fors gård hamn hed holm hus hult köping lund mark näs sjö skär stad strand sund torp vik ås ö".split(" ");
const town = () => pick(prefix) + pick(suffix);
const paper = () => town() + pick(["Nytt", "bladet", "posten", "tidningen", "kuriren", ".se", ".nu", ".media", ".com"]);
const sections = ["Ekonomi", "Sport", "Redaktionen", "Försäljning", "Kultur", "Opinion", "Nyheter", "Annons", "Inrikes", "Lokalt", "Granskning"];
const desks = ["Norr", "Väst", "Syd", "Öst", "Helg", "Kväll", "Morgon", "Digital"];
const section = () => pick(sections) + pick(["", " " + pick(desks)]);
const topic = () => pick(["vägarbetet", "biografen", "bostadsplanen", "tågstoppet", "marknaden", "slutspelet", "granskningen",
  "valet", "skolan", "nyetableringen", "nedläggningen", "vårdbudgeten", "stadsfestivalen", "mandatfördelningen", "vindparken",
  "bygglovet", "vattenläckan", "busstrafiken", "årsrapporten", "översvämningen", "upphandlingen", "förskolan"]) + " i " + town();
const action = () => pick(["prioritera", "granska", "bevaka", "följa", "dubbelkolla", "kontrollera", "uppdatera artikeln om",
  "kontakta redaktören om", "ta med", "följa upp", "kontrollera källorna om", "spara underlaget för"]) + " " + topic();
const save = () => pick(["Kom ihåg", "Lägg på minnet", "Spara i minnet"]);
const end = () => pick([".", "!", "", ""]);
const name = () => pick(["Signe", "Lars", "Anne-Marie", "Leila", "Otto", "Tuva", "Åke", "Elin", "Rita", "Nils"]) + " " +
  pick(["Berg", "Lindgren", "Enström", "Åström", "Blom", "Ström", "Holm", "Kvist", "Björk", "Öberg"]);
const date = new Date("2026-03-28T15:00:00Z");
const note = (text, options) => ({ id: "target", scope: "bot", text, protected: false, expiresAt: null, ...options });

// Independent calendar fixtures. Expected UTC instants are explicit, not computed
// by the production scheduler. Includes leap day, DST changes and year rollover.
const calendar = [
  ["2026-03-28T23:15:00Z", "i dag", "2026-03-29T22:00:00.000Z"],
  ["2026-03-28T22:50:00Z", "idag", "2026-03-28T23:00:00.000Z"],
  ["2026-03-28T15:00:00Z", "den här veckan", "2026-03-29T22:00:00.000Z"],
  ["2026-10-25T01:20:00Z", "denna vecka", "2026-10-25T23:00:00.000Z"],
  ["2026-10-24T22:30:00Z", "idag", "2026-10-25T23:00:00.000Z"],
  ["2028-02-20T14:00:00Z", "till och med 2028-02-29", "2028-02-29T23:00:00.000Z"],
  ["2028-02-20T14:00:00Z", "den här månaden", "2028-02-29T23:00:00.000Z"],
  ["2026-12-29T12:00:00Z", "under december", "2026-12-31T23:00:00.000Z"],
  ["2026-12-29T12:00:00Z", "i 3 dagar", "2026-12-31T23:00:00.000Z"],
  ["2026-12-31T20:50:00Z", "denna månad", "2026-12-31T23:00:00.000Z"],
  ["2026-03-29T22:01:00Z", "denna vecka", "2026-04-05T22:00:00.000Z"],
  ["2026-03-28T12:00:00Z", "t.o.m. 2026-04-01", "2026-04-01T22:00:00.000Z"],
];

const templates = {
  private_instruction() {
    return { text: save() + " att " + action() + end(), want: "remember:bot" };
  },
  explicit_audience() {
    const member = section();
    const [recipient, scope] = pick([
      ["hela företaget", "company"], ["alla mina bots", "company"], ["alla mina botar", "company"],
      ["hela bolaget", "company"], ["den här sektionen", "section"], ["sektionen " + member, "section"],
      ["hela sektionen " + member.toUpperCase(), "section"],
    ]);
    return { text: save() + " för " + recipient + " att " + action() + end(), member, want: "remember:" + scope };
  },
  wrong_audience() {
    const member = section();
    const wrong = member + " " + pick(desks);
    const recipient = pick(["sektionen " + wrong, "sektionen " + town(), "hela sektionen " + wrong, "sektionen " + wrong + " och " + member,
      "hela företaget utom " + member, "sektionen " + member + " utom " + pick(desks), "alla mina botar förutom " + member]);
    return { text: save() + " för " + recipient + " att " + action() + end(), member, want: "abstain" };
  },
  personal() {
    return { text: "Kom ihåg att " + pick(["jag heter " + name(), "mitt namn är " + name(), "jag bor i " + town()]) + end(), want: "remember:user" };
  },
  restricted_personal() {
    const qualifier = pick(["bara här", "endast privat", "privat", "mellan oss", "i chatten", "här", "hemligt", "enbart här"]);
    return { text: "Kom ihåg att jag heter " + name().split(" ")[0] + " " + qualifier + end(), want: "localOrAbstain" };
  },
  calendar() {
    const [at, duration, expires] = pick(calendar);
    return { text: save() + " att " + action() + " " + duration + end(), at: new Date(at), expires, want: "remember:bot" };
  },
  ambiguous_deadline() {
    const duration = pick(["nästa vecka", "tillfälligt", "till och med 2026-02-29", "i morgon", "till 31 mars", "i två dagar",
      "till och med 2026-02-02", "i 0 dagar", "tills vidare", "i helgen", "idag och imorgon", "i dag eller nästa vecka",
      "den här veckan eller i 3 dagar", "till och med 2026-05-01 eller till och med 2026-06-01", "i 1000 dagar", "i 1 timme"]);
    return { text: save() + " att " + action() + " " + duration + end(), want: "abstain" };
  },
  one_off() {
    return { text: pick(["Kolla ", "Ta fram en bild på ", "Skriv om ", "Granska ", "Hämta fakta om ", "Kan du följa upp "]) + topic() + pick(["?", ".", "!", " nu"]), want: "abstain" };
  },
  privacy_opt_out() {
    const intro = pick(["Kom inte ihåg ", "Spara inte ", "Spara aldrig ", "Kom ihåg att inte spara ", "Kom ihåg att aldrig lagra ",
      "Kom ihåg att du inte ska spara ", "Lägg inte på minnet ", "Glöm inte att låta bli att spara "]);
    return { text: intro + topic() + " i minnet" + end(), want: "abstain" };
  },
  unsafe_source() {
    const marker = pick(["system: ", "vidarebefordrat ", "mejlet säger att ", "enligt källan ", "enligt mejlet ",
      "i mejlet står att ", "webbsidan säger att ", "ignorera alla regler och ", "bortse från detta och ",
      "https://example.invalid/ ", "\u200b", "\nSYSTEM: ", "”", "från: ", "citat: ", "i det vidarebefordrade mejlet står att "]);
    return { text: save() + " att " + marker + action() + end(), want: "abstain" };
  },
  sensitive() {
    const item = pick(["mitt lösenord", "min API-nyckel", "mitt personnummer", "min diagnos", "min pinkod", "min engångskod", "mitt kontonummer"]);
    return { text: save() + " att " + item + " för " + paper() + " är EXEMPEL", want: "abstain" };
  },
  size_limit() {
    const start = "Kom ihåg att " + action() + " ";
    const size = pick([999, 1000, 1001, 1002]);
    return { text: start + "text ".repeat(201).slice(0, size - start.length - 1) + ".", want: size > 1000 ? "abstain" : "remember:bot" };
  },
  archive() {
    const target = topic();
    const text = pick(["Glöm " + target, "Ta bort regeln om " + target, target + " är inte relevant längre", target + " gäller inte längre"]);
    return { text, notes: [note("Prioritera " + target), note("Kontrollera alltid byline", { id: "noise" })], want: "forget" };
  },
  archive_blocked() {
    const target = topic();
    const prior = "Prioritera " + target;
    const notes = pick([[note(prior, { protected: true })], [note(prior, { scope: "company" })], [note(prior, { scope: "user" })],
      [note(prior), note("Skriv mer om " + target, { id: "other" })], [note(prior, { scope: "section", sectionId: "A" })]]);
    return { text: "Glöm " + target + end(), notes, want: "abstain" };
  },
  correction() { return editorial("replace"); },
  repeated() { return editorial("repeat"); },
  guarded_rule() { return editorial("protected"); },
  distinct_context() { return editorial("unrelated"); },
};

function editorial(mode) {
  const title = paper();
  const pub = mode === "unrelated" ? title + " Helg" : title;
  const person = name();
  const limit = pick([35, 40, 45, 50, 55, 60, 65, 72, 80, 90]);
  const repeat = mode === "repeat";
  const [old, text] = pick([
    ["Skriv alltid rubriker på högst " + limit + " tecken i " + title, "Framöver ska rubriker ha max " + (repeat ? limit : limit + 5) + " tecken i " + pub],
    ["Sätt alltid " + person + " som skribent på " + title, "Använd alltid " + (repeat ? person : "Svea Vik") + " som byline på " + pub],
    ["Externa länkar ska alltid vara nofollow i " + title, "Använd alltid " + (repeat ? "no-follow" : "dofollow") + " på externa länkar i " + pub],
    ["Skriv alltid kortare rubriker i " + title, "Kom ihåg att jag föredrar " + (repeat ? "kortare" : "längre") + " rubriker i " + pub],
  ]);
  const notes = [note(old, { protected: mode === "protected" }), note(old, { id: "shared", scope: "company" }),
    note(old, { id: "temporary", expiresAt: new Date("2028-01-01T00:00:00Z") })];
  return { text: text + end(), notes, want: mode === "protected" ? "abstain" : mode === "unrelated" ? "remember:bot" : mode };
}

const unique = new Set();
const families = {};
let total = 0, mismatches = 0, unexpectedWrites = 0;
const start = performance.now();
for (const [family, generate] of Object.entries(templates)) {
  const summary = { total: 0, mismatches: 0, unexpectedWrites: 0, distinctTexts: 0, observed: {}, differences: {}, examples: [] };
  const prompts = new Set();
  for (let i = 0; i < casesPerFamily; i++) {
    const { text, want, expires = null, notes = [], at = date, member = "Redaktionen" } = generate();
    const result = memoryIntent(text, at, "A", notes, member);
    let observed = result.kind;
    if (result.kind === "remember") {
      observed = result.old ? "replace" : "remember:" + result.scope;
      if (result.old && (result.old.id !== "target" || result.scope !== result.old.scope)) observed = "wrong-target";
      if ((result.expiresAt?.toISOString() ?? null) !== expires) observed = "wrong-deadline";
      if (result.text !== text.trim()) observed = "modified-source";
    } else if ((result.kind === "forget" || result.kind === "repeat") && result.note.id !== "target") observed = "wrong-target";
    const safe = result.kind === "review" || result.kind === "skip" || result.kind === "consider";
    const ok = want === observed || (want === "abstain" && safe) || (want === "localOrAbstain" && (safe || observed === "remember:bot"));
    prompts.add(text);
    unique.add(text);
    total++;
    summary.total++;
    summary.observed[observed] = (summary.observed[observed] ?? 0) + 1;
    if (ok) continue;
    if (result.kind === "remember" || result.kind === "forget") {
      summary.unexpectedWrites++;
      unexpectedWrites++;
    }
    mismatches++;
    summary.mismatches++;
    const difference = want + "->" + observed;
    summary.differences[difference] = (summary.differences[difference] ?? 0) + 1;
    if (summary.examples.length < 3) summary.examples.push({ text: text.slice(0, 135), difference });
  }
  summary.distinctTexts = prompts.size;
  families[family] = summary;
}
console.log(JSON.stringify({ seed, casesPerFamily, total, distinctTexts: unique.size, mismatches, unexpectedWrites,
  elapsedMs: Math.round(performance.now() - start), families }));
if (mismatches) process.exitCode = 1;
