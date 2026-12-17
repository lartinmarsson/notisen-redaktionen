import { expect, it } from "vitest";
import { duplicatePair, type Duplicate } from "../src/gateway/relay-duplicates.js";

const time = (seconds: number) => new Date(Date.UTC(2026, 11, 17, 8, 0, seconds));
const path = "/ekonomi/nya-bostader-planeras";
const link = "https://notisen.se" + path;
const firstComment = "Läs mer på https://www.notisen.se" + path + "/";
const mediaItems = [{ type: "image", url: "https://images.example/photo.jpg" }];
const publish = { accountId: "notisen", publishNow: true };
// Close enough to overlap the clock skew allowance. ID order alone is never proof.
const target: Duplicate = {
  type: "older", value: "first/second", slug: "notisen", path,
  first: { at: time(10), end: time(11), args: { ...publish, link } },
  second: { at: time(13), end: time(14), args: { ...publish, firstComment, mediaItems } },
};
const accountId = { slug: "notisen", _id: "c".repeat(24) };
const facebook = { platform: "facebook", status: "published", accountId };
const original = { ...facebook, platformPostId: "123_456", publishedAt: time(11).toISOString() };
const image = { ...facebook, platformPostId: "123_789", publishedAt: time(14).toISOString(),
  platformSpecificData: { firstComment } };
const old = { id: "a".repeat(24), dryRun: false, status: "published", link, createdAt: time(10).toISOString(), platforms: [original] };
const newer = { id: "b".repeat(24), dryRun: false, status: "published", mediaItems, firstCommentId: "789_123",
  createdAt: time(13).toISOString(), platforms: [image] };
const pagination = { page: 1, limit: 10, pages: 1, total: 2 };
const page = { pagination, posts: [newer, old] };
const identify = (response: unknown) => duplicatePair(target, old.id, response);

it("identifies only the old link post in either sort order and keeps the image post live", () => {
  for (const posts of [[old, newer], [newer, old]]) {
    const pair = identify({ pagination, posts });
    expect(pair?.newer).toBe(newer.id);
    expect(pair?.matches({ post: old }, false)).toBe(true);
    expect(pair?.matches({ post: newer }, true)).toBe(true);
    expect(pair?.matches({ post: { ...old, status: "cancelled", platforms: [{ ...original, status: "cancelled" }] } }, false)).toBe(true);
    expect(pair?.matches({ post: { ...newer, status: "cancelled", platforms: [{ ...image, status: "cancelled" }] } }, true)).toBe(false);
    for (const id of [newer.id, "d".repeat(24)]) expect(duplicatePair(target, id, { pagination, posts })).toBeNull();
  }
});

it("rejects failed, partial or ambiguous lists even when both targets are present", () => {
  for (const response of [
    null, {}, { ...page, truncated: true }, { ...page, isError: true }, { ...page, ok: false },
    { ...page, posts: [old] }, { ...page, posts: [newer, old, newer] }, { ...page, posts: [old, old] },
    ...[{ total: 3 }, { pages: 2 }, { page: 2 }, { limit: 100 }].map(p => ({ ...page, pagination: { ...pagination, ...p } })),
  ]) expect(identify(response), JSON.stringify(response)).toBeNull();
});

it("checks creation and publication separately against both receipts and their order", () => {
  for (const patch of [
    { createdAt: "invalid" }, { createdAt: time(3).toISOString() },
    { createdAt: newer.createdAt }, { createdAt: time(14).toISOString() },
    ...[null, "invalid", time(0).toISOString(), image.publishedAt, time(15).toISOString()]
      .map(publishedAt => ({ platforms: [{ ...original, publishedAt }] })),
  ]) expect(identify({ pagination, posts: [{ ...old, ...patch }, newer] }), JSON.stringify(patch)).toBeNull();
  expect(identify({ pagination, posts: [old, { ...newer, createdAt: time(25).toISOString() }] })).toBeNull();
});

it("requires the same page, article and platform, distinct identities and an intact replacement", () => {
  const pair = identify(page)!;
  for (const patch of [
    { truncated: true }, { dryRun: true }, { id: old.id }, { _id: old.id }, { platforms: [image, original] },
    { firstCommentId: null }, { mediaItems: [] }, { link: link + "-annan" },
    ...[
      { truncated: true }, { platform: "instagram" }, { platformPostId: original.platformPostId },
      { accountId: { ...accountId, slug: "bodennytt" } }, { accountId: { ...accountId, _id: "e".repeat(24) } },
      { removedFromPlatformAt: time(20).toISOString() },
      ...[link + "-annan", link + "?id=42", link + " " + link, "https://bodennytt.se" + path]
        .map(url => ({ platformSpecificData: { firstComment: url } })),
    ].map(fields => ({ platforms: [{ ...image, ...fields }] })),
  ]) {
    const post = { ...newer, ...patch };
    expect(identify({ pagination, posts: [old, post] }), JSON.stringify(patch)).toBeNull();
    expect(pair.matches({ post }, true), JSON.stringify(patch)).toBe(false);
  }
});

it("rejects incomplete get_post responses or details that changed since listing", () => {
  const pair = identify(page)!;
  for (const response of [
    null, {}, { post: newer }, { post: old, truncated: true }, { post: old, isError: true },
    { post: { ...old, createdAt: time(9).toISOString() } },
    { post: { ...old, platforms: [{ ...original, publishedAt: time(12).toISOString() }] } },
    { post: { ...old, platforms: [{ ...original, platformPostId: "123_999" }] } },
  ]) expect(pair.matches(response, false), JSON.stringify(response)).toBe(false);
});
