import { expect, it, vi } from "vitest";
import { resolveSocialTarget, socialState } from "../src/automation/social-target.js";

const time = Date.parse("2026-01-03T10:00:00Z");
const candidate = { site: "prov-nytt", author: "Testläsare Alfa", text: "Fiktiv kommentar i provtråd.", time };
const account = { slug: candidate.site, accountId: "fake-account" };
const origin = { postId: "a".repeat(24), platformPostId: "100_101" };
const from = { name: candidate.author, id: "200" };
const comment = {
  id: "101_102", message: candidate.text, createdTime: "2026-01-03T09:59:54.000Z", isHidden: false,
};
const feed = { ...comment, ...origin, from, isFromPage: false, parentCommentId: null };
const listed = { account, comments: [feed] };
const item = {
  ...comment, from: { ...from, isOwner: false }, platform: "facebook", parentId: null,
  createdTime: "2026-01-03T10:59:54+0100", canHide: true, url: "https://www.facebook.com/101_102", replies: [],
};
const meta = { platform: "facebook", postId: origin.platformPostId, relayPostId: origin.postId, accountId: account.accountId };
const post = { status: "success", meta, comments: [item] };
const stub = (first: unknown, second: unknown) =>
  vi.fn(async (name: string, _args: Record<string, unknown>) => {
    if (name === "relay__list_account_comments") return first;
    if (name === "relay__get_post_comments") return second;
    throw Error("Unexpected call");
  });

it.each([["gagnefsnyheter", "gagnefsnytt"], ["malmonyheter", "malmodirekt"]])(
  "resolves the verified %s feed alias without allowing a wrong account or ambiguous comment",
  async (site, slug) => {
    const source = { ...candidate, site };
    const page = { ...listed, account: { ...account, slug } };
    const read = stub(page, post);
    expect(await resolveSocialTarget(source, read)).toMatchObject({ site: slug, commentId: item.id });
    expect(read.mock.calls[0]?.[1]).toMatchObject({ accountId: slug });
    expect(await resolveSocialTarget(source, stub(listed, post))).toBeNull();
    expect(await resolveSocialTarget(source, stub(page, { ...post, meta: { ...meta, accountId: "other" } }))).toBeNull();
    const repeated = [feed, { ...feed, id: "101_103" }];
    expect(await resolveSocialTarget(source, stub({ ...page, comments: repeated }, post))).toBeNull();
  }
);

it("binds two independent reads, retains no personal data and checks actual visibility after a decision", async () => {
  const read = stub(listed, post);
  const target = await resolveSocialTarget(candidate, read);
  expect(read.mock.calls).toEqual([
    ["relay__list_account_comments", { accountId: candidate.site, limit: 30, includeHidden: true, since: "2026-01-03T09:58:00.000Z" }],
    ["relay__get_post_comments", { postId: origin.postId, limit: 30 }],
  ]);
  expect(target).toEqual({ site: candidate.site, accountId: account.accountId, ...origin,
    digest: expect.stringMatching(/^[0-9a-f]{64}$/u), commentId: item.id, link: item.url });
  const hidden = { ...post, comments: [{ ...item, isHidden: true, canHide: false }] };
  const reread = stub(null, hidden);
  expect(await socialState(target!, reread)).toBe("hidden");
  expect(reread.mock.calls).toEqual([["relay__get_post_comments", { postId: origin.postId, limit: 30 }]]);
  expect(await socialState(target!, read)).toBe("visible");
  expect(await resolveSocialTarget(candidate, reread)).toBeNull();
  expect(await resolveSocialTarget(candidate, stub(listed, hidden))).toBeNull();
});

it("finds replies only with the verified parent and rejects duplicates throughout the tree", async () => {
  const parent = { ...item, id: "101_103", message: "Fiktiv start", url: "https://www.facebook.com/101_103" };
  const first = { ...listed, comments: [{ ...feed, parentCommentId: parent.id }] };
  const reply = { ...item, parentId: parent.id };
  const tree = { ...parent, replies: [reply] };
  const target = await resolveSocialTarget(candidate, stub(first, { ...post, comments: [tree] }));
  expect(target?.commentId).toBe(item.id);
  for (const comments of [[tree, reply], [{ ...tree, id: "101_104" }], [parent], [item], [{ ...tree, replies: [item] }]]) {
    expect(await socialState(target!, stub(null, { ...post, comments }))).toBe("unknown");
  }
  expect(await resolveSocialTarget(candidate, stub(listed, { ...post, comments: [tree] }))).toBeNull();
});

it("handles an unrelated sticker and deleted byline but requires complete target data", async () => {
  const sticker = { ...item, id: "101_800", message: null };
  const noName = { ...item, id: "101_801", from: { ...item.from, name: null } };
  const tree = { ...post, comments: [sticker, noName, { ...item, isHidden: true }] };
  const input = { ...listed, comments: [{ ...feed, isHidden: true }] };
  const result = await resolveSocialTarget(candidate, stub(input, tree), true);
  expect(result?.alreadyHidden).toBe(true);
  for (const bad of [sticker, noName]) {
    const broken = { ...post, comments: [{ ...bad, id: item.id, isHidden: true }] };
    expect(await resolveSocialTarget(candidate, stub(input, broken), true)).toBeNull();
  }
});

it("requires a unique, eligible, exact account match in the Slack time window", async () => {
  for (const delta of [-90_001, -90_000, 5_000, 5_001]) {
    const createdTime = new Date(time + delta).toISOString();
    const read = stub({ ...listed, comments: [{ ...feed, createdTime }] }, { ...post, comments: [{ ...item, createdTime }] });
    expect(!!(await resolveSocialTarget(candidate, read))).toBe(delta >= -90_000 && delta <= 5000);
  }
  for (const first of [
    null, { ...listed, account: { ...account, slug: "annan-sida" } }, { ...listed, comments: [] },
    { ...listed, comments: [feed, { ...feed, id: "101_104", isHidden: true }] },
    { ...listed, comments: Array.from({ length: 30 }, (_, i) => ({ ...feed, id: "101_" + i, message: i ? "Annat" : feed.message })) },
    ...[{ isHidden: true }, { isFromPage: true }, { message: candidate.text + " " }, { id: "101" }, { from: { ...from, name: "Annat" } },
      { createdTime: "2026-01-03T10:00:00" }, { postId: "fel" }, { platformPostId: "fel" }, { parentCommentId: feed.id },
    ].map(fields => ({ ...listed, comments: [{ ...feed, ...fields }] })),
  ]) {
    const read = stub(first, post);
    expect(await resolveSocialTarget(candidate, read)).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
  }
});

it("never infers hidden or visible from a partial response, missing item or stale identity", async () => {
  const target = await resolveSocialTarget(candidate, stub(listed, post));
  expect(target).not.toBeNull();
  for (const flags of [{ isError: true }, { error: "fel" }, { truncated: true }, { hasMore: true },
    { pagination: { hasMore: true } }, { paging: { next: "cursor" } }, { partial: true }]) {
    expect(await resolveSocialTarget(candidate, stub({ ...listed, ...flags }, post))).toBeNull();
    expect(await socialState(target!, stub(null, { ...post, ...flags }))).toBe("unknown");
  }
  for (const second of [
    null, { ...post, comments: [] }, { ...post, status: "error" }, { ...post, comments: [item, item] },
    { ...post, comments: Array.from({ length: 30 }, (_, i) => ({ ...item, id: i ? "101_" + i : item.id })) },
    ...[{ truncated: true }, { accountId: "annan" }, { platform: "annan" }, { relayPostId: "b".repeat(24) },
      { postId: "100_301" }].map(patch => ({ ...post, meta: { ...meta, ...patch } })),
    ...[{ truncated: true }, { canHide: false }, { id: "101_103" }, { platform: "annan" }, { parentId: "101_103" },
      { message: item.message + "!", isHidden: true }, { createdTime: new Date(time).toISOString() },
      { url: item.url + "?redirection" }, { from: { ...item.from, id: "201" } }, { from: { ...item.from, name: "Annan" } },
      { from: { ...item.from, isOwner: true } }, { isHidden: undefined }, { replies: null },
    ].map(patch => ({ ...post, comments: [{ ...item, ...patch }] })),
  ]) {
    expect(await socialState(target!, stub(null, second))).toBe("unknown");
    expect(await resolveSocialTarget(candidate, stub(listed, second))).toBeNull();
  }
  for (const patch of [{ site: "annan" }, { link: item.url + "0" }, { digest: "0".repeat(64) }, { commentId: "100_303" }]) {
    expect(await socialState({ ...target!, ...patch }, stub(null, post))).toBe("unknown");
  }
});

it("fails closed on unavailable tools and rejects invalid search hints before a lookup", async () => {
  const read = vi.fn(async () => { throw Error("Offline"); });
  for (const fields of [{ site: "Demo" }, { site: "http://example.test" }, { time: NaN }, { author: "" }, { text: " " }]) {
    expect(await resolveSocialTarget({ ...candidate, ...fields }, read)).toBeNull();
  }
  expect(read).not.toHaveBeenCalled();
  expect(await resolveSocialTarget(candidate, read)).toBeNull();
  const target = await resolveSocialTarget(candidate, stub(listed, post));
  expect(await socialState(target!, read)).toBe("unknown");
});
