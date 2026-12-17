// Public lookup terms only. Do not copy query strings, comments or private
// paths into the search provider. Every lookup goes through the tool gateway.
const feeds = new Map([
  ["polisen.se", { site: "polisen.se", query: "Nyheter händelser idag" }],
  ["www.consilium.europa.eu", { site: "europa.eu", query: "Europeiska rådet pressmeddelande beslut" }],
  ["www.konkurrensverket.se", { site: "konkurrensverket.se", query: "Konkurrensverket nyheter beslut" }],
  ["www.riksbank.se", { site: "riksbank.se", query: "Riksbanken pressmeddelande" }],
  ["ei.se", { site: "ei.se", query: "Energimarknadsinspektionen nyheter" }],
]);

export function alternateNewsSearch(raw: string, result: string, searched: Set<string>) {
  if (searched.size >= 2 || !/^Fel: Sidan svarade med HTTP (?:403|404|410)\./.test(result.split("\n")[2] ?? "")) return;
  let url: URL | null;
  try { url = URL.parse(JSON.parse(raw).url); } catch { return; }
  if (!url || url.protocol !== "https:" || url.port || url.username || url.password) return;
  const feed = feeds.get(url.hostname);
  if (!feed || searched.has(feed.site)) return;
  searched.add(feed.site);
  return { query: feed.query, sajt: feed.site, typ: "webb", tid: "dygn", antal: 3 };
}
