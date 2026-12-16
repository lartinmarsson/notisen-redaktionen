import { canonicalArticle } from "../gateway/relay-history.js";
import { relayPost } from "../gateway/relay-removal.js";

type Input = { url: string; postId: string; before: string; after: string; down: boolean };
type Row = Record<string, unknown>;
type Result = { verified: boolean; summary: string };
const object = (value: unknown): value is Row => !!value && typeof value === "object" && !Array.isArray(value);
const unknown: Result = { verified: false, summary: "Jag kunde inte bekräfta rätt Facebookinlägg och dess status i Relay." };

// Compare whole words in visible copy only. A number in an article slug or
// a tracking parameter is not a statement made by the Facebook page.
function words(value: string) {
  return value.normalize("NFKC").toLocaleLowerCase("sv")
    .replace(/\b(?:https?:\/\/|www\.)\S+/gu, " ")
    .replace(/(\d)\s+(?=\d{3}\b)/gu, "$1")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function compare(fields: string[], input: Input): "old" | "new" | "absent" | "unclear" {
  const before = words(input.before), after = words(input.after);
  if (!before || !after || before === after) return "unclear";
  const from = " " + before + " ", to = " " + after + " ";
  const copy = fields.map(field => " " + words(field) + " ");
  const corrected = copy.some(text => text.includes(to));
  // The corrected wording can include the original as a substring, e.g.
  // "söndag" -> "nästa söndag". A separate stale mention still counts.
  const rest = to.includes(from) ? copy.map(text => text.replaceAll(to, " ")) : copy;
  if (rest.some(text => text.includes(from))) return "old";
  const different = before.split(" ").filter(word => !to.includes(" " + word + " ") &&
    (word.length >= 4 || /\d/u.test(word)));
  if (different.length && rest.some(text => different.every(word => text.includes(" " + word + " ")))) return "unclear";
  return corrected ? "new" : "absent";
}

/** Rille's independent check. The only possible operation is one authenticated
 * read of the already matched post. Never copy Relay text into the owner's DM. */
export async function checkSocialPost(input: Input,
  read: (tool: string, args: Row) => Promise<unknown>): Promise<Result> {
  const article = canonicalArticle(input.url);
  if (!article || !/^[a-f0-9]{24}$/u.test(input.postId)) return unknown;
  try {
    const data = await read("relay__get_post", { postId: input.postId });
    if (!object(data) || data.truncated || data.isError || !object(data.post) || data.post.truncated) return unknown;
    const state = relayPost(JSON.stringify(data), input.postId, { type: "statusArticle", value: article });
    if (!state) return unknown;
    if (state === "removed") return { verified: true, summary: "Relay bekräftar att Facebookinlägget är avpublicerat." };
    const post = data.post;
    const page: unknown = Array.isArray(post.platforms) ? post.platforms[0] : null;
    if (!object(page) || page.truncated) return unknown;
    const link = page.platformPostUrl;
    const label = typeof link === "string" && /^https:\/\/(?:www\.)?facebook\.com\/\d+\/posts\/\d+\/?$/u.test(link)
      ? "[Facebookinlägget](" + link + ")" : "Facebookinlägget med Relay-id " + input.postId;
    if (input.down) return { verified: false, summary: label + " är kvar enligt Relay och länkar till den avpublicerade artikeln." };

    const incomplete = { verified: false, summary: label + " är publicerat men jag fick ingen fullständig text från Relay." };
    const detail = page.platformSpecificData;
    if (detail != null && !object(detail)) return incomplete;
    const fields = [post.content, post.firstComment, detail?.firstComment].filter(v => v != null);
    if (!fields.every((v): v is string => typeof v === "string" && v.length <= 64_000 && !v.includes("\0")) ||
        typeof post.content !== "string" || !words(post.content)) return incomplete;
    const result = compare(fields, input);
    if (result === "old") return { verified: false, summary: label + " innehåller fortfarande den tidigare uppgiften enligt Relay." };
    if (result === "unclear") return { verified: false, summary: label + " behöver granskas. Jag kan inte avgöra om samma fel finns i texten." };
    return { verified: true, summary: result === "new"
      ? label + " innehåller den rättade formuleringen enligt Relay. Jag har inte ändrat något."
      : label + " är publicerat. Jag hittade inte den tidigare formuleringen i inläggstexten eller första kommentaren." };
  } catch {
    return unknown;
  }
}
