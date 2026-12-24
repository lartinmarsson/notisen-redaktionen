// Public lookup terms only. Do not copy query strings, comments or private
// paths into the search provider. Every lookup goes through the tool gateway.
const feeds = new Map([
  ["polisen.se", { site: "polisen.se", query: "Nyheter händelser idag" }],
  ["www.consilium.europa.eu", { site: "europa.eu", query: "Europeiska rådet pressmeddelande beslut" }],
  ["www.konkurrensverket.se", { site: "konkurrensverket.se", query: "Konkurrensverket nyheter beslut" }],
  ["www.riksbank.se", { site: "riksbank.se", query: "Riksbanken pressmeddelande" }],
  ["ei.se", { site: "ei.se", query: "Energimarknadsinspektionen nyheter" }],
]);

// Advice only for the same news watcher. Keep no URL, article or response text.
// A single refused page is not evidence that the whole site is unavailable.
export class CouncilReadHints {
  private readonly last = new Map<string, number>();

  observe(bot: string, raw: string, result: string, success: boolean, now = Date.now()) {
    let url: URL | null;
    try { url = URL.parse(JSON.parse(raw).url); } catch { return; }
    if (!url || url.origin !== "https://www.consilium.europa.eu" || url.username || url.password) return;
    if (success) {
      this.last.delete(bot);
      return;
    }
    if (!/^Fel: Sidan svarade med HTTP 403\./.test(result.split("\n")[2] ?? "")) return;
    this.last.delete(bot);
    if (this.last.size >= 256) this.last.delete(this.last.keys().next().value!);
    this.last.set(bot, now);
  }

  note(bot: string, leif: boolean, now = Date.now()) {
    const at = this.last.get(bot);
    if (at === undefined) return "";
    if (now < at || now - at >= 60 * 60_000) {
      this.last.delete(bot);
      return "";
    }
    return "\nEU-rådet nekade nyligen en läsning (403). Gissa inga nya adresser där. " +
      (leif ? "Leta efter en annan officiell länk i Leif. " : "") +
      "Läs en tillgänglig primärkälla för samma uppgift innan du lämnar över.";
  }
}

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
