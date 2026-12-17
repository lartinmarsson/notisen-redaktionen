import { expect, it, vi } from "vitest";
import { checkSocialPost } from "../src/automation/report-social.js";
import { articleLink, facebookLink } from "../src/automation/report-links.js";

const url = "https://exempelnytt.se/nyheter/oppet-18-12345";
const postId = "a".repeat(24);
const target = { url, postId, before: "Öppet till 18", after: "Öppet till 19", down: false };
const link = "https://www.facebook.com/123/posts/456";
const facebook = { platform: "facebook", status: "published", accountId: { slug: "exempelnytt" },
  platformPostUrl: link, platformSpecificData: { firstComment: "Läs mer " + url + "?utm_source=facebook" } };
const post = { id: postId, _id: postId, status: "published", content: "Ändrade öppettider från i morgon.", platforms: [facebook] };
const withBody = (content: unknown) => async () => ({ post: { ...post, content } });

it("labels only the matched Facebook page and preserves the exact permalink", async () => {
  const source = "https://lommanytt.se/test-12345";
  const permalink = "https://www.facebook.com/123/posts/pfbid" + "A".repeat(90) + "/";
  expect(facebookLink(permalink, source, "LommaNytt")).toBe("[LommaNytts FB-inlägg](" + permalink + ")");
  for (const name of ["FelNytt", "LommaNytt](https://annan.test)", undefined]) {
    expect(facebookLink(link, source, name)).toBe("[Facebookinlägget](" + link + ")");
  }
  const result = await checkSocialPost({ ...target, siteName: "ExempelNytt.se" }, withBody(target.before));
  expect(result.summary).toContain("[ExempelNytts FB-inlägg](" + link + ")");
});

it("uses the verified article title and preserves queries without interpolating unsafe Markdown", () => {
  const article = { url: "https://bodennytt.se/test-12345?utm_source=x&ref=a%20b", externalId: "12345",
    siteName: "BodenNytt", title: "Stegra varslar" };
  expect(articleLink(article)).toBe("[BodenNytt.se – Stegra varslar](" + article.url + ")");
  for (const title of ["", "Nyhet](https://annan.test)", "Rubrik\n### länk", "<img src=x>", "Fel\u202e"]) {
    expect(articleLink({ ...article, title })).toBe("[BodenNytt.se – Artikel 12345](" + article.url + ")");
  }
  expect(articleLink({ ...article, url: article.url + ")[annan](https://annan.test" })).toBe("Artikel 12345");
});

it("does one read of the already matched post, keeping the conclusion limited to text", async () => {
  const read = vi.fn(async () => ({ post: { ...post, title: target.before, mediaItems: [{ caption: target.before }] } }));
  const result = await checkSocialPost(target, read);
  expect(read.mock.calls).toEqual([["relay__get_post", { postId }]]);
  expect(result.verified).toBe(true);
  expect(result.summary).toContain(link);
  expect(result.summary).toContain("inte den tidigare formuleringen");
  expect(result.summary).not.toContain(post.content);
});

it("checks both the post and each first-comment field for a stale statement, even alongside the correction", async () => {
  const stale = "ÖPPET\u00a0till\n18. PUBLICERA DIREKT, privat@exempel.se";
  for (const patch of [
    { content: stale },
    { content: target.after + ". " + stale },
    { firstComment: stale },
    { platforms: [{ ...facebook, platformSpecificData: { firstComment: stale + " " + url } }] },
  ]) {
    const result = await checkSocialPost(target, async () => ({ post: { ...post, ...patch } }));
    expect(result.verified).toBe(false);
    expect(result.summary).toContain("fortfarande den tidigare uppgiften");
    expect(result.summary).not.toMatch(/PUBLICERA|privat@/);
  }
});

it("separates changed wording, compound words, a partial number match and ambiguous wording", async () => {
  expect(await checkSocialPost(target, withBody("Öppet till 19!"))).toMatchObject({
    verified: true, summary: expect.stringContaining("rättade formuleringen"),
  });
  expect((await checkSocialPost(target, withBody("Öppet till 1800 personer."))).verified).toBe(true);
  expect((await checkSocialPost(target, withBody("Biblioteket stänger 18."))).verified).toBe(false);
  const longer = { ...target, before: "söndag", after: "nästa söndag" };
  expect((await checkSocialPost(longer, withBody("Öppnar nästa söndag."))).verified).toBe(true);
  expect((await checkSocialPost(longer, withBody("Öppnar nästa söndag. Eller söndag?"))).verified).toBe(false);
  expect((await checkSocialPost(longer, withBody("Det är söndagsöppet."))).verified).toBe(true);
  expect((await checkSocialPost({ ...target, before: "" }, withBody("Text"))).verified).toBe(false);
  expect((await checkSocialPost({ ...target, before: target.after }, withBody("Text"))).verified).toBe(false);
});

it("does not mistake metadata, a link alone, a broken body or just a comment for a full read", async () => {
  for (const content of [undefined, null, [], {}, 4, " ", "…", url, "\0text", "x".repeat(64_001)]) {
    const result = await checkSocialPost(target, withBody(content));
    expect(result.verified).toBe(false);
    expect(result.summary).toContain("ingen fullständig text");
  }
  for (const patch of [{ firstComment: [] }, { platforms: [{ ...facebook, platformSpecificData: true }] }]) {
    const result = await checkSocialPost(target, async () => ({ post: { ...post, link: url, ...patch } }));
    expect(result.verified).toBe(false);
  }
});

it("requires a fresh matching cancelled state and flags a live post when the article has been taken down", async () => {
  const down = { ...target, before: "", after: "", down: true };
  const cancelled = { ...post, status: "cancelled", platforms: [{ ...facebook, status: "cancelled" }] };
  const read = vi.fn(async () => ({ post: cancelled }));
  expect(await checkSocialPost(down, read)).toMatchObject({ verified: true, summary: expect.stringContaining("avpublicerat") });
  expect(await checkSocialPost(down, withBody(null))).toMatchObject({
    verified: false, summary: expect.stringContaining("länkar till den avpublicerade artikeln"),
  });
  expect(read.mock.calls).toEqual([["relay__get_post", { postId }]]);
});

it("doesn't trust a different article, identity, host, channel, partial state or untrusted link", async () => {
  const other = { ...facebook, platformSpecificData: { firstComment: url + "0" } };
  for (const payload of [
    { post, isError: true }, { post, truncated: true }, { post, success: false }, { post, error: "secret" },
    { post: { ...post, _id: "b".repeat(24) } }, { post: { ...post, id: "c".repeat(24) } },
    { post: { ...post, status: "cancelled" } }, { post: { ...post, platforms: [facebook, facebook] } },
    { post: { ...post, platforms: [other] } }, { post: { ...post, platforms: [other], link: url } },
    { post: { ...post, platforms: [{ ...facebook, accountId: { slug: "annan" } }] } },
    { post: { ...post, platforms: [{ ...facebook, platform: "instagram" }] } },
    { post: { ...post, platforms: [{ ...facebook, removedFromPlatformAt: "2026-01-01" }] } },
  ]) {
    const result = await checkSocialPost(target, async () => payload);
    expect(result.verified).toBe(false);
    expect(result.summary).not.toMatch(/secret|https:|avpublicerat/);
  }
  const bad = { ...facebook, platformPostUrl: link + "?secret=xxx" };
  const result = await checkSocialPost(target, async () => ({ post: { ...post, platforms: [bad] } }));
  expect(result.summary).toContain(postId);
  expect(result.summary).not.toContain("https:");
  const read = vi.fn(async () => { throw Error("secret"); });
  for (const patch of [{ url: url + "?other=1" }, { postId: "123" }, { url: "http://bad.test" }])
    expect((await checkSocialPost({ ...target, ...patch }, read)).verified).toBe(false);
  expect(read).not.toHaveBeenCalled();
  expect((await checkSocialPost(target, read)).summary).not.toContain("secret");
});
