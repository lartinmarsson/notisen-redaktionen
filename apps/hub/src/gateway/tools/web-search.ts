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

/** Ordinary hits as text: one numbered block per hit. */
export function formatWebHits(body: Json): string[] {
  return list(body.organic).flatMap((hit, i) => {
    const link = str(hit.link);
    if (!link) return [];
    return [[`${i + 1}. ${str(hit.title) ?? link}`, `   ${link}`, str(hit.snippet) ? `   ${str(hit.snippet)}` : null].filter((l) => l !== null).join("\n")];
  });
}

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

async function search(baseUrl: string, key: string, path: "search" | "places", body: Json, outer: AbortSignal): Promise<Json> {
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
    'Sök på webben (Google). typ "webb" ger träffar med titel, adress och utdrag. typ "företag" ger lokala företag med adress, telefon och webbplats – använd den för att hitta företag i en bransch på en ort, t.ex. "frisör Ängelholm". Fler träffar: nästa sida.',
  schema: z.object({
    query: z.string().min(2).max(300).describe("Sökorden"),
    typ: z.enum(["webb", "företag"]).default("webb").describe('"webb" (standard) eller "företag"'),
    sida: z.number().int().min(1).max(20).default(1).describe("Sida i träfflistan, 1 är första"),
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
    const body = await search(searchApiUrl, searchApiKey, places ? "places" : "search", { q: args.query, gl: "se", hl: "sv", page: args.sida }, ctx.signal);
    const hits = places ? formatPlaces(body) : formatWebHits(body);
    const head = `Sökning: ${args.query} (${places ? "företag" : "webb"}, sida ${args.sida})`;
    if (hits.length === 0) return `${head}\n\nInga träffar${args.sida > 1 ? " på den här sidan" : ""}.`;
    return `${head}\n\n${hits.join("\n\n")}`;
  },
});
