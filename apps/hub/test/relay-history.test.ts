import { expect, it } from "vitest";
import { articleLinks, findRelayPosts, hasRelayArticle } from "../src/gateway/relay-history.js";

const article = "https://nybronytt.se/nyheter/test-89876";
const tracked = "https://www.nybronytt.se/nyheter/test-89876/?utm_source=facebook&fbclid=abc";
const facebook = { platform: "facebook", accountId: { slug: "nybronytt" } };
const id = (n: number) => n.toString(16).padStart(24, "0");
function page(number: number, total: number, match = 1) {
  const start = (number - 1) * 10;
  const posts = Array.from({ length: Math.min(10, total - start) }, (_, index) => {
    const n = start + index + 1;
    return { id: id(n), _id: id(n), platforms: [facebook], link: n === match ? tracked : article + n };
  });
  return { posts, pagination: { page: number, limit: 10, total, pages: Math.ceil(total / 10) } };
}

it("keeps all distinct article references across sentence, Markdown and tracking boundaries", () => {
  const second = "https://annannytt.se/nyhet/huset-123";
  expect(articleLinks("Se " + article + ". Även " + second + ".")).toEqual([article, second]);
  expect(articleLinks("Se [rapporten](" + tracked + ") och " + second + "!")).toEqual([article, second]);
  expect(articleLinks("Se " + tracked + ". [Samma](" + article + ") [Slack](https://app.slack.com/client/AAA)")).toEqual([article]);
  expect(articleLinks("Se https://annan.se/?next=" + article + " eller fel" + article)).toEqual([]);
  expect(articleLinks("Se " + article + "?id=42 och " + second)).toBeNull();
  expect(articleLinks("Se " + article + "#annan och " + second)).toBeNull();
});

it("identifies the exact article from explicit links or a single URL in either first comment", () => {
  expect(hasRelayArticle({ link: tracked }, facebook, article)).toBe(true);
  expect(hasRelayArticle({ firstComment: "Läs mer här " + article }, facebook, tracked)).toBe(true);
  expect(hasRelayArticle({ firstComment: "Se " + article + ". Läs vidare här." }, facebook, tracked)).toBe(true);
  expect(hasRelayArticle({ firstComment: "[Läs mer](" + tracked + ")" }, facebook, article)).toBe(true);
  expect(hasRelayArticle({}, { ...facebook, platformSpecificData: { firstComment: tracked } }, article)).toBe(true);
  expect(hasRelayArticle({ link: tracked, firstComment: article }, facebook, article)).toBe(true);
  expect(hasRelayArticle({ content: article }, facebook, article)).toBe(false);
  expect(hasRelayArticle({ link: article }, { ...facebook, platform: "instagram" }, article)).toBe(false);
  expect(hasRelayArticle({ link: article }, { ...facebook, accountId: { slug: "annannytt" } }, article)).toBe(false);
  expect(hasRelayArticle({ link: article, firstComment: article + "0" }, facebook, article)).toBe(false);
  expect(hasRelayArticle({ firstComment: article + " " + article }, facebook, article)).toBe(false);
  for (const link of [
    article + "0", article + "?id=42", article.replace("test-", "annan-"),
    article.replace("nybronytt.se", "annan.se"), article.replace("nybronytt.se", "nybronytt.se.annan.se"),
    article.replace("nybronytt.se", "nybronytt.se@annan.se"), "https://annan.se/?next=" + article,
  ]) expect(hasRelayArticle({ firstComment: link }, facebook, article), link).toBe(false);
});

it("never counts missing Facebook page identity as a negative or as proof another match is unique", async () => {
  for (const platforms of [[], [{}], [{ platform: "facebook" }], [{ platform: "facebook", accountId: {} }],
    [{ platform: "facebook", accountId: { slug: " " } }]]) {
    for (const total of [1, 2]) {
      const result = page(1, total);
      const posts = [...result.posts.slice(0, -1), { ...result.posts.at(-1), link: article, platforms }];
      expect(await findRelayPosts(article, async () => ({ ...result, posts })))
        .toEqual({ complete: false, ids: [], checked: total - 1 });
    }
  }
});

it("checks all 645 records on the correct page without date or publication filters", async () => {
  let calls = 0;
  const result = await findRelayPosts(tracked, async args => {
    expect(args).toEqual({ full: true, accountId: "nybronytt", sortBy: "scheduled-asc", page: ++calls, limit: 10 });
    return page(calls, 645, 641);
  });
  expect(calls).toBe(65);
  expect(result).toEqual({ complete: true, ids: [id(641)], checked: 645 });
});

it("only reports no matches after a complete search", async () => {
  for (const total of [0, 10, 23]) {
    expect(await findRelayPosts(article, async args => page(Number(args.page), total, -1)))
      .toEqual({ complete: true, ids: [], checked: total });
  }
  let called = false;
  expect(await findRelayPosts("https://nybronytt.se.annan.se/nyhet-89876", async () => { called = true; }))
    .toEqual({ complete: false, ids: [], checked: 0 });
  expect(called).toBe(false);
});

it("discards even a matching first page if later coverage is incomplete or ambiguous", async () => {
  const last = page(2, 11);
  for (const response of [
    null, "truncated", { ...last, truncated: true }, { ...last, error: "failed" }, { ...last, posts: [] },
    ...[{ page: 1 }, { pages: 1 }, { total: 12 }, { limit: 100 }].map(p => ({
      ...last, pagination: { ...last.pagination, ...p },
    })),
    { ...last, posts: [{ ...last.posts[0], id: id(1), _id: id(1) }] },
    { ...last, posts: [{ ...last.posts[0], _id: id(2) }] },
    { ...last, posts: [{ ...last.posts[0], firstComment: article }] },
    page(2, 11, 11),
  ]) {
    const result = await findRelayPosts(article, async args => args.page === 1 ? page(1, 11) : response);
    expect(result).toMatchObject({ complete: false, ids: [] });
  }
  expect(await findRelayPosts(article, async () => { throw new Error("offline"); }))
    .toEqual({ complete: false, ids: [], checked: 0 });
  expect(await findRelayPosts(article, async () => page(1, 801))).toMatchObject({ complete: false, ids: [] });
});
