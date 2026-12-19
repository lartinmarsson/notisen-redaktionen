import { z } from "zod";
import { sha256 } from "../lib/crypto.js";

type Read = (name: string, args: Record<string, unknown>) => Promise<unknown>;
type Candidate = { site: string; author: string; text: string; time: number };
export type CommentLookup = { site: string; time: number; digest: string };
const commentDigest = (author: string, text: string) => sha256(JSON.stringify([author, text]));

export function commentLookup(candidate: Candidate): CommentLookup | null {
  const { author, text, time, site } = candidate;
  if (!slug.safeParse(site).success ||
      !author.trim() || !text.trim() || !Number.isSafeInteger(time) || time <= 0) return null;
  return { site, time, digest: commentDigest(author, text) };
}
export type SocialTarget = {
  accountId: string; site: string; postId: string; platformPostId: string;
  commentId: string; digest: string; link: string;
  alreadyHidden?: true;
};

const limit = 30;
const slug = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u);
const account = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u);
const post = z.string().regex(/^[0-9a-f]{24}$/u);
const pair = z.string().regex(/^\d{1,32}_\d{1,32}$/u);
const link = (id: string) => "https://www.facebook.com/" + id;
// Relay can omit the name of an unrelated account or send a sticker without text.
// The target itself must still have its exact byline and message on both reads.
const author = z.object({ id: z.string().regex(/^\d{1,32}$/u), name: z.string().min(1).nullable() });
const created = z.string().transform(s => s.replace(/([+-]\d\d)(\d\d)$/u, "$1:$2"))
  .pipe(z.iso.datetime({ offset: true })).transform(s => Date.parse(s)).pipe(z.int());
const comment = z.object({
  id: pair, message: z.string().nullable(), from: author, createdTime: created, isHidden: z.boolean(),
  truncated: z.literal(false).optional(),
});
const listed = comment.extend({
  postId: post, platformPostId: pair, parentCommentId: pair.nullable(), isFromPage: z.boolean(),
});
const detailed = comment.extend({
  from: author.extend({ isOwner: z.boolean() }), platform: z.literal("facebook"),
  url: z.string(), parentId: pair.nullable(), replies: z.array(z.unknown()).max(limit - 1), canHide: z.boolean(),
});
const scope = z.object({ site: slug, accountId: account, postId: post, platformPostId: pair });
const targetShape = scope.extend({ commentId: pair, digest: z.string().regex(/^[a-f0-9]{64}$/u), link: z.string() });
const page = z.looseObject({
  comments: z.array(z.unknown()).min(1).max(limit - 1),
  success: z.literal(true).optional(), ok: z.literal(true).optional(), isError: z.literal(false).optional(),
  error: z.null().optional(), status: z.literal("success").optional(),
});
const metadata = z.object({ platform: z.literal("facebook"), postId: pair, relayPostId: post, accountId: account });

// The API may expose pagination on the result, metadata, or a separate pagination object.
// A short response is insufficient if any of those explicitly indicate missing comments.
function complete(value: unknown, length: number) {
  if (value === undefined) return true;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return !row.truncated && !row.partial && !row.hasMore && !row.has_more && !row.next && !row.nextCursor &&
    !row.nextPage && (row.total === undefined || row.total === length);
}
function readPage(value: unknown) {
  const data = page.parse(value);
  if (![data, data.meta, data.pagination, data.paging].every(o => complete(o, data.comments.length))) return null;
  return data;
}

// Persist no byline, author identifier or comment text. The hidden flag may change,
// but the message, its author, time, parent and origin must remain exactly the same.
function fingerprint(origin: z.infer<typeof scope>, item: z.infer<typeof comment>, parent: string | null) {
  return sha256(JSON.stringify([origin.site, origin.accountId, origin.postId, origin.platformPostId,
    item.id, item.message, item.from.id, item.from.name, item.createdTime, parent]));
}

/** A Slack notification is a search hint only. The account feed and a fresh per-post
 * read must independently identify the same visible, moderatable Facebook comment. */
export async function resolveSocialTarget(candidate: Candidate | CommentLookup, read: Read, includeHidden = false): Promise<SocialTarget | null> {
  try {
    const lookup = "digest" in candidate ? candidate : commentLookup(candidate);
    if (!lookup || !slug.safeParse(lookup.site).success) return null;
    const { time, digest } = lookup;
    // The feed still uses old page names. Only map known aliases, and require
    // the same two independent reads for the account and comment as usual.
    const site = lookup.site === "malmonyheter" ? "malmodirekt" :
      lookup.site === "gagnefsnyheter" ? "gagnefsnytt" : lookup.site;
    const data = readPage(await read("relay__list_account_comments", {
      accountId: site, limit, includeHidden: true, since: new Date(time - 120_000).toISOString(),
    }));
    if (!data) return null;
    const owner = z.object({ slug, accountId: account }).parse(data.account);
    if (owner.slug !== site) return null;
    const rows = data.comments.map(row => listed.parse(row));
    if (new Set(rows.map(row => row.id)).size !== rows.length) return null;
    const [item, duplicate] = rows.filter(row => row.from.name && row.message && commentDigest(row.from.name, row.message) === digest &&
      row.createdTime >= time - 90_000 && row.createdTime <= time + 5_000);
    if (!item || duplicate || item.isFromPage || (item.isHidden && !includeHidden) || item.parentCommentId === item.id) return null;
    const origin = { site, accountId: owner.accountId, postId: item.postId, platformPostId: item.platformPostId };
    const target = { ...origin, commentId: item.id, link: link(item.id),
      digest: fingerprint(origin, item, item.parentCommentId) };
    const state = await socialState(target, read);
    if (item.isHidden) return state === "hidden" ? { ...target, alreadyHidden: true } : null;
    return state === "visible" ? target : null;
  } catch {
    return null;
  }
}

/** Always re-read the bound post. A missing comment is never proof it was hidden. */
export async function socialState(target: SocialTarget, read: Read,
  observe?: (text: string, author: string) => void): Promise<"hidden" | "visible" | "unknown"> {
  try {
    const t = targetShape.parse(target);
    if (t.link !== link(t.commentId)) return "unknown";
    const data = readPage(await read("relay__get_post_comments", { postId: t.postId, limit }));
    if (data?.status !== "success") return "unknown";
    const meta = metadata.parse(data.meta);
    if (meta.accountId !== t.accountId || meta.relayPostId !== t.postId || meta.postId !== t.platformPostId) return "unknown";
    const seen = new Set<string>();
    const pending = data.comments.map(raw => ({ raw, parent: undefined as string | undefined }));
    let state: "visible" | "hidden" | "unknown" = "unknown";
    while (pending.length) {
      const { raw, parent } = pending.pop()!;
      const item = detailed.parse(raw);
      if (seen.has(item.id) || item.parentId === item.id || (parent !== undefined && item.parentId !== parent) ||
          !complete(raw, item.replies.length)) return "unknown";
      seen.add(item.id);
      if (seen.size + pending.length + item.replies.length >= limit) return "unknown";
      for (const reply of item.replies) pending.push({ raw: reply, parent: item.id });
      if (item.id !== t.commentId) continue;
      if (!item.from.name || !item.message || item.url !== t.link || item.from.isOwner ||
          fingerprint(t, item, item.parentId) !== t.digest) return "unknown";
      state = item.isHidden ? "hidden" : item.canHide ? "visible" : "unknown";
      if (state === "visible") observe?.(item.message, item.from.name);
    }
    return state;
  } catch {
    return "unknown";
  }
}
