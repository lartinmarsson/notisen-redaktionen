import { and, eq, gte } from "drizzle-orm";
import type { DbOrTx } from "../db/client.js";
import { connectors, connectorTools, toolCalls } from "../db/schema.js";
import { badRequest, conflict } from "../lib/errors.js";

// Match only a labelled article, a publisher's article link or an explicit articleId.
// Never use the id of a Slack message, mail, reader, report or Facebook post.
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const named = /(?:^|[^\p{L}\d])(?:artikel(?:n|nummer|nr)?|article)(?:[\s_-]?id)?[.:#\s=-]+([\da-f-]+)(?![\p{L}\d_-])/giu;
const siteNumber = /(?:^|\s)[\p{L}-]+(?:nytt|direkt|idag)\s+#?(\d{5,12})(?![\p{L}\d_-])/giu;
const link = /(?:^|[\s(<\[])(https?:\/\/[^\s<>|)\]]+|\/[\p{L}\d_-]+\/[^\s<>|)\]]+)/giu;

function normalize(value: unknown): string | null {
  if (typeof value === "number" && Number.isSafeInteger(value)) value = String(value);
  if (typeof value !== "string") return null;
  if (uuid.test(value)) return value.toLowerCase();
  return /^\d{1,16}$/.test(value) ? value.replace(/^0+/, "") || null : null;
}

function articleLink(raw: string) {
  try {
    const url = new URL(raw, "https://relative.invalid");
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    const host = url.hostname.replace(/^www\./, "");
    if (host !== "relative.invalid" && !/(?:nytt|direkt|idag|^notisen)\.se$/.test(host)) return null;
    const number = normalize(/-(\d{5,12})[.,!;/]*$/.exec(url.pathname)?.[1]);
    return number ? { number, host } : null;
  } catch { return null; }
}

type ArticleText = { title: string; body: string; affects: string | null };

function references(t: ArticleText) {
  const text = [t.title, t.body, t.affects].join("\n");
  const links = Array.from(text.matchAll(link), m => articleLink(m[1]!)).filter(x => x !== null);
  const prose = text.replace(link, " ");
  const numbers = new Set(links.map(l => l.number));
  for (const re of [named, siteNumber]) {
    for (const m of prose.matchAll(re)) {
      const n = normalize(m[1]);
      if (n) numbers.add(n);
    }
  }
  return { numbers, links };
}

export function boardCaseKey(t: ArticleText & { articleId?: string }): string | null {
  const { numbers } = references(t);
  if (t.articleId !== undefined) {
    const n = normalize(t.articleId.trim());
    if (!n || (numbers.size && !numbers.has(n))) throw badRequest("Ange rätt artikelnummer eller artikelns UUID.");
    return "article:" + n;
  }
  // An overview of several articles isn't an exclusive claim on any one.
  return numbers.size === 1 ? "article:" + [...numbers][0] : null;
}

// A description alone is not proof of a read. Both worker and verifier
// need a successful check of this article in their own run, after changes.
export async function requireCaseRead(db: DbOrTx, post: ArticleText & { caseKey: string | null }, author: {
  runId: string; bot: { id: string };
}, since: Date) {
  if (!post.caseKey) return;
  const n = post.caseKey.slice("article:".length);
  const calls = await db.select({
    tool: toolCalls.tool, args: toolCalls.arguments, at: toolCalls.finishedAt, action: toolCalls.editorial,
    kind: toolCalls.toolClass, connectorId: toolCalls.connectorId, url: connectors.url,
    remote: connectors.kind, name: connectorTools.name, approved: connectorTools.reviewed,
    reviewedHash: connectorTools.reviewedHash, hash: connectorTools.contentHash,
  }).from(toolCalls)
    .leftJoin(connectors, eq(connectors.id, toolCalls.connectorId))
    .leftJoin(connectorTools, and(eq(connectorTools.connectorId, toolCalls.connectorId), eq(connectorTools.modelName, toolCalls.tool)))
    .where(and(eq(toolCalls.runId, author.runId), eq(toolCalls.botId, author.bot.id),
      eq(toolCalls.outcome, "ok"), gte(toolCalls.createdAt, since)));
  const lastChange = calls.reduce((time, call) => call.action && normalize(call.action.article) === n
    ? Math.max(time, call.at?.getTime() ?? Infinity) : time, since.getTime());
  const { links } = references(post);
  if (!calls.some(c => {
    if (c.kind !== "read" || !c.at || c.at.getTime() < lastChange) return false;
    if (c.tool === "web_fetch" && !c.connectorId && typeof c.args.url === "string") {
      const page = articleLink(c.args.url);
      return page?.number === n && page.host !== "relative.invalid" &&
        links.some(l => l.number === n && l.host === page.host);
    }
    if (!c.approved || !c.reviewedHash || c.reviewedHash !== c.hash || c.remote !== "remote") return false;
    if (c.url === "https://hub.notisen.se/api/mcp" && c.name === "article_get") return normalize(c.args.article ?? c.args.id) === n;
    if (c.url === "https://notisen.se/api/mcp" && c.name === "get_article") return normalize(c.args.id ?? c.args.article_id) === n;
    return false;
  })) throw conflict("Läs först tillbaka artikel " + n + " i HUB, Riks eller via artikelns länk i ärendet. Kontrollera resultatet och ange ditt underlag.");
}
