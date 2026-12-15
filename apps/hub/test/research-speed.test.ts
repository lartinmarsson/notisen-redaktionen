import { describe, expect, it, vi } from "vitest";
import { RecentReads, reusableResponse, WebReads } from "../src/gateway/web-reads.js";
import { extractPage } from "../src/gateway/tools/page-reader.js";
import { contactResult, directContacts, type FetchedPage } from "../src/gateway/tools/web-fetch.js";

describe("public web reads", () => {
  it("extracts evidence and flags conflicts without treating a company match as proof of identity", () => {
    const page = { url: "https://firma.test", title: null, truncated: false, description: null, contact: null, menuLinks: null,
      text: "Org.nr 556677-8899. Försäljningschef Anna Test · anna@firma.test" };
    expect(contactResult(page, "5566778899")).toContain("Org.nr stämmer");
    expect(contactResult(page, "556677-8899")).toContain("Försäljningschef Anna Test");
    expect(contactResult(page, "556677-8822")).toContain("Konflikt");
    expect(contactResult({ ...page, text: page.text + " Org.nr 556677-8822" }, "5566778899")).toContain("Konflikt");
    expect(contactResult({ ...page, text: "" }, "5566778899")).toContain("obekräftad");
    expect(directContacts("Hitta mejladresser på sidan.")).toBe(true);
    expect(directContacts("Visa e-post till styrelsen")).toBe(false);
    expect(directContacts("Vad är kontaktpersonens roll?")).toBe(false);
  });

  it("only keeps responses fresh for at least the local reuse window", () => {
    expect(reusableResponse({ "cache-control": "max-age=300, public", age: "30" })).toBe(true);
    expect(reusableResponse({ "cache-control": "max-age=300, private" })).toBe(false);
    expect(reusableResponse({ "cache-control": "max-age=70", age: "20" })).toBe(false);
    expect(reusableResponse({ "cache-control": "no-store" })).toBe(false);
    expect(reusableResponse({ expires: "0" })).toBe(false);
    expect(reusableResponse({ "set-cookie": ["id=demo"] })).toBe(false);
  });

  it("a late failure cannot evict a newer forced read", async () => {
    const web = new WebReads();
    let reject!: (e: Error) => void;
    const first = web.searches.get("A", false, () => new Promise((_, fail) => { reject = fail; }));
    expect(await web.searches.get("A", true, async () => "fresh")).toBe("fresh");
    reject(new Error("timeout"));
    await expect(first).rejects.toThrow("timeout");
    expect(await web.searches.get("A", false, async () => "retry")).toBe("fresh");
  });

  it("retries after an error, expires entries and evicts old ones", async () => {
    const reads = new RecentReads<string>(2, 1000, () => true);
    const time = vi.spyOn(Date, "now").mockReturnValue(500);
    try {
      await expect(reads.get("A", false, async () => { throw Error("offline"); })).rejects.toThrow("offline");
      const read = (key: string, value: string) => reads.get(key, false, async () => value);
      expect(await read("A", "1")).toBe("1");
      expect(await read("A", "2")).toBe("1");
      time.mockReturnValue(1500);
      expect(await read("A", "2")).toBe("2");
      await read("B", "3");
      await read("C", "4");
      expect(await read("A", "5")).toBe("5");
    } finally {
      time.mockRestore();
    }
  });

  it("does not keep oversized or restricted pages or share across run contexts", async () => {
    const web = new WebReads();
    const page: FetchedPage = { url: "https://firma.test", text: "", title: null, truncated: false, description: null, contact: null, menuLinks: null };
    const load = vi.fn(async () => page);
    await web.pages.get("A", false, async () => ({ ...page, reuse: false }));
    await web.pages.get("A", false, load);
    await web.pages.get("B", false, async () => ({ ...page, text: "a".repeat(300_000) }));
    await web.pages.get("B", false, load);
    await new WebReads().pages.get("A", false, load);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("shares one in-flight reading only for the same public page object, run, question and enabled model", async () => {
    const web = new WebReads();
    const page: FetchedPage = { url: "https://firma.test", text: "Kort text", title: null, truncated: false, description: null, contact: null, menuLinks: null, reuse: true };
    const read = vi.fn(async () => "Citat");
    const ask = () => web.readQuestion(page, "Lätt", "Vem?", read);
    await expect(Promise.all([ask(), ask()])).resolves.toEqual(["Citat", "Citat"]);
    await ask();
    expect(read).toHaveBeenCalledTimes(1);
    await web.readQuestion(page, "Lätt", "Var?", read);
    await web.readQuestion(page, "Standard", "Vem?", read);
    await web.readQuestion({ ...page }, "Lätt", "Vem?", read); // same URL after an explicit refresh
    await new WebReads().readQuestion(page, "Lätt", "Vem?", read);
    expect(read).toHaveBeenCalledTimes(5);
  });

  it("skips restricted pages and retries failed, empty and oversized readings", async () => {
    const web = new WebReads();
    const page: FetchedPage = { url: "https://firma.test", text: "Kort text", title: null, truncated: false, description: null, contact: null, menuLinks: null };
    const restricted = { ...page, reuse: false };
    const read = vi.fn(async () => "Citat");
    await Promise.all([1, 2].map(() => web.readQuestion(restricted, "Lätt", "Vem?", read)));
    await web.readQuestion(restricted, "Lätt", "Vem?", read);
    expect(read).toHaveBeenCalledTimes(3);
    const ask = (fn: () => Promise<string | null>) => web.readQuestion(page, "Lätt", "Vem?", fn);
    await expect(ask(async () => { throw Error("offline"); })).rejects.toThrow("offline");
    expect(await ask(async () => null)).toBeNull();
    expect(await ask(async () => "a".repeat(12_001))).toHaveLength(12_001);
    expect(await ask(read)).toBe("Citat");
    expect(read).toHaveBeenCalledTimes(4);
  });

  it("keeps literal contacts, ignores hidden and broken links and offers only relevant same-origin pages", () => {
    const url = "https://firma.test/start";
    const page = extractPage(`<body><nav><a href="/kontakt">Kontakt</a><a href="https://annan.test">Personal</a>
      <a href="/ovrigt">Butik</a></nav><p hidden>trap@firma.test</p></body>
      <footer><a href="mailto:%zz">Trasig</a><a href="mailto:hej%40firma.test?subject=Hej">Mejl</a></footer>`, url);
    const text = contactResult({ ...page, text: page.markdown, url, truncated: false });
    expect(text).toContain("hej@firma.test");
    expect(text).toContain("https://firma.test/kontakt");
    expect(text).not.toMatch(/trap|annan|ovrigt|%zz/);
  });
});
