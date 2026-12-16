import { canonicalArticle, findRelayPosts } from "../gateway/relay-history.js";
import { relayPost } from "../gateway/relay-removal.js";

type Report = { externalId: string; url: string; siteName: string; change: string };
type Row = Record<string, unknown>;
type Call = (tool: string, args: Row) => Promise<unknown>;
type Result = { atlas: string; atlasVerified: boolean; social: string; complete: boolean; postId?: string };
const object = (value: unknown): value is Row => !!value && typeof value === "object" && !Array.isArray(value);
const valid = (row: unknown): row is Row =>
  object(row) && !row.error && !row.truncated && row.ok !== false && row.success !== false;
const atlasUnknown = "Jag kunde inte bekräfta åtgärden i Atlas.";
const relayUnknown = "Jag kunde inte bekräfta Facebookstatus i Relay.";

// Require the entire filtered history. An open issue, a different correction
// or an incomplete page must never look like an invitation to add a new row.
async function lookup(input: Report, read: Call) {
  const data = await read("atlas__fellogg", { artikel: input.externalId });
  if (!valid(data) || !Array.isArray(data.fel) || data.visar !== data.fel.length || data.antal !== data.visar)
    return { complete: false, atlas: atlasUnknown };
  if (!data.antal) return null;
  const matches = data.fel.filter((row: unknown): row is Row =>
    object(row) && String(row.artikel) === input.externalId && row.lage === "atgardad" && row.typ === "sakfel" &&
    row.atgard === input.change && Array.isArray(row.lankar) &&
    row.lankar.some(link => typeof link === "string" && canonicalArticle(link) === input.url));
  if (matches.length !== 1) return { complete: false, atlas: matches.length
    ? "Flera poster i Atlas matchar åtgärden. Kontrollera om de är dubbletter."
    : "Det finns redan en fellogg i Atlas för artikeln. Jag kan inte bekräfta att den gäller just den här åtgärden." };
  const id = matches[0]!.id;
  const suffix = (typeof id === "string" || typeof id === "number") && /^[1-9]\d{0,16}$/.test(String(id))
    ? " (fel #" + id + ")" : "";
  return { complete: true, atlas: "Åtgärden är bekräftad i Atlas" + suffix + "." };
}

// Serialize overlapping checks in this worker. Other callers verify using
// their own credentials. Never replay a write after losing its response.
const logging = new Map<string, Promise<void>>();
async function logCorrection(input: Report, read: Call) {
  const key = input.externalId;
  const active = logging.get(key);
  const unknown = { complete: false, atlas: atlasUnknown };
  if (active) {
    await active;
    return await lookup(input, read).catch(() => null) ?? unknown;
  }
  let release!: () => void;
  logging.set(key, new Promise<void>(resolve => { release = resolve; }));
  try {
    const previous = await lookup(input, read);
    if (previous) return previous;
    try {
      await read("atlas__logga_fel", {
        artikel: input.externalId, typ: "sakfel", vad: "Anmält sakfel i artikeln, granskat i Stringer.",
        lage: "atgardad", atgard: input.change, grundfel: "inget", lank: input.url, sajt: input.siteName,
      });
    } catch { /* The write may have committed. Verify through a new filtered read. */ }
    return await lookup(input, read) ?? unknown;
  } catch {
    return unknown;
  } finally {
    logging.delete(key);
    release();
  }
}

async function checkSocial(url: string, read: Call): Promise<Omit<Result, "atlas" | "atlasVerified">> {
  const unknown = { complete: false, social: relayUnknown };
  const found = await findRelayPosts(url, args => read("relay__list_posts", args));
  if (!found.complete) return unknown;
  const postId = found.ids[0];
  if (!postId) return { complete: true, social: "Jag hittade ingen länk till artikeln bland sidans inlägg i Relay." };
  const data = await read("relay__get_post", { postId });
  if (!valid(data)) return unknown;
  const state = relayPost(JSON.stringify(data), postId, { type: "statusArticle", value: url });
  if (state === "removed") return { complete: true, social: "Enligt Relay är Facebookinlägget avpublicerat." };
  if (state !== "live") return unknown;
  const item: unknown = object(data.post) && Array.isArray(data.post.platforms) ? data.post.platforms[0] : null;
  const link = object(item) ? item.platformPostUrl : null;
  const label = typeof link === "string" && /^https:\/\/(?:www\.)?facebook\.com\/\d+\/posts\/\d+\/?$/.test(link)
    ? "[Facebookinlägget](" + link + ")" : "Facebookinlägget";
  return { complete: false, postId, social: label + " med Relay-id " + postId +
    " är publicerat enligt Relay. Det återstår att kontrollera innehållet och länken." };
}

/** Call only after a trusted reread has confirmed the article correction.
 * The server supplies the change and article identity, never the reader.
 * The caller enforces tool grants and owns the durable case lock. */
export async function followReport(input: Report, read: Call): Promise<Result> {
  const url = canonicalArticle(input.url);
  if (!url || !/^[1-9]\d*$/.test(input.externalId) || !url.endsWith("-" + input.externalId) ||
      !input.change.trim() || !input.siteName.trim()) {
    return { complete: false, atlasVerified: false, atlas: "Underlaget för rättningen är ofullständigt. Atlas är oförändrat.",
      social: "Facebookstatus har inte kontrollerats." };
  }
  const log = await logCorrection({ ...input, url }, read);
  const result = await checkSocial(url, read).catch(() => ({ complete: false, social: relayUnknown }));
  return { atlas: log.atlas, atlasVerified: log.complete, ...result, complete: log.complete && result.complete };
}
