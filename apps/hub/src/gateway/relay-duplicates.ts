import { and, desc, eq, gt, inArray, isNull, lt } from "drizzle-orm";
import type { DbOrTx } from "../db/client.js";
import { connectorTools, runs, toolCalls } from "../db/schema.js";
import type { Invocation } from "./gateway.js";

type Row = Record<string, unknown>;
const object = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);
const complete = (v: unknown): v is Row => object(v) && !v.truncated && !v.isError && !v.error && v.ok !== false && v.success !== false;
const stamp = (v: unknown) => typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v) ? Date.parse(v) : NaN;
const hex = /^[a-f0-9]{24}$/;
const windowMs = 30 * 60_000;

// Keep the full path, also for Notisen.se where article slugs have no numeric suffix.
// Never discard an ambiguous second URL or a query that could change the target.
function article(post: Row, slug: string, platform?: Row): string | null {
  const links = new Set<string>();
  const extra = platform?.platformSpecificData;
  for (const field of [post.link, post.content, post.firstComment, object(extra) ? extra.firstComment : null]) {
    if (field == null || field === "") continue;
    if (typeof field !== "string") return null;
    const urls = field.match(/https?:\/\/\S+/giu);
    if (!urls?.length) continue;
    if (urls.length !== 1 || !/^https:\/\/(?:www\.)?[a-z0-9-]+\.se\/(?:[a-z0-9_-]+\/)+[a-z0-9_-]+\/?$/iu.test(urls[0]!)) return null;
    const url = new URL(urls[0]!);
    if (url.hostname.replace(/^www\./, "") !== slug + ".se") return null;
    links.add(url.pathname.replace(/\/$/, ""));
  }
  return links.size === 1 ? [...links][0]! : null;
}

type Receipt = { args: Row; at: Date; end: Date | null };
export type Duplicate = {
  type: "older"; value: string; slug: string; path: string; first: Receipt; second: Receipt;
};

/** The owner must have asked for the older post. Previous publications supply identity only. */
export async function recentDuplicate(db: DbOrTx, inv: Invocation, connectorId: string, page: string, before: Date): Promise<Duplicate | null> {
  if (Date.now() - before.getTime() > windowMs) return null;
  const rows = await db.select({ args: toolCalls.arguments, at: toolCalls.createdAt, end: toolCalls.finishedAt, id: toolCalls.id })
    .from(toolCalls).innerJoin(runs, eq(runs.id, toolCalls.runId))
    .innerJoin(connectorTools, and(eq(connectorTools.connectorId, toolCalls.connectorId),
      eq(connectorTools.modelName, toolCalls.tool)))
    .where(and(eq(toolCalls.connectorId, connectorId), eq(connectorTools.name, "create_post"),
      eq(connectorTools.reviewed, true), eq(connectorTools.reviewedHash, connectorTools.contentHash),
      eq(runs.botId, inv.botId), eq(toolCalls.botId, inv.botId), eq(runs.threadId, inv.threadId),
      inArray(runs.trigger, ["message", "handoff"]), isNull(runs.groupId), eq(runs.status, "completed"),
      eq(toolCalls.outcome, "ok"), lt(toolCalls.finishedAt, before),
      gt(toolCalls.createdAt, new Date(before.getTime() - windowMs))))
    .orderBy(desc(toolCalls.createdAt)).limit(3);
  const [second, first, third] = rows;
  if (!first?.end || !second?.end || first.end >= second.at || first.args.publishNow !== true || second.args.publishNow !== true) return null;
  const slug = first.args.accountId;
  if (typeof slug !== "string" || !/^[a-z0-9-]{1,63}$/.test(slug) || second.args.accountId !== slug || (page && slug !== page)) return null;
  const path = article(first.args, slug);
  if (!path || path !== article(second.args, slug) || (third && article(third.args, slug) === path)) return null;
  return { type: "older", value: first.id + "/" + second.id, slug, path, first, second };
}

function candidate(post: unknown, target: Duplicate, receipt: Receipt) {
  if (!complete(post) || post.dryRun !== false || !Array.isArray(post.platforms) || post.platforms.length !== 1) return null;
  const item: unknown = post.platforms[0];
  if (!complete(item) || item.platform !== "facebook" || !object(item.accountId) || item.accountId.slug !== target.slug) return null;
  const account = item.accountId._id ?? item.accountId.accountId;
  const id = post.id ?? post._id;
  const platformId = item.platformPostId;
  if (typeof id !== "string" || !hex.test(id) || (post._id !== undefined && post._id !== id) ||
      typeof account !== "string" || !account || (item.accountId.accountId !== undefined && item.accountId.accountId !== account) ||
      typeof platformId !== "string" || !platformId || article(post, target.slug, item) !== target.path) return null;
  const created = stamp(post.createdAt);
  const published = stamp(item.publishedAt ?? post.publishedAt);
  // Distinguish the actual two publishes from a stale post or an idempotency replay.
  if (!receipt.end || !(created >= receipt.at.getTime() - 5000 && created <= receipt.end.getTime() + 5000 &&
      published >= created - 5000 && published <= receipt.end.getTime() + 5000)) return null;
  const live = post.status === "published" && item.status === "published" && !item.removedFromPlatformAt;
  const removed = post.status === "cancelled" && item.status === "cancelled";
  if (!live && !removed) return null;
  if (receipt === target.second && (!live || (receipt.args.firstComment && (typeof post.firstCommentId !== "string" || !post.firstCommentId.trim())) ||
      (Array.isArray(receipt.args.mediaItems) && receipt.args.mediaItems.length && (!Array.isArray(post.mediaItems) || !post.mediaItems.length)))) return null;
  return { id, platformId, account, published, created };
}

export function duplicatePair(target: Duplicate, id: string, page: unknown) {
  if (!complete(page) ||
      !object(page.pagination) || !Array.isArray(page.posts) || page.pagination.page !== 1 || page.pagination.limit !== 10 ||
      page.pagination.pages !== 1 || page.pagination.total !== 2 || page.posts.length !== 2) return null;
  const old = page.posts.find(p => object(p) && (p.id ?? p._id) === id);
  const first = candidate(old, target, target.first);
  const second = candidate(page.posts.find(p => p !== old), target, target.second);
  if (!first || !second || first.account !== second.account || first.id === second.id || first.platformId === second.platformId ||
      first.created >= second.created || first.published >= second.published) return null;
  return { newer: second.id, matches(raw: unknown, newer: boolean) {
    const actual = candidate(complete(raw) && raw.post, target, newer ? target.second : target.first);
    const expected = newer ? second : first;
    return !!actual && actual.id === expected.id && actual.account === expected.account && actual.platformId === expected.platformId &&
      actual.published === expected.published && actual.created === expected.created;
  } };
}
