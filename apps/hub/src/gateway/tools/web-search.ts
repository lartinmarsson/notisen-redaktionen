import { z } from "zod";
import { defineTool, ToolError } from "../types.js";

/**
 * Web search through Serper (Google's results as JSON). Two kinds: ordinary hits (title, address, excerpt)
 * and local businesses (name, address, phone, website). Offered only while SEARCH_API_KEY is set. The key
 * goes in a header and never into a result, a log line or an error text.
 */

const TIMEOUT_MS = 12_000;
const MAX_FIELD = 300;

type Json = Record<string, unknown>;

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.replace(/\s+/g, " ").trim().slice(0, MAX_FIELD) : null);
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.filter((x): x is Json => typeof x === "object" && x !== null) : []);
// A shortened path can return 404 or point at a different source. Keep a
// complete address within web_fetch's limit, never a 300-character excerpt.
function sourceLink(value: unknown) {
  const url = typeof value === "string" ? value.trim() : "";
  return url.length <= 2000 && /^https?:\/\/\S+$/i.test(url) && URL.canParse(url) ? url : null;
}

/** Ordinary hits as text: one numbered block per hit. */
export function formatWebHits(body: Json): string[] {
  return list(body.organic).flatMap((hit, i) => {
    const link = sourceLink(hit.link);
    if (!link) return [];
    const date = str(hit.date);
    return [[`${i + 1}. ${str(hit.title) ?? link}`, `   ${link}${date ? ` (${date})` : ""}`, str(hit.snippet) ? `   ${str(hit.snippet)}` : null].filter((l) => l !== null).join("\n")];
  });
}

/** News hits as text: title with source and date, address, excerpt. */
export function formatNews(body: Json): string[] {
  return list(body.news).flatMap((hit, i) => {
    const link = sourceLink(hit.link);
    if (!link) return [];
    const meta = [str(hit.source), str(hit.date)].filter((m) => m !== null).join(", ");
    return [[`${i + 1}. ${str(hit.title) ?? link}${meta ? ` – ${meta}` : ""}`, `   ${link}`, str(hit.snippet) ? `   ${str(hit.snippet)}` : null].filter((l) => l !== null).join("\n")];
  });
}

/** Google's time filter (tbs), as Serper takes it. */
const RECENCY = { timme: "qdr:h", dygn: "qdr:d", vecka: "qdr:w", "månad": "qdr:m", "år": "qdr:y" } as const;

/** Local businesses as text: name and category, then what is known of address, phone and website. */
export function formatPlaces(body: Json): string[] {
  return list(body.places).flatMap((p, i) => {
    const name = str(p.title);
    if (!name) return [];
    const kind = str(p.category) ?? str(p.type);
    const facts = [
      str(p.address),
      str(p.phoneNumber) ? `Telefon: ${str(p.phoneNumber)}` : null,
      str(p.website) ? `Webbplats: ${str(p.website)}` : "Webbplats: saknas",
    ].filter((f) => f !== null);
    return [`${i + 1}. ${name}${kind ? ` – ${kind}` : ""}\n   ${facts.join(" · ")}`];
  });
}

async function search(baseUrl: string, key: string, path: "search" | "places" | "news", body: Json, outer: AbortSignal): Promise<Json> {
  const signal = AbortSignal.any([outer, AbortSignal.timeout(TIMEOUT_MS)]);
  let res: Response;
  try {
    res = await fetch(`${baseUrl.replace(/\/+$/, "")}/${path}`, {
      method: "POST",
      headers: { "x-api-key": key, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (outer.aborted) throw err;
    throw new ToolError(signal.aborted ? `Söktjänsten svarade inte inom ${TIMEOUT_MS / 1000} sekunder.` : "Söktjänsten gick inte att nå.");
  }
  if (res.status === 401 || res.status === 403) throw new ToolError("Söktjänsten godtog inte nyckeln. En admin behöver kontrollera den.");
  if (res.status === 429) throw new ToolError("Söktjänsten tar inte emot fler sökningar just nu. Vänta en stund och försök igen.");
  const text = await res.text();
  let json: Json | null = null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null) json = parsed as Json;
  } catch {
    // handled below
  }
  if (!res.ok) {
    // The service's own reason (e.g. no credits left), never the request.
    const why = str(json?.message);
    throw new ToolError(`Söktjänsten svarade med HTTP ${res.status}${why ? `: ${why}` : ""}.`);
  }
  if (!json) throw new ToolError("Söktjänsten gav ett svar som inte gick att läsa.");
  return json;
}

export const webSearchTool = defineTool({
  name: "web_search",
  description:
    'Sök med Google. Välj "nyheter" för aktuella händelser och "företag" för lokala företag med telefon och webbplats. Skicka oberoende sökningar tillsammans. Byt sökord vid få träffar.',
  schema: z.object({
    query: z.string().min(2).max(300).describe("Sökorden"),
    antal: z.number().int().min(1).max(10).optional().describe("Visa bara de första träffarna. Börja med 3 vid bolagsuppslag."),
    typ: z.enum(["webb", "nyheter", "företag"]).default("webb").describe('"webb" (standard), "nyheter" eller "företag"'),
    tid: z.enum(["timme", "dygn", "vecka", "månad", "år"]).optional().describe("Bara den senaste perioden"),
    sajt: z.string().min(3).max(100).regex(/^[a-z0-9.-]+$/i).optional().describe('Bara en webbplats, t.ex. "polisen.se"'),
    sida: z.number().int().min(1).max(20).default(1).describe("Sida i träfflistan, 1 är första"),
    uppdatera: z.boolean().optional().describe("Sök på nytt inom 30 s"),
  }),
  toolClass: "read",
  categories: [],
  returnsExternalContent: true,
  yieldsLinks: true,
  needsSearch: true,
  statusLine: (a) => `Söker: ${a.query.slice(0, 60)} …`,
  summarize: (a) => `Sök på webben efter "${a.query}"`,
  execute: async (args, ctx) => {
    const { searchApiKey, searchApiUrl } = ctx.app.config;
    if (!searchApiKey) throw new ToolError("Sökning är inte inställd. En admin lägger in en söknyckel.");
    const places = args.typ === "företag";
    const req: Json = { q: args.sajt ? `site:${args.sajt} ${args.query}` : args.query, gl: "se", hl: "sv", page: args.sida };
    const recent = args.tid && !places ? args.tid : null;
    if (recent) req.tbs = RECENCY[recent];
    const path = places ? "places" : args.typ === "nyheter" ? "news" : "search";
    const scope = [args.typ, recent ? `senaste ${recent}` : null, args.sajt ? `bara ${args.sajt}` : null, `sida ${args.sida}`];
    const head = `Sökning: ${args.query} (${scope.filter((x) => x !== null).join(", ")})`;
    const read = async () => {
      const body = await search(searchApiUrl, searchApiKey, path, req, ctx.signal);
      const hits = places ? formatPlaces(body) : path === "news" ? formatNews(body) : formatWebHits(body);
      return hits.length ? hits.join("\n\n") : `Inga träffar${args.sida > 1 ? " på den här sidan" : ""}.`;
    };
    const hits = await (ctx.webReads?.searches.get(JSON.stringify([path, req]), !!args.uppdatera, read) ?? read());
    const count = args.antal ?? (ctx.newsDiscovery && !places ? 3 : undefined);
    const blocks = count ? hits.split("\n\n") : null;
    if (blocks && count && blocks.length > count) {
      return `${head}\n\n${blocks.slice(0, count).join("\n\n")}\n[Visar ${count} av ${blocks.length} träffar.]`;
    }
    return `${head}\n\n${hits}`;
  },
});
