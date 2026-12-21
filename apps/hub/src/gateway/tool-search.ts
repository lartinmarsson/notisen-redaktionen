/**
 * M7 step B: a deterministic lexical ranking of connector tools for search_tools (BM25 over the
 * tool's name, its parameter names, its description and the connector's name). Swedish and English:
 * words are folded (å→a …), lightly stemmed, and a small bilingual word list lets a Swedish query find
 * an English description and the other way round. No embeddings, no outside calls.
 *
 * The descriptions are connector-provided data: they are only ranked and quoted back (shortened),
 * never followed. Which tools may be ranked at all is decided by the gateway, not here.
 */

export interface CatalogEntry {
  /** The model-facing name (what the model calls). */
  name: string;
  /** The server's own tool name (split into words too). */
  serverName?: string;
  title?: string | null;
  description: string;
  connector: string;
  toolClass: "read" | "write";
  /** Admin review: reviewed, never reviewed, or changed since review (both of the last ask the owner). Default reviewed. */
  review?: "reviewed" | "unreviewed" | "changed";
  /** Top-level parameter names from the tool's JSON schema. */
  params: string[];
}

export interface SearchHit {
  entry: CatalogEntry;
  score: number;
}

const K1 = 1.2;
const B = 0.75;
/** Field weights (term frequency counts this many times). */
const W_NAME = 3;
const W_PARAM = 1.5;
const W_TITLE = 2;
const W_DESC = 1;
const W_CONNECTOR = 1;
/** A synonym from the bilingual list counts less than the word itself. */
const W_SYNONYM = 0.6;
/** Partial matches: one word is the start of the other (min 4 letters), or a compound contains the word. */
const F_PREFIX = 0.7;
const F_COMPOUND = 0.5;

const STOPWORDS = new Set(
  (
    "och i pa till en ett den det de som med for av att ar jag du min mitt mina din ditt dina vill kan ska om fran ut upp nagon nagot alla allt " +
    "har hur vad var vilka vilken mig dig oss er sin sitt sina eller men inte nar sa ocksa bara " +
    "the a an to of for in on and or with from by is are my your me you all any this that it be can will please some what which how at as into"
  ).split(" "),
);

/** Swedish and English suffixes, longest first; one is stripped when the stem keeps at least 3 letters. */
const SUFFIXES = [
  "arnas",
  "ernas",
  "ornas",
  "arna",
  "erna",
  "orna",
  "ning",
  "ings",
  "ande",
  "ende",
  "ade",
  "are",
  "ing",
  "ies",
  "ed",
  "es",
  "en",
  "et",
  "ar",
  "er",
  "or",
  "na",
  "ad",
  "a",
  "e",
  "n",
  "s",
];

/** Folds diacritics and case: "Händelse" → "handelse". */
export function fold(text: string): string {
  return text.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

export function stem(word: string): string {
  for (const suf of SUFFIXES) {
    if (word.endsWith(suf) && word.length - suf.length >= 3) return word.slice(0, -suf.length);
  }
  return word;
}

/** Words of a text: snake_case, camelCase and punctuation split; folded, stemmed, stopwords out. */
export function tokenize(text: string): string[] {
  const spaced = text
    .replace(/([a-zåäö])([A-ZÅÄÖ])/g, "$1 $2")
    .replace(/\be-?post\b/gi, "epost")
    .replace(/\bladda\s+upp\b/gi, "uppladdning")
    .replace(/\bta bort\b/gi, "tabort");
  const out: string[] = [];
  for (const raw of fold(spaced).split(/[^a-z0-9]+/)) {
    if (!raw || raw.length < 2 || STOPWORDS.has(raw)) continue;
    out.push(stem(raw));
  }
  return out;
}

/** Swedish ↔ English: each group's words find each other. Kept small and about tools. */
const SYNONYM_GROUPS: string[][] = [
  ["skicka", "sanda", "send"],
  ["epost", "mejl", "mail", "email"],
  ["kalender", "calendar"],
  ["mote", "handelse", "meeting", "event", "appointment"],
  ["boka", "book", "schedule"],
  ["skapa", "lagg", "ny", "create", "add", "new"],
  ["lista", "visa", "list", "show"],
  ["sok", "hitta", "search", "find", "query", "lookup"],
  ["hamta", "las", "get", "fetch", "read", "retrieve"],
  ["radera", "tabort", "delete", "remove"],
  ["uppdatera", "andra", "redigera", "update", "edit", "change", "modify"],
  ["faktura", "invoice", "bill"],
  ["kund", "customer", "client"],
  ["leverantor", "supplier", "vendor"],
  ["fil", "file"],
  ["bild", "image"],
  ["uppladdning", "upload"],
  ["dokument", "document", "doc"],
  ["mapp", "folder", "directory"],
  ["kontakt", "contact"],
  ["uppgift", "task", "todo"],
  ["arende", "issue", "ticket", "case"],
  ["kanal", "channel"],
  ["meddelande", "message"],
  ["anvandare", "user", "member"],
  ["utlagg", "kvitto", "expense", "receipt"],
  ["betalning", "payment"],
  ["verifikation", "bokforing", "voucher", "bookkeeping", "journal"],
  ["artikel", "produkt", "article", "product", "item"],
  ["dela", "share"],
  ["arkivera", "archive"],
  ["exportera", "export"],
  ["kommentar", "comment"],
  ["svara", "reply", "respond"],
  ["bilaga", "attachment"],
  ["projekt", "project"],
  ["bestallning", "order"],
  ["tidrapport", "timesheet"],
  ["anteckning", "note"],
  ["sida", "page"],
  ["kalkylark", "tabell", "spreadsheet", "sheet", "table"],
  ["inkorg", "inbox"],
  ["utkast", "draft"],
  ["deltagare", "attendee", "participant"],
  ["konto", "account"],
];

const SYNONYMS: Map<string, string[]> = (() => {
  const map = new Map<string, Set<string>>();
  for (const group of SYNONYM_GROUPS) {
    const stems = [...new Set(group.map((w) => stem(fold(w))))];
    for (const s of stems) {
      const set = map.get(s) ?? new Set<string>();
      for (const o of stems) if (o !== s) set.add(o);
      map.set(s, set);
    }
  }
  return new Map([...map].map(([k, v]) => [k, [...v].sort()]));
})();

interface Doc {
  entry: CatalogEntry;
  tf: Map<string, number>;
  length: number;
}

function addTerms(tf: Map<string, number>, terms: string[], weight: number): number {
  for (const t of terms) tf.set(t, (tf.get(t) ?? 0) + weight);
  return terms.length * weight;
}

function buildDoc(entry: CatalogEntry): Doc {
  const tf = new Map<string, number>();
  let length = 0;
  length += addTerms(tf, tokenize(entry.serverName ?? entry.name), W_NAME);
  if (entry.title) length += addTerms(tf, tokenize(entry.title), W_TITLE);
  length += addTerms(tf, entry.params.flatMap(tokenize), W_PARAM);
  length += addTerms(tf, tokenize(entry.description), W_DESC);
  length += addTerms(tf, tokenize(entry.connector), W_CONNECTOR);
  if (/\s/.test(entry.connector)) {
    length += addTerms(tf, [stem(fold(entry.connector).replace(/\s+/g, ""))], W_CONNECTOR);
  }
  return { entry, tf, length };
}

/** Query terms with their weights: the words themselves, then their bilingual synonyms. */
export function queryTerms(query: string): Map<string, number> {
  const terms = new Map<string, number>();
  const words = tokenize(query);
  for (const w of words) terms.set(w, 1);
  for (const w of words) {
    // The list is keyed by stems; "kalendern" (stem "kalender") still finds "kalend" (kalender, calendar).
    for (const [key, syns] of SYNONYMS) {
      if (key !== w && !(key.length >= 4 && w.length >= 4 && (w.startsWith(key) || key.startsWith(w)))) continue;
      for (const syn of syns) if (!terms.has(syn)) terms.set(syn, W_SYNONYM);
    }
  }
  return terms;
}

function matchFactor(q: string, t: string): number {
  if (q === t) return 1;
  if (q.length >= 4 && t.length >= 4 && (t.startsWith(q) || q.startsWith(t))) return F_PREFIX;
  if (q.length >= 5 && t.length > q.length && t.includes(q)) return F_COMPOUND;
  return 0;
}

/**
 * Ranks `catalog` for `query`. Deterministic: ties go by name. Only hits with a positive score are
 * returned, at most `limit`. `connector` narrows to connectors whose name contains it (folded).
 */
export function rankTools(catalog: readonly CatalogEntry[], query: string, opts: { limit: number; connector?: string | null }): SearchHit[] {
  const want = opts.connector ? fold(opts.connector).trim() : "";
  const pool = want ? catalog.filter((e) => fold(e.connector).includes(want)) : [...catalog];
  if (!pool.length) return [];
  const docs = pool.map(buildDoc);
  const n = docs.length;
  const avgdl = docs.reduce((s, d) => s + d.length, 0) / n || 1;
  const df = new Map<string, number>();
  for (const d of docs) for (const t of d.tf.keys()) df.set(t, (df.get(t) ?? 0) + 1);
  const idf = (t: string) => {
    const f = df.get(t) ?? 0;
    return Math.log(1 + (n - f + 0.5) / (f + 0.5));
  };
  const terms = queryTerms(query);
  // A connector filter with no other words lists that connector's tools.
  if (terms.size === 0) {
    return want
      ? docs
          .map((d) => ({ entry: d.entry, score: 0 }))
          .sort(byScoreThenName)
          .slice(0, opts.limit)
      : [];
  }
  const hits: SearchHit[] = [];
  for (const d of docs) {
    let score = 0;
    for (const [q, wq] of terms) {
      let best = 0;
      for (const [t, tf] of d.tf) {
        const f = matchFactor(q, t);
        if (!f) continue;
        const s = f * idf(t) * ((tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * d.length) / avgdl)));
        if (s > best) best = s;
      }
      score += wq * best;
    }
    if (score > 0) hits.push({ entry: d.entry, score });
  }
  return hits.sort(byScoreThenName).slice(0, opts.limit);
}

function byScoreThenName(a: SearchHit, b: SearchHit): number {
  return b.score - a.score || (a.entry.name < b.entry.name ? -1 : a.entry.name > b.entry.name ? 1 : 0);
}

/** Top-level parameter names of a JSON schema. */
export function paramNames(schema: unknown): string[] {
  const props = (schema as { properties?: unknown } | null)?.properties;
  return props && typeof props === "object" ? Object.keys(props as Record<string, unknown>).slice(0, 40) : [];
}

/** A connector's description shortened for a search hit: one line, at most `max` characters. */
export function shortDescription(text: string, max = 200): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length <= max ? one : `${one.slice(0, max - 1).trimEnd()}…`;
}
