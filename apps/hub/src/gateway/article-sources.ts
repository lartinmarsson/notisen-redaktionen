// Notisen renders the structured field, including the singular "Relevant källa".
// Only strip a standalone list if every link will survive in the CMS.
const heading = /<(h[1-6]|p|strong)\b[^>]*>\s*(?:<(?:strong|b)\b[^>]*>\s*)?(?:relevant(?:a)?\s+)?käll(?:a|or)(?:\s+och\s+länkar)?\s*:?\s*(?:<\/(?:strong|b)>\s*)?<\/\1>/giu;
const decode = (value: string) => value.replace(/&(?:amp|#38|#x26);/gi, "&").trim();
const links = (s: string) => [...s.matchAll(/<a\b[^>]*?\shref\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>/gi)].map(m => decode(m[1] ?? m[2]!));
export const sourceRule = "Notisen.se skapar källrutan från sources. Ange källorna endast där. Skriv aldrig en egen källrubrik eller källista i content_html. Behåll källhänvisningar i löptext. Vid rättning, utelämna sources om källorna är oförändrade. Skicka aldrig en tom lista.";
export function sourcesOnly(args: Record<string, unknown>) {
  const sources = Array.isArray(args.sources) ? args.sources : [];
  const keep = new Set(sources.flatMap(s => typeof s?.url === "string" ? [decode(s.url)] : []));
  const html = args.content_html;
  if (typeof html !== "string") return args;
  const [block] = html.matchAll(heading);
  if (!block) return args;
  const tail = html.slice(block.index + block[0].length);
  const urls = links(tail);
  const other = tail.replace(/<a\b[^>]*>[^<]+<\/a>/gi, "")
    .replace(/<\/?(?:ul|ol|li|p|br|strong|em|b)\b[^>]*>/gi, "").trim();
  if (!other && urls.length && urls.every(url => keep.has(url)) && html.slice(0, block.index).trim())
    return { ...args, content_html: html.slice(0, block.index).trimEnd() };
  return null; // A unique source or prose must not be deleted to fix presentation.
}

export function sourceBox(html: string, urls: string[]) {
  const page = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "").replace(/<!--[\s\S]*?-->/g, "");
  const count = [...page.matchAll(heading)].length;
  if (count !== 1) return count > 1 ? "duplicate" : "missing";
  const section = page.split(/\bid=["']kallor["']/i)[1]?.split(/<\/(?:ol|section)>/i)[0];
  const found = new Set(links(section ?? ""));
  return urls.length && urls.every(url => found.has(decode(url))) ? "verified" : "unverified";
}
