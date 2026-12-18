import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { applyPicture, comparePictures, pictureByLink, picturePost, pictureSearchResult } from "../src/automation/picture-review.js";

const signal = new AbortController().signal;
const target = { site: "testnytt", id: "111111111111111111111111", account: "test", platform: "123_456" };
const origin = "https://res.cloudinary.com/notisen/image/upload/";
const layout = "$rubrik_!Rubrik%2520test!/t_fb_rubrik/c_limit,h_2048,w_2048,q_auto:good/";
const url = origin + layout + "v12345/images/old.jpg";
const asset = (key: string) => ({
  id: randomUUID(), public_id: "images/" + key, url: origin + "v82345/images/" + key + ".jpg",
  status: "processed", usagetype: "generic", alt: "Illustration " + key, licensetype: "editorial",
});
const first = asset("polis"), second = asset("kontroll");
const link = "https://www.facebook.com/123/posts/456";
const data = (image: string, text = "Polisen gör fler kontroller") => ({ post: {
  id: target.id, dryRun: false, status: "published", content: text,
  mediaItems: [{ type: "image", url: image }],
  platforms: [{ platform: "facebook", status: "published", platformPostId: target.platform, platformPostUrl: link,
    accountId: { _id: target.account, slug: target.site, isActive: true } }],
} });
const load = async (address: string, label: string) => ({ mediaType: "image/jpeg", data: address, label });
const post = picturePost(data(url), target);

it("handles an empty locality search, broadens the subject and only offers verified previews", async () => {
  const review = vi.fn().mockResolvedValueOnce('{"complaint":true,"search":["Västanå"]}')
    .mockResolvedValueOnce('{"search":["VÄSTANÅ","friluftsliv"]}')
    .mockResolvedValueOnce('{"reason":"Skidspåren visar fel aktivitet.","recommend":1,"choices":[{"n":1,"label":"Vandringsled","reason":"Visar leden som nyheten gäller."}]}');
  const read = vi.fn(async (_name: string, args: Record<string, unknown>) => pictureSearchResult(
    args.q === "västanå" ? "Inga träffar." : JSON.stringify([asset("led")])));
  const result = await comparePictures(target, { ...post, content: "Västanå utvecklar vandringsled" }, "Bilden ?", read, review, signal, load);
  expect(read.mock.calls.map(c => c[1].q)).toEqual(["västanå", "friluftsliv"]);
  expect(result?.decision?.options.map(o => o.label)).toEqual(["Byt till Vandringsled", "Låt stå"]);
  expect(result?.decision?.options.every(o => o.preview)).toBe(true);
  expect(() => pictureSearchResult("Åtkomst nekad")).toThrow();
  expect(() => pictureSearchResult('{"error":"unavailable"}')).toThrow();
});

it("recognizes an exact post URL on the verified page even when the comment feed is busy", async () => {
  const entry = data(url).post;
  const read = vi.fn(async () => ({ posts: [{ ...entry, dryRun: true }, entry] }));
  expect(await pictureByLink(target.site, link + "?comment_id=123", read)).toEqual(target);
  expect(await pictureByLink(target.site, link + "7", read)).toBeUndefined();
  expect(await pictureByLink("annansida", link, read)).toBeUndefined();
  expect(await pictureByLink(target.site, link, async () => ({ posts: [entry, entry] }))).toBeUndefined();
});

async function choose() {
  const review = vi.fn().mockResolvedValueOnce('{"complaint":true,"search":["polis"]}').mockResolvedValueOnce(JSON.stringify({
    reason: "Bilden handlar om fel myndighet.", recommend: 2, choices: [
      { n: 1, label: "Polisbil", reason: "Visar rätt myndighet. " + "Övriga detaljer. ".repeat(20) },
      { n: 2, label: "Nykterhetskontroll", reason: "Visar det som artikeln handlar om." },
    ],
  }));
  const read = vi.fn(async () => [asset("old"), { ...asset("nekad"), status: "pending_approval" },
    { ...asset("okänd"), url: "https://example.com/image.jpg" }, first, first, second]);
  const result = await comparePictures(target, post, "Fel bild", read, review, signal, load);
  expect(read).toHaveBeenCalledWith("bildhantering__search_images", { q: "polis", limit: 6, folder: "library" });
  expect(review.mock.calls[1]![2]).toHaveLength(3);
  expect(result?.decision?.recommended).toBe("photo_2");
  expect(result?.decision?.options[0]?.detail?.length).toBeLessThanOrEqual(220);
  expect(result?.decision?.options.map(x => x.label)).toEqual(["Byt till Polisbil", "Byt till Nykterhetskontroll", "Låt stå"]);
  expect(result?.decision?.options[2]?.preview).toBe(url);
  return result!.plan;
}

it("preserves the layout, uses only the chosen asset, and reconciles a lost response by reading", async () => {
  const plan = await choose();
  let active = url;
  const read = vi.fn(async (name: string) => name === "relay__get_post" ? data(active) : second);
  const write = vi.fn(async (_: string, args: Record<string, unknown>) => {
    active = String(args.imageUrl);
    throw Error("timeout");
  });
  expect(await applyPicture(plan, "photo_2", read, write, signal, load)).toBe(true);
  expect(write).toHaveBeenCalledExactlyOnceWith("relay__replace_post_image", {
    postId: target.id, imageUrl: origin + layout + "v82345/images/kontroll.jpg",
  });
  await expect(applyPicture(plan, "photo_2", read, write, signal, load)).rejects.toThrow();
  expect(write).toHaveBeenCalledTimes(1);
});

it("does not trust a success response without a changed picture, a stale article or a changed library", async () => {
  const plan = await choose();
  const write = vi.fn(async () => ({ success: true }));
  const read = async (name: string) => name === "relay__get_post" ? data(url) : first;
  expect(await applyPicture(plan, "photo_1", read, write, signal, load)).toBe(false);
  await expect(applyPicture(plan, "photo_keep", read, write, signal, load)).rejects.toThrow();
  await expect(applyPicture(plan, "photo_2", read, write, signal, load)).rejects.toThrow();
  await expect(applyPicture(plan, "photo_1", async name => name === "relay__get_post" ? data(url, "Ny text") : first, write, signal, load)).rejects.toThrow();
  expect(write).toHaveBeenCalledTimes(1);
});

it("will not choose an arbitrary image, other post, wrong page, test post or carousel", async () => {
  for (const prop of [{ id: "another" }, { platform: "123_789" }, { site: "annat" }, { account: "annan" }])
    expect(() => picturePost(data(url), { ...target, ...prop })).toThrow();
  expect(() => picturePost(data("https://example.org/bild"), target)).toThrow();
  const test = data(url);
  test.post.dryRun = true;
  expect(() => picturePost(test, target)).toThrow();
  test.post.dryRun = false;
  test.post.mediaItems.push({ type: "image", url });
  expect(() => picturePost(test, target)).toThrow();
  const review = vi.fn().mockResolvedValueOnce('{"complaint":true,"search":["polis","polisbil"]}')
    .mockResolvedValueOnce('{"reason":"Annat motiv.","recommend":1,"choices":[{"n":1,"label":"Fel","reason":"Ingen bild."}]}');
  await expect(comparePictures(target, post, "Fel bild", async () => [], review, signal, load)).rejects.toThrow();
});

it("keeps a suitable picture without offering a false choice or looking up unrelated comments", async () => {
  const read = vi.fn(async () => []);
  const review = vi.fn().mockResolvedValueOnce('{"complaint":false,"search":[]}')
    .mockResolvedValueOnce('{"complaint":true,"search":["polis","polisbil"]}')
    .mockResolvedValueOnce('{"reason":"Rätt motiv.","recommend":0,"choices":[]}');
  expect(await comparePictures(target, post, "Fin bild", read, review, signal, load)).toBeNull();
  expect(read).not.toHaveBeenCalled();
  const res = await comparePictures(target, post, "Fel bild", read, review, signal, load);
  expect(res?.text).toContain("Rätt motiv");
  expect(res?.decision).toBeUndefined();
});
