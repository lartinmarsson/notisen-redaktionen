import { expect, it, vi } from "vitest";
import type { CatalogEntry } from "../src/gateway/tool-search.js";
import { searchToolsTool } from "../src/gateway/tools/tool-search.js";
import type { ToolContext } from "../src/gateway/types.js";

function tools(slug: string, connector: string, count: number): CatalogEntry[] {
  return Array.from({ length: count }, (_, i) => ({
    name: `${slug}__search_${String(i).padStart(2, "0")}`, connector,
    description: "Search the news", params: [], toolClass: "read",
    review: i < 7 ? "reviewed" : i === 7 ? "changed" : "unreviewed",
  }));
}

async function search(catalog: CatalogEntry[], input: { query?: string; connector?: string }) {
  const catalogFor = vi.fn(async () => catalog);
  const ctx = { botId: "bot", ownerId: "owner", specOpts: { researchPart: true },
    app: { gateway: { catalogFor }, config: { toolSearch: { topK: 8 } } } } as unknown as ToolContext;
  const result = await searchToolsTool.execute(searchToolsTool.schema.parse(input), ctx);
  expect(catalogFor).toHaveBeenCalledTimes(1);
  expect(catalogFor).toHaveBeenCalledWith("bot", "owner", ctx.specOpts);
  if (typeof result === "string") throw Error("Expected a tool inventory");
  expect(result.search?.hits.map(hit => hit.name)).toEqual(result.foundTools);
  return result;
}

const leif = tools("leif", "Leif Redaktionen", 10);
const other = tools("archive", "Leif Arkiv", 12);

it("recognizes the joined spelling of a unique app, preserving exact names and catalog boundaries", async () => {
  const [entry] = tools("bildhantering", "Bild Notisen", 1);
  const upload = { ...entry!, name: "bildhantering__upload_image", toolClass: "write" as const,
    description: "Upload one article-exclusive image.", params: ["byline", "image_base64"] };
  const rest = tools("riks", "Riks Notisen", 12).map(row => ({
    ...row, description: "Search images by public_id", params: ["image", "public_id"],
  }));
  const catalog = [...rest, upload];
  const query = "Bildnotisen ladda upp bild arbetsyta public_id upload image workspace";
  expect((await search(catalog, { query })).foundTools?.[0]).toBe(upload.name);
  expect((await search(catalog, { connector: "Bildnotisen" })).foundTools).toEqual([upload.name]);
  expect((await search(rest, { connector: "Bildnotisen" })).foundTools).toEqual([]);
  const exact = tools("other", "Bildnotisen", 1);
  expect((await search([...catalog, ...exact], { connector: "Bildnotisen" })).foundTools).toEqual([exact[0]!.name]);
  const conflict = tools("duplicate", "Bild Not isen", 1);
  expect((await search([...catalog, ...conflict], { connector: "Bildnotisen" })).foundTools).toEqual([]);
});

it.each([
  { query: " LEIF " }, { query: "Leif Redaktionen" }, { connector: "leif" },
  { connector: "Leif Redaktionen", query: "alla verktyg" }, { connector: "leif", query: "Leif" },
])("lists the ten available tools of a single connector for %o", async (input) => {
  const result = await search([...other, ...leif].reverse(), input);
  expect(result.foundTools).toEqual(leif.map(tool => tool.name));
  expect(result.search?.hits.filter(hit => hit.reviewed)).toHaveLength(7);
  expect(result.text).toContain("ändrad sedan granskning");
  expect(result.text).toContain("ej granskad av admin");
  expect(result.text).not.toContain("Visar");
});

it("uses the filtered catalog only, keeps keyword searches bounded and signals truncation", async () => {
  const restricted = await search(leif.slice(0, 3), { connector: "leif" });
  expect(restricted.foundTools).toEqual(leif.slice(0, 3).map(tool => tool.name));
  const ranked = await search([...other, ...leif], { query: "search", connector: "leif" });
  expect(ranked.foundTools).toHaveLength(8);
  expect(ranked.foundTools?.every(name => name.startsWith("leif__"))).toBe(true);
  expect(ranked.text).toContain("Visar de 8 bästa träffarna");
  const large = await search(tools("news", "Nyheter", 20), { query: "Nyheter" });
  expect(large.foundTools).toHaveLength(12);
  expect(large.text).toContain("Visar 12 av 20");
});

it("does not expand a partial name, conflicting filter or collision between a slug and another app's name", async () => {
  expect((await search(leif, { query: "leif red" })).foundTools).toHaveLength(8);
  expect((await search([...other, ...leif], { query: "Leif Redaktionen", connector: "archive" })).foundTools
    ?.every(name => name.startsWith("archive__"))).toBe(true);
  expect((await search([...tools("other", "Leif", 3), ...leif], { query: "Leif" })).foundTools).toHaveLength(8);
  expect(searchToolsTool.schema.safeParse({ query: " ", connector: "" }).success).toBe(false);
});
