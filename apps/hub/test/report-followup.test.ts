import { expect, it } from "vitest";
import { followReport } from "../src/automation/report-followup.js";

type Row = Record<string, unknown>;
const input = { externalId: "12345", url: "https://exempelnytt.se/lokalt/test-12345",
  siteName: "ExempelNytt", change: "Ändrade öppettiden från 18.00 till 19.00 efter kontroll." };
const issue = { artikel: input.externalId, atgard: input.change, typ: "sakfel", lage: "atgardad",
  id: 44, lankar: [input.url + "?utm_source=facebook"] };
const postId = "a".repeat(24);
const facebook = "https://www.facebook.com/123/posts/456";
const item = { platform: "facebook", status: "published", accountId: { slug: "exempelnytt" },
  platformPostUrl: facebook, platformSpecificData: { firstComment: "Hela artikeln " + input.url } };
const post = { id: postId, status: "published", platforms: [item] };
const list = (...posts: unknown[]) => ({ posts, pagination: {
  page: 1, total: posts.length, limit: 10, pages: Math.ceil(posts.length / 10),
} });
const history = (...fel: unknown[]) => ({ antal: fel.length, visar: fel.length, fel });
function fixture(options: {
  before?: unknown; after?: unknown; write?: () => unknown; page?: unknown; details?: unknown;
} = {}) {
  const calls: { tool: string; args: Row }[] = [];
  let written = false;
  const read = async (tool: string, args: Row) => {
    calls.push({ tool, args });
    switch (tool) {
      case "atlas__fellogg": return written ? options.after ?? history(issue) : options.before ?? history();
      case "atlas__logga_fel": written = true; return options.write?.() ?? { ok: true };
      case "relay__list_posts": return options.page ?? list();
      case "relay__get_post": return options.details ?? { post };
      default: throw new Error("Unexpected tool " + tool);
    }
  };
  return { calls, read, names: () => calls.map(c => c.tool) };
}

it("logs exactly the verified correction and confirms via a fresh scoped read before reporting success", async () => {
  const f = fixture();
  const result = await followReport({ ...input, url: input.url + "?fbclid=1" }, f.read);
  expect(result.complete).toBe(true);
  expect(result.atlasVerified).toBe(true);
  expect(result.atlas).toContain("#44");
  expect(result.social).toContain("ingen länk");
  expect(result.postId).toBeUndefined();
  expect(f.calls).toEqual([
    { tool: "atlas__fellogg", args: { artikel: "12345" } },
    { tool: "atlas__logga_fel", args: { artikel: "12345", typ: "sakfel", vad: expect.any(String),
      lage: "atgardad", atgard: input.change, grundfel: "inget", lank: input.url, sajt: input.siteName } },
    { tool: "atlas__fellogg", args: { artikel: "12345" } },
    { tool: "relay__list_posts", args: { full: true, accountId: "exempelnytt", sortBy: "scheduled-asc", page: 1, limit: 10 } },
  ]);
  expect((await followReport(input, f.read)).complete).toBe(true);
  expect(f.names().filter(name => name === "atlas__logga_fel")).toHaveLength(1);
});

it("serializes concurrent writes and recovers a lost reply using only verified reads", async () => {
  const f = fixture({ write: () => { throw new Error("untrusted response"); } });
  const results = await Promise.all(Array.from({ length: 20 }, () => followReport(input, f.read)));
  expect(results.every(r => r.complete && r.atlas.includes("#44"))).toBe(true);
  expect(f.names().filter(name => name === "atlas__logga_fel")).toHaveLength(1);
  expect(f.names().filter(name => name === "atlas__fellogg")).toHaveLength(21);
});

it("does not retry or report success after an inconclusive write, another author's correction or duplicate results", async () => {
  for (const after of [history(), history(issue, issue), history({ ...issue, artikel: 9999 }),
    history({ ...issue, lankar: [input.url + "0"] }), history({ ...issue, atgard: "Annat fel" }),
    history({ ...issue, lage: "oppen" }), { error: "secret" }, { ...history(issue), truncated: true }]) {
    const f = fixture({ after });
    const result = await followReport(input, f.read);
    expect(result.complete).toBe(false);
    expect(result.atlas).not.toContain("secret");
    expect(f.names()).toEqual(["atlas__fellogg", "atlas__logga_fel", "atlas__fellogg", "relay__list_posts"]);
  }
});

it("doesn't add to a partial, broken, open or conflicting Atlas log, but still verifies Facebook", async () => {
  for (const before of [{}, { ...history(), antal: 1 }, { ...history(), visar: 1 }, { ...history(), ok: false },
    history({ ...issue, typ: "bild_fel_val" }), history({ ...issue, atgard: "Annat" }), history({ ...issue, lage: "oppen" })]) {
    const f = fixture({ before, page: list(post) });
    const result = await followReport(input, f.read);
    expect(result).toMatchObject({ complete: false, atlasVerified: false, postId });
    expect(result.social).toContain(facebook);
    expect(f.names()).toEqual(["atlas__fellogg", "relay__list_posts", "relay__get_post"]);
  }
});

it("returns only a unique live Relay id and a safe post URL for follow-up, never a Facebook write", async () => {
  for (const platformPostUrl of [facebook, facebook + "?token=private", "https://facebook.com.invalid/1/posts/2", "javascript:alert(1)"]) {
    const f = fixture({ before: history(issue), page: list(post),
      details: { post: { ...post, platforms: [{ ...item, platformPostUrl }] } } });
    const result = await followReport(input, f.read);
    expect(result).toMatchObject({ complete: false, atlasVerified: true, postId });
    expect(result.social).toContain(postId);
    expect(result.social.includes("https://")).toBe(platformPostUrl === facebook);
    if (platformPostUrl === facebook) expect(result.social).toContain("[ExempelNytts FB-inlägg](" + facebook + ")");
    expect(result.social).not.toMatch(/private|invalid|javascript/);
    expect(f.calls.at(-1)).toEqual({ tool: "relay__get_post", args: { postId } });
    expect(f.names()).toEqual(["atlas__fellogg", "relay__list_posts", "relay__get_post"]);
  }
});

it("treats a cancelled post as settled only on a fresh matching read", async () => {
  const cancelled = { ...post, status: "cancelled", platforms: [{ ...item, status: "cancelled" }] };
  const f = fixture({ before: history(issue), page: list(post), details: { post: cancelled } });
  const result = await followReport(input, f.read);
  expect(result.complete).toBe(true);
  expect(result.postId).toBeUndefined();
  expect(result.social).toContain("avpublicerat");
  for (const details of [{ post: { ...post, status: "cancelled" } }, { post: { ...post, id: "b".repeat(24) } },
    { post: { ...post, platforms: [{ ...item, accountId: { slug: "annat" } }] } },
    { post: { ...post, platforms: [{ ...item, platformSpecificData: { firstComment: input.url + "0" } }] } },
    { post, truncated: true }, { post, error: "private" }]) {
    const result = await followReport(input, fixture({ before: history(issue), page: list(post), details }).read);
    expect(result.complete).toBe(false);
    expect(result.postId).toBeUndefined();
    expect(result.social).not.toMatch(/private|facebook.com|avpublicerat/);
  }
});

it("doesn't guess a match when Relay pagination is incomplete or there are multiple posts", async () => {
  for (const page of [list(post, { ...post, id: "b".repeat(24) }), { ...list(post), truncated: true }, {}]) {
    const f = fixture({ page });
    const result = await followReport(input, f.read);
    expect(result.complete).toBe(false);
    expect(result.postId).toBeUndefined();
    expect(f.names()).not.toContain("relay__get_post");
  }
});

it("doesn't expose service error text or confuse a failure with an empty log", async () => {
  const calls: string[] = [];
  const result = await followReport(input, async tool => { calls.push(tool); throw new Error("secret"); });
  expect(result.complete).toBe(false);
  expect(JSON.stringify(result)).not.toContain("secret");
  expect(calls).toEqual(["atlas__fellogg", "relay__list_posts"]);
});

it("requires a coherent confirmed correction before using either app", async () => {
  for (const patch of [{ externalId: "999" }, { url: "https://invalid" }, { change: " " }, { siteName: "" }]) {
    const f = fixture();
    expect(await followReport({ ...input, ...patch }, f.read)).toMatchObject({ complete: false, atlasVerified: false });
    expect(f.calls).toEqual([]);
  }
});
