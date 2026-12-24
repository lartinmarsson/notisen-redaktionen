import { describe, expect, it } from "vitest";
import { matchesCard, syncCard } from "../src/automation/collect-sync.js";
import { newsSkipReason } from "../src/automation/news-outcome.js";
import { alternateNewsSearch, CouncilReadHints } from "../src/engine/news-search.js";
import { matchesHandoffSources } from "../src/gateway/news-mandate.js";
import { newsIndex, newsSourceHash } from "../src/gateway/tools/web-fetch.js";
import { contextForComment } from "../src/automation/social-decision.js";
import { wrapToolResult } from "../src/gateway/wrap.js";

const sources = [{ url: "https://example.test/nyheter/2026/test-nyhet" }];
const card = { id: "sty_event", title: "Exempel nyhet stort beslut", sources: [newsSourceHash(sources[0]!.url)!] };
const article = "647d4462-86d1-400b-9fb0-46105117cd89";
const live = { id: article, event_id: article, title: "Stort beslut om exempel idag", sources, status: "published",
  visible_to_readers: true, image: { src: "bild" }, url: "https://notisen.se/sverige/test-nyhet" };
const story = { id: card.id, status: "collect", newsvalue: 70, risk: { needs_human: false }, sources, grok: { status: null, nextgen_id: null } };
const done = { ...story, status: "published", grok: { status: "published", nextgen_id: article } };

describe("cross-channel reconciliation", () => {
  it("only hints about a recent Council denial to the same watcher and forgets on success or expiry", () => {
    const cache = new CouncilReadHints();
    const denied = wrapToolResult("web_fetch", "Fel: Sidan svarade med HTTP 403.");
    const host = "https://www.consilium.europa.eu";
    const input = JSON.stringify({ url: host + "/private?secret=1234" });
    for (const raw of ["{}", "bad", input.replace(host, host + ".example.org"), input.replace("https:", "http:")]) {
      cache.observe("a", raw, denied, false, 1);
    }
    cache.observe("a", input, denied.replace("403", "404"), false, 1);
    cache.observe("a", input, denied, true, 1);
    expect(cache.note("a", true, 2)).toBe("");
    cache.observe("a", input, denied, false, 3);
    expect(cache.note("b", true, 4)).toBe("");
    expect(cache.note("a", true, 4)).toContain("Leif");
    expect(cache.note("a", false, 4)).not.toMatch(/Leif|private|secret/);
    cache.observe("a", input, "ok", true, 5);
    expect(cache.note("a", true, 6)).toBe("");
    cache.observe("a", input, denied, false, 7);
    expect(cache.note("a", true, 3_600_007)).toBe("");
  });
  it("recognises the same UN story in either direction of a handoff", () => {
    const direct = "https://news.un.org/en/story/2026/12/1169066";
    const feed = direct.replace("/en/", "/feed/view/en/");
    const match = (url: string, from: string) => matchesHandoffSources([{ url }], { question: "Läs " + from, remaining: null });
    expect(match(direct, feed)).toBe(true);
    expect(match(feed, direct)).toBe(true);
    for (const other of [direct + "?ref=x", direct.replace("1169066","1169067"), direct.replace("/12/","/11/"),
      direct.replace("/en/","/fr/"), direct.replace(".org/",".org.invalid/")]) expect(match(other, feed)).toBe(false);
  });
  it("recognises the same Commission release on two official sites without mixing up other fines", async () => {
    const title = "Commission fines TikTok €1.91 billion for breaching the Digital Services Act";
    const url = "https://ec.europa.eu/commission/presscorner/detail/en/ip_26_2854";
    const originals = [{ url, title: "IP/26/2854: " + title + " (svensk version: Kommissionen bötfäller Tiktok)" }];
    const source = { title, url: "https://digital-strategy.ec.europa.eu/en/news/commission-fines-tiktok-eur191-billion-breaching-digital-services-act" };
    const notice = { ...card, sources: [newsSourceHash(url)!], originals, title: "EU-kommissionen bötfäller TikTok med 1,91 miljarder euro" };
    const args = { ...live, title: "TikTok får miljardböter av EU – måste göra om appen", sources: [source] };
    expect(matchesCard(notice, { article, args })).toBe(true);
    for (const change of [{ title: title.replace("1.91","1.92") }, { url: source.url.replace(".eu/",".eu.example/") }]) {
      expect(matchesCard(notice, { article, args: { ...args, sources: [{ ...source, ...change }] } })).toBe(false);
    }
    expect(matchesCard({ ...notice, sources: [] }, { article, args })).toBe(false);
    let sent = false;
    expect(await syncCard(notice, article, "owner", async name => {
      if (name === "leif__story") return JSON.stringify(sent ? done : { ...story, sources: originals });
      if (name === "riks__get_article") return JSON.stringify({ article: args });
      sent = true;
      return "{}";
    }, async () => true)).toBe(true);
    expect(sent).toBe(true);
  });
  it("only sends the exact verified Leif acknowledgement and reads it back", async () => {
    const calls: string[] = [];
    let sent = false;
    const sync = () => syncCard(card, article, "owner", async (name, args) => {
      calls.push(name);
      if (name === "leif__story") return JSON.stringify(sent ? done : story);
      if (name === "riks__get_article") return JSON.stringify({ article: live });
      expect(args).toEqual({ story_id: card.id, nextgen_id: article, status: "published" });
      sent = true;
      return "{}";
    }, async () => true);
    expect(await sync()).toBe(true);
    expect(await sync()).toBe(true);
    expect(calls).toEqual(["leif__story","riks__get_article","leif__set_status","leif__story","leif__story"]);
  });
  it.each([{ sources: [] },{ title: "Bara annan nyhet" },{ event_id: "sty_different" },
    { url: "https://example.test/test" },{ id: "different" }])("rejects a conflicting live article %j", async change => {
    const result = await syncCard(card, article, "owner", async name => {
      if (name === "leif__story") return JSON.stringify(story);
      if (name === "riks__get_article") return JSON.stringify({article: {...live,...change}});
      throw Error("unexpected write");
    }, async () => true);
    expect(result).toBe(false);
  });
  it("never retries a possibly committed write without a claim", async () => {
    const result = await syncCard(card, article, "owner", async name => {
      if (name === "leif__story") return JSON.stringify(story);
      if (name === "riks__get_article") return JSON.stringify({ article: live });
      throw Error("unexpected write");
    }, async () => false);
    expect(result).toBe(false);
  });
  it("rejects a bare domain even with a matching title", () => {
    const url = "https://example.test/";
    expect(matchesCard({ ...card, sources: [newsSourceHash(url)!] }, { article, args: { title: card.title, sources: [{ url }] } })).toBe(false);
  });
});
it("repairs only the two retired landing pages", () => {
  for (const section of ["handelser","nyheter"]) {
    const index = "https://polisen.se/aktuellt/" + section + "/";
    expect(newsIndex(index)).toBe("https://polisen.se/aktuellt/polisens-nyheter/");
    expect(newsIndex(index + "2026/12/test")).toBe(index + "2026/12/test");
  }
});
it("searches once per authority, never forwards sensitive paths or trusts page prose", () => {
  const tried = new Set<string>();
  const url = JSON.stringify({url:"https://www.consilium.europa.eu/path/secret?key=private"});
  const fail = wrapToolResult("web_fetch","Fel: Sidan svarade med HTTP 403.");
  expect(alternateNewsSearch(url, "Fel: Sidan svarade med HTTP 403.", tried)).toBeUndefined();
  expect(alternateNewsSearch(url, fail, tried)).toEqual({sajt:"europa.eu",query:"Europeiska rådet pressmeddelande beslut",antal:3,tid:"dygn",typ:"webb"});
  expect(alternateNewsSearch(url, fail, tried)).toBeUndefined();
  expect(alternateNewsSearch(url.replace("europa.eu","europa.eu.evil.test"), fail, tried)).toBeUndefined();
});
it("keeps decisions separate from actual publication receipts", () => {
  expect(newsSkipReason("**Dubblett**. Redan publicerad.")).toBe("Dubblett");
  expect(newsSkipReason("Källstöd saknas.")).toBe("Källstöd saknas");
  expect(newsSkipReason("Publicerad!")).toBeUndefined();
});
it("binds a moderation review to one exact, published Facebook post", () => {
  const target = { site:"test", commentId:"1_2", digest:"digest", accountId:"a", postId:"b", platformPostId:"1_3",link:"" };
  const platform = { platform:"facebook", status:"published", accountId:{_id:"a"},platformPostId:"1_3" };
  const post = { id:"b", status:"published",dryRun:false, title:"Rubrik", content:"Inlägg", platforms:[platform] };
  expect(contextForComment(target,{post})).toBe("Rubrik\nInlägg");
  for (const change of [{accountId:"c"},{platformPostId:"1_4"},{removedFromPlatformAt:"2026"}]) {
    expect(contextForComment(target,{post:{...post,platforms:[{...platform,...change}]}})).toBeNull();
  }
  expect(contextForComment(target,{post:{...post,dryRun:true}})).toBeNull();
});
