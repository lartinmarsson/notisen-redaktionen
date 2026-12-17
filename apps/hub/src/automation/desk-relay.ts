import { z } from "zod";
import { sha256 } from "../lib/crypto.js";
import { riksLinkHash } from "../gateway/editorial.js";
import { BROWSER_USER_AGENT, fetchBytes } from "../gateway/tools/web-fetch.js";
import { sourceBox } from "../gateway/article-sources.js";
import { relayAccount, type Call } from "./desk-access.js";
import { type Article, type Candidate, type Share, type Assessment, hour } from "./desk-policy.js";

const secure = { allowLoopback: false };
export async function inspectSources(a: Article, signal: AbortSignal) {
  if (!riksLinkHash(a.url) || !a.sources?.length) return "missing";
  const doc = await fetchBytes(a.url, secure, signal, { maxBytes: 3_000_000, accept: "text/html", userAgent: BROWSER_USER_AGENT });
  if (riksLinkHash(doc.url) !== riksLinkHash(a.url) || !doc.contentType.includes("text/html")) return "unverified";
  return sourceBox(doc.body.toString(), a.sources.map(s => s.url));
}

export function asCandidate(a: Article, assessment: Assessment): Candidate | undefined {
  const img = a.image?.src;
  if (!a.image_ok || !img || !/^images\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/i.test(img) || !a.sources?.length ||
    a.title.length > 130 || !a.lede || a.lede.length > 550 || !riksLinkHash(a.url) ||
    /https?:|www\.|[\r\n<>]|(?:^|\s)(?:av Martin Larsson|skribent:|byline:)/iu.test(a.title + " " + a.lede)) return;
  return {
    id: a.id, title: a.title, at: Date.parse(a.published_at), url: a.url, category: a.category, score: a.score ?? 50,
    assessment, image: img, fingerprint: sha256(JSON.stringify([a.id, a.url, a.title, a.lede, a.content_html, img, a.sources])),
    topic: [a.event_id, ...a.sources.map(s => s.url.split("#")[0])].flatMap(v => v ? [sha256(v)] : [])
  };
}

export function relayArgs(a: Article, accountId: string) {
  const encode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  const url = "https://res.cloudinary.com/notisen/image/upload/$rubrik_!" + encode(encode(a.title)) +
    "!/t_fb_rubrik/c_limit,h_2048,w_2048,q_auto:good/" + a.image!.src;
  return {
    accountId, platform: "facebook", content: a.title + "\n\n" + a.lede + "\n\nLäs hela nyheten i första kommentaren.",
    mediaItems: [{ type: "image", url }], firstComment: "Läs hela nyheten här: " + a.url,
    metadata: { source: "rille", hubArticleId: a.id, article: a.url.split("/").at(-1) }, publishNow: true,
    idempotencyKey: "notisen-facebook-article-" + a.id
  };
}

const fb = z.object({
  platform: z.string(), accountId: z.union([z.string(), z.object({ _id: z.string() })]),
  status: z.string(), platformPostUrl: z.string().nullish(), removedFromPlatformAt: z.unknown().optional()
});
const post = z.object({
  id: z.string(), status: z.string(), dryRun: z.boolean(), platforms: z.array(fb), content: z.string().nullish(),
  firstComment: z.string().nullish(), firstCommentId: z.string().nullish(), publishedAt: z.string().nullish(),
  scheduledFor: z.string().nullish(), createdAt: z.string(), link: z.string().nullish(), metadata: z.record(z.string(), z.unknown()).nullish(),
});
type Post = z.infer<typeof post>;
const listing = z.object({ posts: z.array(post), pagination: z.object({ pages: z.number().int(), page: z.number().int() }) });
const targets = (p: Post, account: string) => p.platforms.filter(f => f.platform === "facebook" &&
  (typeof f.accountId === "string" ? f.accountId : f.accountId._id) === account);
const canonical = (s: string) => s.match(/https:\/\/(?:www\.)?notisen\.se\/[\w-]+\/[\w-]+/i)?.[0].replace("//www.", "//");
export function relayHistory(posts: Post[], account: string, now: number) {
  const seen: Share[] = [];
  for (const p of posts) {
    if (p.dryRun || p.status === "draft") continue;
    if (!targets(p, account).length) {
      if (p.platforms.some(f => f.platform === "facebook")) throw Error("Relay account mismatch");
      continue;
    }
    const at = Date.parse(p.publishedAt ?? p.scheduledFor ?? p.createdAt);
    if (!Number.isFinite(at)) throw Error("Relay date missing");
    if (at < now - 48 * hour) continue;
    const title = p.content?.split("\n")[0]?.trim() ?? "";
    const key = canonical([p.firstComment, p.link, p.content].join(" ")) ?? p.id;
    // Cancelled/failed versions must not be resurrected and do not consume today's quota.
    seen.push({ key, title, at: ["cancelled", "failed"].includes(p.status) ? 0 : at });
  }
  return seen;
}
export async function readRelay(call: Call, account: string, now: number) {
  if (relayAccount.parse(await call("relay__get_account", { accountId: "notisen" })).account.id !== account)
    throw Error("Wrong page");
  const posts: Post[] = [];
  for (let n = 1; n <= 5; n++) {
    const l = listing.parse(await call("relay__list_posts", { accountId: account, full: true, limit: 40, page: n, sortBy: "scheduled-desc" }));
    if (l.pagination.page !== n) throw Error("Partial history");
    posts.push(...l.posts);
    if (l.pagination.pages <= n || (l.posts.length && l.posts.every(p =>
      Date.parse(p.publishedAt ?? p.scheduledFor ?? p.createdAt) < now - 48 * hour))) return { posts, shares: relayHistory(posts, account, now) };
  }
  throw Error("Incomplete Relay history");
}

export async function prepareRelay(call: Call, a: Article, account: string, signal: AbortSignal) {
  const args = relayArgs(a, account);
  const { accountId, platform, content, mediaItems } = args;
  const image = await fetchBytes(mediaItems[0]!.url, secure, signal, { maxBytes: 8_000_000, accept: "image/*" });
  if (image.url !== mediaItems[0]!.url || !/^image\/(?:jpeg|png|webp)\b/i.test(image.contentType) || image.body.length < 2000)
    throw Error("Image unavailable");
  const validation = z.object({ valid: z.literal(true), warnings: z.array(z.unknown()).max(0) });
  validation.parse(await call("relay__validate_post", { accountId, platform, content, mediaItems }));
  return args;
}

export function matchPost(posts: Post[], account: string, c: Candidate) {
  const matches = posts.filter(p => !p.dryRun && targets(p, account).length === 1 &&
    (p.metadata?.hubArticleId === c.id || canonical(p.firstComment ?? "") === c.url));
  return matches.length === 1 ? matches[0]!.id : undefined;
}
export async function confirmRelay(call: Call, account: string, c: Candidate, postId: string) {
  const { post: p } = z.object({ post }).parse(await call("relay__get_post", { postId }));
  const [f] = targets(p, account);
  if (p.id !== postId || p.status !== "published" || p.dryRun || p.platforms.length !== 1 || f?.status !== "published" ||
    f.removedFromPlatformAt || !f.platformPostUrl?.match(/^https:\/\/(?:www\.)?facebook\.com\/(?!dryrun_)/i) ||
    !p.firstCommentId || canonical(p.firstComment ?? "") !== c.url || p.content?.split("\n")[0] !== c.title) return;
  return { postId: p.id, url: f.platformPostUrl };
}
