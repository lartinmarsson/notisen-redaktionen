import { and, desc, eq, gt, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import type { AppContext } from "../context.js";
import type { DbOrTx } from "../db/client.js";
import { bots, connectors, connectorTools, exchanges, messages, runs, toolCalls } from "../db/schema.js";
import { editorialOrigin, ownerDelegation } from "./editorial-origin.js";
import { hasRelayArticle } from "./relay-history.js";
import type { Invocation } from "./gateway.js";
import { type RegisteredTool, ToolError, ToolRefusal } from "./types.js";

type Target = { type: "post" | "facebook" | "article"; value: string } | { type: "case" };
type Args = Record<string, unknown>;
const postId = /^[a-f0-9]{24}$/;
const facebook = /^https:\/\/(?:www\.)?facebook\.com\/\d+\/posts\/\d+\/?$/;
const remove = /^(?:avpublicera|ta (?:bort|ner|ned)|plocka (?:bort|ner|ned)) /;

function articleUrl(value: unknown): string | null {
  if (typeof value !== "string" || !/^https:\/\/(?:[a-z0-9-]+\.)+se\/[a-z0-9_/-]+$/iu.test(value)) return null;
  return value.replace(/\/$/, "");
}

// Match a whole owner instruction, never a phrase found in a quote, report or tool output.
// A pronoun is only meaningful with a separate, authenticated receipt for that case.
export function removalRequest(text: string): Target | null {
  if (text.length > 600 || /[\p{C}\r\n]/u.test(text)) return null;
  const normal = text.normalize("NFC").trim().replace(/ +/g, " ").replace(/[.!]+$/, "");
  const line = /^kan du /iu.test(normal) ? normal.replace(/\?$/, "") : normal;
  const url = /https:\/\/[^ ]+$/.exec(line)?.[0];
  const command = (url ? line.slice(0, -url.length).trim() : line).toLocaleLowerCase("sv")
    .replace(/^(?:kan du (?:snälla )?|snälla |jag vill att du )/, "")
    .replace(/(?:,? tack| (?:snabbt(?: som fan)?|direkt|nu|omgående|genast|så snabbt som möjligt))+$/, "");
  if (!remove.test(command)) return null;
  const what = command.replace(remove, "");
  const post = /^(?:det (?:här )?)?(?:(?:facebook|fb)[ -]?)?(?:inlägget|posten)(?: (?:på|från) (?:facebook|fb))?$/;
  if (url) {
    if (!post.test(what.replace(/ för (?:den här )?artikeln:?$/, "").replace(/:$/, ""))) return null;
    if (facebook.test(url)) return { type: "facebook", value: url.replace(/\/$/, "") };
    const article = articleUrl(url);
    return article && /(?:facebook|fb|för artikeln)/.test(what) ? { type: "article", value: article } : null;
  }
  const exact = /^(?:(?:(?:facebook|fb)[ -]?)?(?:inlägget|posten) )?(?:(?:med )?relay[ -]?id:? )?([a-f0-9]{24})$/.exec(what);
  if (exact) return { type: "post", value: exact[1]! };
  if (post.test(what) ||
    /^(?:den här )?artikeln(?: och| även)? (?:på |från )?(?:facebook|fb)(?:[ -]?(?:inlägget|posten))?$/u.test(what) ||
    /^(?:omgående |snabbt |direkt |nu )?och be (?:rille|relay) (?:att )?ta (?:bort|ned|ner)(?: (?:det|inlägget))?$/.test(what)) {
    return { type: "case" };
  }
  return null;
}

export async function unpublishedArticle(db: DbOrTx, runId: string) {
  // The target comes from a successful CMS action in this owner's run, not the bot's summary.
  const calls = await db.select({ args: toolCalls.arguments }).from(toolCalls)
    .innerJoin(connectors, eq(connectors.id, toolCalls.connectorId))
    .innerJoin(connectorTools, and(eq(connectorTools.connectorId, connectors.id), eq(connectorTools.modelName, toolCalls.tool)))
    .where(and(eq(toolCalls.runId, runId), eq(toolCalls.outcome, "ok"), eq(connectors.kind, "remote"),
      eq(connectors.url, "https://hub.notisen.se/api/mcp"), eq(connectorTools.name, "article_publish"),
      eq(connectorTools.reviewed, true), eq(connectorTools.contentHash, connectorTools.reviewedHash))).limit(2);
  if (calls.length !== 1 || calls[0]!.args.published !== false) return null;
  const value = articleUrl(calls[0]!.args.article);
  return value ? { type: "article" as const, value } : null;
}

// A fresh private "ta bort inlägget" can refer to the immediately preceding
// case sent to this bot, only if a single refused post and its CMS link agree.
async function previousCase(db: DbOrTx, inv: Invocation, id: string, before: Date, connectorId: string) {
  const [last] = await db.select({ exchangeId: messages.exchangeId, kind: messages.kind, from: messages.senderBotId })
    .from(messages).where(and(eq(messages.threadId, inv.threadId), lt(messages.createdAt, before),
      gt(messages.createdAt, new Date(before.getTime() - 15 * 60_000))))
    .orderBy(desc(messages.createdAt), desc(messages.id)).limit(1);
  if (!last?.exchangeId || last.kind !== "bot_question" || !last.from) return null;
  const rows = await db.select({ parent: runs.id, text: messages.text, args: toolCalls.arguments })
    .from(exchanges).innerJoin(runs, eq(runs.id, exchanges.askerRunId))
    .innerJoin(bots, and(eq(bots.id, runs.botId), eq(bots.ownerId, inv.ownerId), eq(bots.archived, false)))
    .innerJoin(messages, and(eq(messages.id, runs.triggerMessageId), eq(messages.runId, runs.id), eq(messages.kind, "chat"),
      eq(messages.senderType, "user"), eq(messages.senderUserId, inv.ownerId), isNull(messages.slack),
      eq(messages.superseded, false), eq(messages.steered, false)))
    .innerJoin(toolCalls, eq(toolCalls.runId, exchanges.targetRunId))
    .where(and(eq(exchanges.id, last.exchangeId), eq(exchanges.kind, "ask"), eq(exchanges.status, "answered"),
      eq(exchanges.askerBotId, last.from), eq(exchanges.targetBotId, inv.botId), eq(exchanges.depth, 1),
      eq(exchanges.askerOwnerId, inv.ownerId), eq(exchanges.targetOwnerId, inv.ownerId),
      eq(runs.trigger, "message"), isNull(runs.groupId), eq(runs.botId, last.from), eq(runs.status, "completed"),
      eq(toolCalls.botId, inv.botId), eq(toolCalls.connectorId, connectorId), eq(toolCalls.tool, inv.call.name),
      eq(toolCalls.outcome, "refused"))).limit(2);
  const only = rows[0];
  if (!only || rows.length !== 1 || only.args.postId !== id || removalRequest(only.text)?.type !== "case") return null;
  return unpublishedArticle(db, only.parent);
}

async function authorizedTarget(db: DbOrTx, inv: Invocation, id: string, connectorId: string) {
  if (inv.untrustedMail || inv.slack || inv.preApproved || inv.scan || inv.reflection || inv.researchPart ||
      inv.newsScoped || inv.signal.aborted) return null;
  if (inv.exchange) {
    const source = await ownerDelegation(db, inv);
    if (!source) return null;
    const target = removalRequest(source.text);
    return target?.type === "case" ? unpublishedArticle(db, source.runId) : target;
  }
  if (!inv.humanSourceMessageId || await editorialOrigin(db, inv) !== "owner") return null;
  const [order] = await db.select({ text: messages.text, at: messages.createdAt }).from(messages)
    .innerJoin(runs, eq(runs.triggerMessageId, messages.id))
    .where(and(eq(messages.id, inv.humanSourceMessageId), eq(runs.id, inv.runId),
      sql`${runs.untrustedMail} is not true`));
  if (!order) return null;
  const [later] = await db.select({ id: messages.id }).from(messages).where(and(
    eq(messages.threadId, inv.threadId), eq(messages.senderType, "user"), ne(messages.id, inv.humanSourceMessageId),
    or(eq(messages.runId, inv.runId), gt(messages.createdAt, order.at)))).limit(1);
  if (later) return null;
  const target = removalRequest(order.text);
  if (target?.type !== "case") return target;
  return await unpublishedArticle(db, inv.runId) ?? previousCase(db, inv, id, order.at, connectorId);
}

function object(raw: unknown): Args {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Args : {};
}

export function relayPost(text: string, id: string, target: Target | { type: "statusArticle"; value: string }) {
  let data: Args;
  try { data = object(JSON.parse(text)); } catch { return null; }
  const post = object(data.post);
  if (data.error || data.ok === false || data.success === false || (post.id ?? post._id) !== id ||
      (post._id !== undefined && post._id !== id) || post.dryRun ||
      !Array.isArray(post.platforms) || post.platforms.length !== 1) return null;
  const item = object(post.platforms[0]);
  if (item.platform !== "facebook" || target.type === "case") return null;
  // Older link posts store the article in post.link. This wider match is read-only.
  if (target.type === "statusArticle" && !hasRelayArticle(post, item, target.value)) return null;
  if (target.type === "post" && target.value !== id) return null;
  if (target.type === "facebook" && (typeof item.platformPostUrl !== "string" ||
      item.platformPostUrl.replace(/\/$/, "") !== target.value)) return null;
  if (target.type === "article") {
    const comment = object(item.platformSpecificData).firstComment ?? post.firstComment;
    const links = typeof comment === "string" ? comment.match(/https?:\/\/\S+/gu) : null;
    const slug = object(item.accountId).slug;
    if (links?.length !== 1 || articleUrl(links[0]) !== target.value ||
        typeof slug !== "string" || !/^[a-z0-9-]+$/.test(slug) ||
        new URL(target.value).hostname.replace(/^www\./, "") !== slug + ".se") return null;
  }
  if (post.status === "cancelled" && item.status === "cancelled") return "removed";
  return post.status === "published" && item.status === "published" && !item.removedFromPlatformAt ? "live" : null;
}

const busy = new Set<string>();
const denied = "Inget togs bort. Jag kunde inte koppla din order till ett enda Facebookinlägg. En direkt order med inläggets Facebook-länk eller Relay-id identifierar det.";
const unknown = "Relay har inte bekräftat borttagningen. Kontrollera status med get_post innan du gör något mer. Säg tydligt att utfallet är okänt.";

// This wrapper runs inside the normal gateway audit, with the owner's own connection.
// A platform receipt, never the model's description, decides success.
export function checkedRemoval(app: AppContext, inv: Invocation, tool: RegisteredTool): RegisteredTool {
  const connectorId = tool.connector!.id;
  return { ...tool, execute: async (args, ctx) => {
    const id = args.postId;
    if (typeof id !== "string" || !postId.test(id) || args.confirm !== true ||
        Object.keys(args).some(key => key !== "postId" && key !== "confirm")) {
      throw new ToolRefusal("Inget togs bort. Avpublicering kräver ett enda postId och confirm=true vid en uttrycklig order.");
    }
    const key = connectorId + ":" + id;
    if (busy.has(key) || busy.has(inv.runId)) throw new ToolRefusal("En borttagning pågår redan.");
    busy.add(key);
    busy.add(inv.runId);
    try {
      const target = await authorizedTarget(app.db, inv, id, connectorId);
      if (!target || (target.type === "post" && target.value !== id)) throw new ToolRefusal(denied);
      const [reader] = await app.db.select({ name: connectorTools.modelName }).from(connectorTools)
        .where(and(eq(connectorTools.connectorId, connectorId), eq(connectorTools.name, "get_post")));
      const read = reader && await app.connectors.resolveForBot(inv.botId, inv.ownerId, reader.name);
      const readRule = read && await app.gateway.effectiveRule(inv.botId, read.tool);
      if (!read || read.needsAuth || read.refusal || read.tool.connector?.id !== connectorId ||
          read.tool.connector.relay !== "get_post" || read.tool.toolClass !== "read" || read.tool.categories.length ||
          !readRule?.enabled || readRule.rule !== "allow" || inv.skill?.askTools.includes(reader!.name)) {
        throw new ToolRefusal("Inget togs bort. Boten behöver behörighet att kontrollera inlägget med Relays granskade get_post.");
      }
      const check = async () => {
        const out = await read.tool.execute({ postId: id }, ctx);
        return relayPost(typeof out === "string" ? out : out.text, id, target);
      };
      const before = await check();
      if (before === "removed") return "Relay visar redan inlägget som borttaget på Facebook. Inget nytt försök gjordes.";
      if (before !== "live") throw new ToolRefusal("Inget togs bort. Relays uppgifter om sida, publicering och inlägg kunde inte verifieras mot uppdraget.");
      const [attempted] = await app.db.select({ id: toolCalls.id }).from(toolCalls).where(and(
        eq(toolCalls.runId, inv.runId), eq(toolCalls.connectorId, connectorId), eq(toolCalls.tool, tool.name),
        inArray(toolCalls.outcome, ["ok", "error", "aborted"]))).limit(1);
      if (attempted) throw new ToolRefusal("Uppdraget har redan gjort ett försök. Kontrollera resultatet i Relay.");
      // Resample owner, current access, tool review, and cancellation after the remote read.
      const current = await app.connectors.resolveForBot(inv.botId, inv.ownerId, tool.name);
      const rule = current && await app.gateway.effectiveRule(inv.botId, current.tool);
      const [bot] = await app.db.select({ id: bots.id }).from(bots).where(and(eq(bots.id, inv.botId),
        eq(bots.ownerId, inv.ownerId), eq(bots.autonomy, "free"), eq(bots.archived, false), eq(bots.paused, false)));
      const latest = await authorizedTarget(app.db, inv, id, connectorId);
      if (!bot || !latest || latest.type !== target.type || latest.value !== target.value ||
          !current || current.needsAuth || current.refusal || current.tool.connector?.id !== connectorId ||
          current.tool.connector.relay !== "unpublish_post" || current.tool.connector.reviewedHash !== tool.connector!.reviewedHash ||
          !rule?.enabled || !rule.isDefault || !removalClass(current.tool)) throw new ToolRefusal("Inget togs bort. Uppdraget eller behörigheten har ändrats.");
      inv.signal.throwIfAborted();
      try {
        await current.tool.execute({ postId: id, confirm: true }, ctx);
      } catch (error) {
        if (inv.signal.aborted) throw error;
        // A timeout may happen after a successful deletion. Read back, do not replay.
        if (await check().catch(() => null) !== "removed") throw new ToolError(unknown);
        return "Relay bekräftar efter kontroll att inlägget är borttaget från Facebook.";
      }
      if (await check().catch(() => null) !== "removed") throw new ToolError(unknown);
      return "Relay bekräftar att inlägget är borttaget från Facebook.";
    } finally {
      busy.delete(key);
      busy.delete(inv.runId);
    }
  } };
}

export function removalClass(tool: RegisteredTool) {
  return tool.connector?.relay === "unpublish_post" && tool.reviewed === true && tool.toolClass === "write" &&
    tool.categories.includes("delete") && tool.categories.every(c => c === "send_external" || c === "delete");
}
