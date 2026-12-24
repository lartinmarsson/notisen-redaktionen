import { extractLinks } from "../links.js";

/**
 * R2: reads a web page the way a person does. The main content becomes compact markdown (headings, lists and
 * links, so the bot can follow pages) without scripts, menus, cookie banners, forms and footers. Contact details
 * from the dropped parts (phone, e-mail, org.nr) and the menu's links are kept on a line each. A small tolerant
 * HTML parser is enough for this; no dependencies.
 */

interface El {
  tag: string;
  attrs: Record<string, string>;
  children: Node[];
  parent: El | null;
}
type Node = El | string;

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
/** Elements whose content is never page text: skipped up to their end tag. */
const SKIP = new Set(["script", "style", "noscript", "textarea", "title", "template", "svg", "math", "iframe", "canvas", "object", "video", "audio", "select", "head"]);
/** An open <p> ends when one of these starts. */
const CLOSES_P = new Set([
  "address", "article", "aside", "blockquote", "details", "div", "dl", "fieldset", "figure", "footer", "form", "h1", "h2", "h3", "h4",
  "h5", "h6", "header", "hr", "main", "nav", "ol", "p", "pre", "section", "table", "ul",
]);
const BLOCK = new Set([
  "address", "article", "blockquote", "body", "center", "dd", "details", "div", "dl", "dt", "fieldset", "figcaption", "figure", "header",
  "hgroup", "html", "main", "p", "section", "summary", "table", "tbody", "tfoot", "thead", "caption",
]);
/** Dropped wherever they are. */
const DROP_TAGS = new Set(["nav", "aside", "form", "button", "dialog", "footer", "menu"]);
const DROP_ROLES = new Set(["navigation", "banner", "contentinfo", "complementary", "search", "dialog", "alertdialog", "menu", "menubar"]);
/** A class or id token that marks a menu, a cookie banner or other chrome. */
const NOISE_TOKEN =
  /cookie|consent|gdpr|^(nav|navbar|navigation|menu|main-?menu|site-?menu|mobile-?menu|breadcrumbs?|skip-?link|share|sharing|social|social-?share|newsletter|popup|modal|offcanvas|sidebar|site-?header|site-?footer)$/i;
/**
 * News-site boilerplate that sits inside <article>/<main>: related and recommended articles,
 * promos, ads, comments and paywall prompts. Ad words count only as the whole token (or with a
 * container suffix), so "ads-enabled" on a page wrapper is kept; a bare "paywall" or
 * "paywall-content" often holds the article itself and is kept too, only the prompt is dropped.
 */
const NEWS_NOISE_TOKEN =
  /^(ads?|advert(isement)?s?|ad-?(slot|unit|container|wrapper|box|banner|label)|paywall-?(prompt|banner|overlay|offer|box|message)|outbrain|taboola)$|(^|[-_])(related|recommend(ed|ations?)?|promo(tion)?s?|sponsored|comments?|most-?read|more-?stories)([-_]?(box|block|section|container|wrapper|list|area|widget|module|teasers?|articles?|posts?|content|links?|stories|items?))?$/i;
const CONSENT_TOKEN = /cookie|consent|gdpr/i;

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", laquo: "«", raquo: "»",
  rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", copy: "©", reg: "®", euro: "€", aring: "å", Aring: "Å", auml: "ä", Auml: "Ä",
  ouml: "ö", Ouml: "Ö", eacute: "é", Eacute: "É", uuml: "ü", Uuml: "Ü", middot: "·", bull: "•", shy: "",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+[0-9]*);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e] ?? ENTITIES[e.toLowerCase()] ?? m;
  });
}

const TOKEN = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\?[^>]*>|<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
const ATTR = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function parseAttrs(src: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of src.matchAll(ATTR)) {
    const name = m[1]!.toLowerCase();
    if (!(name in out)) out[name] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return out;
}

/** A forgiving parse: unknown end tags are ignored, unclosed elements end with their parent. */
export function parseHtml(html: string): El {
  const doc: El = { tag: "#document", attrs: {}, children: [], parent: null };
  let cur = doc;
  let last = 0;
  const text = (s: string) => {
    if (s) cur.children.push(decodeEntities(s));
  };
  const closeTo = (el: El) => {
    cur = el.parent ?? doc;
  };
  /** The nearest open element named `tag`, not looking past `stop`. */
  const open = (tag: string, stop: Set<string>): El | null => {
    for (let e: El | null = cur; e && e !== doc; e = e.parent) {
      if (e.tag === tag) return e;
      if (stop.has(e.tag)) return null;
    }
    return null;
  };
  const LIST_STOP = new Set(["ul", "ol", "menu"]);
  const DL_STOP = new Set(["dl"]);
  const ROW_STOP = new Set(["table", "thead", "tbody", "tfoot"]);
  const CELL_STOP = new Set(["tr", "table"]);
  const P_STOP = new Set(["button", "td", "th", "li", "table"]);
  TOKEN.lastIndex = 0;
  for (let m = TOKEN.exec(html); m; m = TOKEN.exec(html)) {
    text(html.slice(last, m.index));
    last = TOKEN.lastIndex;
    const name = m[2]?.toLowerCase();
    if (!name) continue; // comment, doctype, CDATA
    if (m[1]) {
      const el = open(name, new Set());
      if (el) closeTo(el);
      continue;
    }
    if (SKIP.has(name) && !/\/\s*$/.test(m[3] ?? "")) {
      const end = new RegExp(`</${name}\\s*>`, "ig");
      end.lastIndex = last;
      const found = end.exec(html);
      last = found ? end.lastIndex : html.length;
      TOKEN.lastIndex = last;
      continue;
    }
    if (CLOSES_P.has(name)) {
      const p = open("p", P_STOP);
      if (p) closeTo(p);
    }
    if (name === "li") {
      const li = open("li", LIST_STOP);
      if (li) closeTo(li);
    } else if (name === "dt" || name === "dd") {
      const d = open("dt", DL_STOP) ?? open("dd", DL_STOP);
      if (d) closeTo(d);
    } else if (name === "tr") {
      const tr = open("tr", ROW_STOP);
      if (tr) closeTo(tr);
    } else if (name === "td" || name === "th") {
      const c = open("td", CELL_STOP) ?? open("th", CELL_STOP);
      if (c) closeTo(c);
    }
    const el: El = { tag: name, attrs: parseAttrs(m[3] ?? ""), children: [], parent: cur };
    cur.children.push(el);
    if (!VOID.has(name) && !/\/\s*$/.test(m[3] ?? "")) cur = el;
  }
  text(html.slice(last));
  return doc;
}

function* elements(root: El): Generator<El> {
  for (const c of root.children) {
    if (typeof c === "string") continue;
    yield c;
    yield* elements(c);
  }
}

function find(root: El, pred: (e: El) => boolean): El | null {
  for (const e of elements(root)) if (pred(e)) return e;
  return null;
}

function tokens(e: El): string[] {
  return `${e.attrs.class ?? ""} ${e.attrs.id ?? ""}`.split(/\s+/).filter(Boolean);
}

function isHidden(e: El): boolean {
  return "hidden" in e.attrs || e.attrs["aria-hidden"] === "true" || /display\s*:\s*none|visibility\s*:\s*hidden/i.test(e.attrs.style ?? "");
}

function hasAncestor(e: El, tags: Set<string>): boolean {
  for (let p = e.parent; p; p = p.parent) if (tags.has(p.tag)) return true;
  return false;
}

const CONTENT = new Set(["article", "main"]);
const NEVER_DROP = new Set(["#document", "html", "body", "main", "article"]);

/** Menus, banners, forms, footers and hidden parts: not part of the page's text. */
function isNoise(e: El): boolean {
  if (NEVER_DROP.has(e.tag)) return false;
  if (isHidden(e)) return true;
  if (DROP_TAGS.has(e.tag)) return true;
  // A header inside an article or main holds its heading; the site's header does not.
  if (e.tag === "header") return !hasAncestor(e, CONTENT);
  const role = e.attrs.role?.toLowerCase();
  if (role && DROP_ROLES.has(role)) return true;
  return tokens(e).some((t) => NOISE_TOKEN.test(t) || NEWS_NOISE_TOKEN.test(t));
}

/** Visible text of an element, noise excluded (for choosing the main block). */
function textLength(root: El): number {
  let n = 0;
  const walk = (e: El) => {
    for (const c of e.children) {
      if (typeof c === "string") n += c.replace(/\s+/g, " ").trim().length;
      else if (!isNoise(c)) walk(c);
    }
  };
  walk(root);
  return n;
}

function rawText(e: El): string {
  return e.children.map((c) => (typeof c === "string" ? c : rawText(c))).join(" ");
}

/** The main content: <main>, a single <article>, or the block with most paragraph text; the whole body otherwise. */
function contentRoot(body: El): El {
  const total = textLength(body);
  const main = find(body, (e) => (e.tag === "main" || e.attrs.role === "main") && !isHidden(e));
  if (main && textLength(main) >= Math.min(200, total * 0.5)) return main;
  const articles = [...elements(body)].filter((e) => e.tag === "article" && !isHidden(e));
  if (articles.length === 1 && textLength(articles[0]!) >= Math.min(200, total * 0.5)) return articles[0]!;
  if (articles.length > 1) return body;
  // Densest block: paragraph text counts for its parent, half for the grandparent.
  const score = new Map<El, number>();
  for (const e of elements(body)) {
    if (e.tag !== "p" && e.tag !== "pre" && e.tag !== "blockquote") continue;
    if ([...ancestors(e)].some(isNoise)) continue;
    const len = rawText(e).replace(/\s+/g, " ").trim().length;
    if (len < 25) continue;
    if (e.parent) score.set(e.parent, (score.get(e.parent) ?? 0) + len);
    if (e.parent?.parent) score.set(e.parent.parent, (score.get(e.parent.parent) ?? 0) + len / 2);
  }
  let best: El | null = null;
  for (const [el, s] of score) if (!best || s > score.get(best)!) best = el;
  if (best && best !== body && textLength(best) >= total * 0.75) return best;
  return body;
}

function* ancestors(e: El): Generator<El> {
  for (let p = e.parent; p; p = p.parent) yield p;
}

/** Placeholder for list indentation, so that collapsing whitespace keeps it. */
const INDENT = "\u0001";

function oneLine(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function linkTarget(href: string | undefined, base: URL): string | null {
  if (!href) return null;
  try {
    const u = new URL(href.trim(), base);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    // An anchor on the page itself is no link to follow.
    if (u.hash && u.href.split("#")[0] === base.href.split("#")[0]) return null;
    return u.href;
  } catch {
    return null;
  }
}

function linkText(e: El, inner: string): string {
  const t = oneLine(inner).replace(/[[\]]/g, "");
  if (t) return t;
  const img = find(e, (x) => x.tag === "img" && !!x.attrs.alt?.trim());
  return oneLine(e.attrs["aria-label"] ?? e.attrs.title ?? img?.attrs.alt ?? "").replace(/[[\]]/g, "");
}

function renderLink(e: El, inner: string, base: URL): string {
  const target = linkTarget(e.attrs.href, base);
  const text = linkText(e, inner);
  if (!target) return inner;
  if (!text) return "";
  return text === target || text === e.attrs.href ? target : `[${text}](${target})`;
}

function render(node: Node, base: URL, depth: number, pre: boolean): string {
  if (typeof node === "string") return pre ? node : node.replace(/\s+/g, " ");
  const e = node;
  if (isNoise(e)) return "";
  const inner = (d = depth, p = pre) => e.children.map((c) => render(c, base, d, p)).join("");
  const tag = e.tag;
  if (/^h[1-6]$/.test(tag)) {
    const t = oneLine(inner());
    return t ? `\n\n${"#".repeat(Number(tag[1]))} ${t}\n\n` : "";
  }
  if (tag === "br") return "\n";
  if (tag === "hr") return "\n\n";
  if (tag === "img") return "";
  if (tag === "a") return renderLink(e, inner(), base);
  if (tag === "pre") return `\n\n${inner(depth, true)}\n\n`;
  if (tag === "ul" || tag === "ol") {
    // Whitespace between items is no text; each item starts its own line.
    const items = e.children.filter((c) => typeof c !== "string" || c.trim()).map((c) => render(c, base, depth + 1, pre));
    return `\n\n${items.join("")}\n\n`;
  }
  if (tag === "li") {
    const lines = inner()
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return "";
    const pad = INDENT.repeat(Math.max(0, depth - 1));
    // Nested list lines carry their own indentation; other continuation lines are indented under the item.
    const rest = lines.slice(1).map((l) => (l.startsWith(INDENT) ? l : `${pad}${INDENT}${l}`));
    return `\n${pad}- ${[lines[0]!, ...rest].join("\n")}`;
  }
  if (tag === "tr") {
    const cells = e.children
      .filter((c): c is El => typeof c !== "string" && (c.tag === "td" || c.tag === "th") && !isNoise(c))
      .map((c) => oneLine(render(c, base, depth, false)))
      .filter(Boolean);
    return cells.length ? `\n${cells.join(" | ")}` : "";
  }
  if (tag === "blockquote") {
    const t = inner().trim();
    return t ? `\n\n${t.split("\n").map((l) => `> ${l}`).join("\n")}\n\n` : "";
  }
  if (BLOCK.has(tag)) return `\n\n${inner()}\n\n`;
  return inner();
}

function tidy(md: string): string {
  return md
    .split("\n")
    .map((l) => l.replace(/[ \t\f\v\r ]+/g, " ").trim().replaceAll(INDENT, "  "))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// --- contact details ---------------------------------------------------------------------------------

// Scan only at token boundaries. Trying every suffix of a long identifier on
// the hub's event loop delays all bots, even on pages with no email address.
const EMAIL = /(?<![\p{L}\p{M}\p{N}._%+@-])[\p{L}\p{M}\p{N}._%+-]{1,64}@[\p{L}\p{M}\p{N}.-]{1,253}(?![\p{L}\p{M}\p{N}._@-])/gu;
const DOMAIN_LABEL = /^(?!-)[\p{L}\p{M}\p{N}-]{1,63}(?<!-)$/u;
const NOT_EMAIL_TLD = /\.(png|jpe?g|gif|webp|svg|css|js)$/i;
const PHONE = /(?<![\d+\w])(?:(?:\+46|0046)[\s -]*(?:\(0\)[\s -]*)?[1-9]|0[1-9])(?:[\s /-]?\d){5,9}(?!\d)/g;
const ORG_NR = /(?<![\d-])(\d{2}[2-9]\d{3}-\d{4})(?![\d-])/g;
const ORG_NR_LABELLED = /org(?:anisations)?\.?\s*-?\s*n(?:umme)?r\.?\s*:?\s*(\d{2}[2-9]\d{3})\s*-?\s*(\d{4})(?!\d)/gi;

function phoneDigits(p: string): string {
  return p.replace(/\(0\)/, "").replace(/^(\+46|0046)/, "0").replace(/\D/g, "");
}

export interface Contacts {
  phones: string[];
  emails: string[];
  orgNrs: string[];
}

/** Phone numbers (Swedish), e-mail addresses and org.nr in a text and in mailto:/tel: links. */
export function findContacts(text: string, hrefs: string[] = []): Contacts {
  const phones = new Map<string, string>();
  const emails = new Map<string, string>();
  const orgNrs = new Set<string>();
  const addPhone = (raw: string) => {
    const p = oneLine(raw);
    const d = phoneDigits(p);
    if (d.length < 8 || d.length > 10 || /^\d{2}-\d{2}-\d{4}$/.test(p)) return;
    if (!phones.has(d)) phones.set(d, p);
  };
  const addEmail = (raw: string) => {
    const e = raw.trim().replace(/^mailto:/i, "").split("?")[0]!;
    if (e.length > 254 || !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(e) || NOT_EMAIL_TLD.test(e)) return;
    const at = e.indexOf("@");
    const local = e.slice(0, at);
    if (Buffer.byteLength(local) > 64 || local.startsWith(".") || local.endsWith(".") || local.includes("..")) return;
    if (!e.slice(at + 1).split(".").every(label => DOMAIN_LABEL.test(label))) return;
    if (!emails.has(e.toLowerCase())) emails.set(e.toLowerCase(), e);
  };
  for (const h of hrefs) {
    try {
      if (/^mailto:/i.test(h)) addEmail(decodeURIComponent(h.split("?")[0]!));
      else if (/^tel:/i.test(h)) {
        const t = decodeURIComponent(h.slice(4)).trim();
        for (const m of t.matchAll(PHONE)) addPhone(m[0]);
      }
    } catch {
      // A malformed percent escape in one link must not discard the other contact details.
    }
  }
  if (text.includes("@")) {
    for (const m of text.matchAll(EMAIL)) {
      if (emails.size >= 4) break;
      addEmail(m[0].replace(/\.+$/, ""));
    }
  }
  for (const m of text.matchAll(PHONE)) addPhone(m[0]);
  for (const m of text.matchAll(ORG_NR)) orgNrs.add(m[1]!);
  for (const m of text.matchAll(ORG_NR_LABELLED)) orgNrs.add(`${m[1]}-${m[2]}`);
  return { phones: [...phones.values()].slice(0, 4), emails: [...emails.values()].slice(0, 4), orgNrs: [...orgNrs].slice(0, 2) };
}

export function contactLine(c: Contacts): string | null {
  const parts = [
    c.phones.length ? `telefon ${c.phones.join(", ")}` : null,
    c.emails.length ? `e-post ${c.emails.join(", ")}` : null,
    c.orgNrs.length ? `org.nr ${c.orgNrs.join(", ")}` : null,
  ].filter((p) => p !== null);
  return parts.length ? `Kontakt på sidan: ${parts.join("; ")}` : null;
}

// --- the page ----------------------------------------------------------------------------------------

const MAX_MENU_LINKS = 25;

export interface ReadablePage {
  title: string | null;
  description: string | null;
  /** The main content as markdown. */
  markdown: string;
  /** "Kontakt på sidan: …", or null when the page has none. */
  contact: string | null;
  /** Links from menus and footers that are not in the main content ("[Kontakt](https://…) · …"), or null. */
  menuLinks: string | null;
}

/** Extracts the readable part of an HTML page; `pageUrl` resolves relative links. */
export function extractPage(html: string, pageUrl: string): ReadablePage {
  const head = html.slice(0, 200_000);
  const title = oneLine(decodeEntities(head.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "")) || null;
  const metaDesc = [...head.matchAll(/<meta\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)]
    .map((m) => parseAttrs(m[1]!))
    .find((a) => /^(description|og:description)$/i.test(a.name ?? a.property ?? "") && a.content?.trim());
  const description = metaDesc ? oneLine(metaDesc.content!).slice(0, 400) : null;

  const doc = parseHtml(html);
  let base: URL;
  try {
    // <base> sits in <head>, which the parser skips.
    const baseTag = head.match(/<base\b((?:[^>"']|"[^"]*"|'[^']*')*)>/i)?.[1];
    const baseHref = baseTag ? parseAttrs(baseTag).href : undefined;
    base = new URL(baseHref || pageUrl, pageUrl);
  } catch {
    base = new URL(pageUrl);
  }
  const body = find(doc, (e) => e.tag === "body") ?? doc;
  const root = contentRoot(body);
  const markdown = tidy(render(root, base, 0, false));

  // Some pages put the footer after </body>. Read visible contact information there too, but skip hidden traps.
  const hrefs: string[] = [];
  const visible: string[] = [];
  const contacts = (e: El) => {
    if (isHidden(e)) return;
    if (e.tag === "a" && e.attrs.href) hrefs.push(e.attrs.href);
    for (const c of e.children) {
      if (typeof c === "string") visible.push(c);
      else contacts(c);
    }
  };
  contacts(doc);
  const contact = contactLine(findContacts(visible.join(" ").replace(/\s+/g, " "), hrefs));

  // Links in menus and footers, so the bot can go on to "Kontakt" or "Om oss".
  // Links already in the main text are not repeated (exact addresses: "/" is not "/projekt").
  const seen = new Set<string>(extractLinks(markdown));
  const menu: string[] = [];
  const collect = (e: El, dropped: boolean) => {
    if (menu.length >= MAX_MENU_LINKS || isHidden(e) || tokens(e).some((t) => CONSENT_TOKEN.test(t))) return;
    const inDropped = dropped || isNoise(e);
    if (e.tag === "a" && inDropped) {
      const target = linkTarget(e.attrs.href, base);
      const text = linkText(e, rawText(e)).slice(0, 60);
      if (target && text && !seen.has(target)) {
        seen.add(target);
        menu.push(`[${text}](${target})`);
      }
      return;
    }
    for (const c of e.children) if (typeof c !== "string") collect(c, inDropped);
  };
  collect(body, false);
  return { title, description, markdown, contact, menuLinks: menu.length ? menu.join(" · ") : null };
}

/** Splits a text in parts of about `size` characters, at a paragraph or line break when there is one. */
export function splitParts(text: string, size: number): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > size) {
    let cut = rest.lastIndexOf("\n\n", size);
    if (cut < size * 0.5) cut = rest.lastIndexOf("\n", size);
    if (cut < size * 0.5) cut = rest.lastIndexOf(" ", size);
    if (cut < size * 0.5) cut = size;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest || parts.length === 0) parts.push(rest);
  return parts;
}

/** Only narrow lookups. Preserve the normal reader for summaries, multiple questions and analysis. */
export function isFactLookup(question: string): boolean {
  return question.length <= 200 &&
    /^(?:när|var|vem|vilk(?:et|en) (?:datum|år|dag|månad|ort|kommun)|hur (?:många|mycket)|when|where|who|how (?:many|much))\s/iu.test(question) &&
    !/[?!.]\s*\S|[;:\n]|\b(?:och|eller|samt|varför|alla|samtliga|totalt|and|or|why|all|total)\b|sammanfatt|jämför|utveckl|analy[sz]|historik|summari[sz]|compar|kontakt|mejl|mail|telefon/iu.test(question);
}

/**
 * For a focused fact in long prose, keep the introduction, every mention of the matching
 * terms with surrounding paragraphs, and the end (including menu links). Never splice a
 * sentence or URL. Ambiguous matches, tables and corrections get the regular reading.
 */
export function factExcerpt(text: string, question: string): string | null {
  if (text.length < 16_000 || !isFactLookup(question) || !text.includes("\n\n") ||
    /^(?:\[|\{|<)|\||--- sida \d+ ---|rättelse|rättad|korriger|förtydlig|correction|clarification/iu.test(text)) return null;
  const lower = text.toLowerCase();
  if (lower.length !== text.length) return null;
  // Keep short place names (Åre), abbreviations and numbers too. A missing qualifier
  // makes a lexical match unsafe, so leave the surrounding context to the regular reader.
  const terms = question.match(/[\p{L}\d]+/gu) ?? [];
  const words = new Set(terms.slice(1).filter((w) => w.length >= 4 || /[\p{Lu}\d]/u.test(w)).map((w) => w.toLowerCase()));
  let first = text.length;
  let last = 0;
  let matches = 0;
  for (const word of words) {
    if (/^(?:många|mycket|vilket|vilken|finns|kommer|sidan|enligt|when|where|many|much|does|this|that|will|page)$/.test(word)) continue;
    const index = lower.indexOf(word);
    // “Åre” is not “året”, and “2028” may merely be part of a long identifier.
    if (index < 0 || /[\p{L}\d]/u.test(lower.charAt(index - 1) + lower.charAt(index + word.length))) return null;
    first = Math.min(first, index);
    last = Math.max(last, lower.lastIndexOf(word) + word.length);
    if (last - first > 6_000) return null;
    matches++;
  }
  if (matches < 2) return null;

  const intro = text.indexOf("\n\n", 600);
  const end = text.lastIndexOf("\n\n", text.length - 600);
  const start = text.lastIndexOf("\n\n", first - 2_000);
  const stop = text.indexOf("\n\n", last + 2_000);
  if (intro < 0 || end < 0) return null;
  const skipBefore = start > intro;
  const skipAfter = stop >= 0 && stop < end;
  if (!skipBefore && !skipAfter) return null;
  const excerpt = [
    ...(skipBefore ? [text.slice(0, intro)] : []),
    text.slice(skipBefore ? start + 2 : 0, skipAfter ? stop : text.length),
    ...(skipAfter ? [text.slice(end + 2)] : []),
  ].join("\n\n[…]\n\n");
  return excerpt.length <= Math.min(12_000, text.length * 0.6) ? excerpt : null;
}

/** The charset from the content type or the page's own <meta>, decoded; UTF-8 when unknown. */
export function decodeBody(body: Buffer, contentType: string): string {
  const fromHeader = contentType.match(/charset=["']?([\w-]+)/i)?.[1];
  const fromMeta = fromHeader ? null : body.subarray(0, 4096).toString("latin1").match(/<meta[^>]+charset=["']?([\w-]+)/i)?.[1];
  const charset = (fromHeader ?? fromMeta ?? "utf-8").toLowerCase();
  try {
    return new TextDecoder(charset).decode(body);
  } catch {
    return body.toString("utf8");
  }
}
