import { and, desc, eq, gt, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { reportContext, reportTakedown } from "../automation/report-context.js";
import type { AppContext } from "../context.js";
import type { DbOrTx } from "../db/client.js";
import { bots, connectors, connectorTools, exchanges, messages, reportCases, runs, toolCalls } from "../db/schema.js";
import { editorialOrigin, ownerDelegation } from "./editorial-origin.js";
import { hasRelayArticle } from "./relay-history.js";
import { olderDuplicateRequest } from "./relay-duplicate-command.js";
import { confirmedRemoval } from "./relay-followup.js";
import { ownerPickedRemoval } from "./relay-choice.js";
import { duplicatePair, recentDuplicate } from "./relay-duplicates.js";
import type { Invocation } from "./gateway.js";
import { type RegisteredTool, ToolError, ToolRefusal } from "./types.js";

type Target = { type: "post" | "facebook" | "article"; value: string } | { type: "case" };
type Args = Record<string, unknown>;
const postId = /^[a-f0-9]{24}$/;
const facebook = /^https:\/\/(?:www\.)?facebook\.com\/(?:\d+|[a-zA-Z0-9._-]+)\/posts\/(?:\d+|pfbid[a-zA-Z0-9]+)\/?$/;
const remove = /^(?:avpublicera|radera|ta (?:bort|ner|ned)|plocka (?:bort|ner|ned))(?: |$)/;

function permalink(value: unknown): string | null {
  if (typeof value !== "string" || !facebook.test(value)) return null;
  return value.replace("https://www.facebook.com/", "https://facebook.com/").replace(/\/$/, "");
}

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
  const url = / https:\/\/[^ ]+$/.exec(line)?.[0].trim();
  const command = (url ? line.slice(0, -url.length).trim() : line).toLocaleLowerCase("sv")
    .replace(/^(?:kan du (?:snälla )?|snälla |jag vill att du )/, "")
    .replace(/(?:,? tack| (?:snabbt(?: som fan)?|direkt|nu|omgående|genast|så snabbt som möjligt))+$/, "");
  if (!remove.test(command)) return null;
  const what = command.replace(remove, "");
  const post = /^(?:det (?:här )?)?(?:(?:facebook|fb)[ -]?)?(?:inlägget|posten)(?: (?:på|från) (?:facebook|fb))?$/;
  if (url) {
    if (what && !post.test(what.replace(/ för (?:den här )?artikeln:?$/, "").replace(/:$/, ""))) return null;
    const link = permalink(url);
    if (link) return { type: "facebook", value: link };
    const article = articleUrl(url);
    return article && /(?:facebook|fb|för artikeln)/.test(what) ? { type: "article", value: article } : null;
  }
  const exact = /^(?:(?:(?:facebook|fb)[ -]?)?(?:inlägget|posten) )?(?:(?:med )?relay[ -]?id:? )?([a-f0-9]{24})$/.exec(what);
  if (exact) return { type: "post", value: exact[1]! };
  // The owner must explicitly order the second takedown as well. A request
  // to notify Relay or to check a post is not an instruction to remove it.
  if (reportTakedown(command) === "both") return { type: "case" };
  if (post.test(what) ||
    /^(?:den här )?artikeln(?: och| även)? (?:på |från )?(?:facebook|fb)(?:[ -]?(?:inlägget|posten))?$/u.test(what) ||
    /^(?:omgående |snabbt |direkt |nu )?och be (?:rille|relay) (?:att )?ta (?:bort|ned|ner)(?: (?:det|inlägget))?$/.test(what)) {
    return { type: "case" };
  }
  return null;
}

export async function unpublishedArticle(db: DbOrTx, runId: string) {
  // The target comes from a successful CMS action in this owner's run, not the bot's summary.
  const calls = await db.select({
    args: toolCalls.arguments, botId: toolCalls.botId, ownerId: messages.senderUserId,
    report: reportCases.id, orderedAt: messages.createdAt, at: toolCalls.createdAt,
    finished: toolCalls.finishedAt,
  }).from(toolCalls)
    .innerJoin(runs, and(eq(runs.id, toolCalls.runId), eq(runs.botId, toolCalls.botId)))
    .leftJoin(messages, eq(messages.id, runs.triggerMessageId))
    .leftJoin(reportCases, eq(reportCases.messageId, messages.replyToId))
    .innerJoin(connectors, eq(connectors.id, toolCalls.connectorId))
    .innerJoin(connectorTools, and(eq(connectorTools.connectorId, connectors.id), eq(connectorTools.modelName, toolCalls.tool)))
    .where(and(eq(toolCalls.runId, runId), eq(toolCalls.outcome, "ok"), eq(connectors.kind, "remote"),
      eq(connectors.url, "https://hub.notisen.se/api/mcp"), eq(connectorTools.name, "article_publish"),
      eq(connectorTools.reviewed, true), eq(connectorTools.contentHash, connectorTools.reviewedHash))).limit(2);
  const call = calls[0];
  if (!call || calls.length !== 1 || call.args.published !== false) return null;
  const url = articleUrl(call.args.article);
  if (!call.report) return url ? { type: "article" as const, value: url } : null;

  // A report reply can identify a UUID only through the server's signed-off
  // snapshot. An explicit URL must match that same snapshot. Neither the bot's
  // handoff text nor another article in the conversation can supply the target.
  if (!call.orderedAt || !call.finished || call.at < call.orderedAt) return null;
  const card = await reportContext(db, runId);
  if (card?.order !== "both" || card.ownerId !== call.ownerId || card.botId !== call.botId) return null;
  const value = articleUrl(card.article.url);
  if (!value || !/^\d+$/u.test(card.article.externalId) || !value.endsWith("-" + card.article.externalId) ||
      (call.args.article !== card.article.id && url !== value)) return null;
  return { type: "article" as const, value };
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
  const [order] = await db.select({ text: messages.text, at: messages.createdAt, reply: messages.replyToId, files: messages.files }).from(messages)
    .innerJoin(runs, eq(runs.triggerMessageId, messages.id))
    .where(and(eq(messages.id, inv.humanSourceMessageId), eq(runs.id, inv.runId),
      sql`${runs.untrustedMail} is not true`));
  if (!order) return null;
  const [later] = await db.select({ id: messages.id }).from(messages).where(and(
    eq(messages.threadId, inv.threadId), eq(messages.senderType, "user"), ne(messages.id, inv.humanSourceMessageId),
    or(eq(messages.runId, inv.runId), gt(messages.createdAt, order.at)))).limit(1);
  if (later) return null;
  if (inv.relayRemoval?.choiceId) {
    return !order.files?.length && await ownerPickedRemoval(db, inv, inv.relayRemoval.choiceId, id)
      ? { type: "post" as const, value: id } : null;
  }
  if (!order.reply && !order.files?.length) {
    const confirmed = await confirmedRemoval(db, inv, connectorId, order.at, order.text);
    if (confirmed) return { type: "post" as const, value: confirmed };
  }
  const older = olderDuplicateRequest(order.text);
  if (older && !order.reply && !order.files?.length) return recentDuplicate(db, inv, connectorId, older.value, order.at);
  const target = removalRequest(order.text);
  if (target?.type !== "case") return target;
  return await unpublishedArticle(db, inv.runId) ?? (order.reply ? null : previousCase(db, inv, id, order.at, connectorId));
}

function object(raw: unknown): Args {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Args : {};
}

export function relayPost(text: string, id: string, target: Target | { type: "statusArticle"; value: string }) {
  let data: Args;
  try { data = object(JSON.parse(text)); } catch { return null; }
  const post = object(data.post);
  if (data.error || data.isError || data.truncated || post.isError || post.truncated ||
      data.ok === false || data.success === false || (post.id ?? post._id) !== id ||
      (post._id !== undefined && post._id !== id) || post.dryRun ||
      !Array.isArray(post.platforms) || post.platforms.length !== 1) return null;
  const item = object(post.platforms[0]);
  if (item.truncated || item.isError || item.platform !== "facebook" || target.type === "case") return null;
  // Older link posts store the article in post.link. This wider match is read-only.
  if (target.type === "statusArticle" && !hasRelayArticle(post, item, target.value)) return null;
  if (target.type === "post" && target.value !== id) return null;
  if (target.type === "facebook" && permalink(item.platformPostUrl) !== target.value) return null;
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
export const removalReceipts = {
  already: "Relay visar redan inlägget som borttaget på Facebook. Inget nytt försök gjordes.",
  checked: "Relay bekräftar efter kontroll att inlägget är borttaget från Facebook.",
  removed: "Relay bekräftar att inlägget är borttaget från Facebook.",
} as const;
// An explicit Allow still requires the same authenticated owner, verified target and readback.
export function removalRule(rule: { enabled: boolean; isDefault: boolean; rule: string }) {
  return rule.enabled && (rule.isDefault || rule.rule === "allow");
}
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
      const read = async (op: "list_posts" | "get_post", params: Args) => {
        const [reader] = await app.db.select({ name: connectorTools.modelName }).from(connectorTools)
          .where(and(eq(connectorTools.connectorId, connectorId), eq(connectorTools.name, op)));
        const resolved = reader && await app.connectors.resolveForBot(inv.botId, inv.ownerId, reader.name);
        const rule = resolved && await app.gateway.effectiveRule(inv.botId, resolved.tool);
        if (!resolved || resolved.needsAuth || resolved.refusal || resolved.tool.connector?.id !== connectorId ||
            resolved.tool.connector.relay !== op || resolved.tool.toolClass !== "read" || resolved.tool.categories.length ||
            !rule?.enabled || rule.rule !== "allow" || inv.skill?.askTools.includes(reader!.name)) {
          throw new ToolRefusal("Behörighet saknas för att kontrollera inlägget med Relays " + op + ".");
        }
        inv.signal.throwIfAborted();
        const out = await resolved.tool.execute(params, { ...ctx, relayStatusRead: true });
        return typeof out === "string" ? out : out.text;
      };
      let pair: ReturnType<typeof duplicatePair> = null;
      if (target.type === "older") {
        const raw = await read("list_posts", { accountId: target.slug, full: true, sortBy: "created-desc",
          dateFrom: new Date(target.first.at.getTime() - 5000).toISOString(),
          dateTo: new Date(Date.now() + 5000).toISOString(), page: 1, limit: 10 });
        try { pair = duplicatePair(target, id, JSON.parse(raw)); } catch { /* incomplete response */ }
        if (!pair) throw new ToolRefusal("Inget togs bort. Jag kunde inte verifiera att valt id är den äldre dubbletten på rätt Facebook-sida.");
      }
      const check = async () => {
        if (target.type !== "older") return relayPost(await read("get_post", { postId: id }), id, target);
        if (!pair) return null;
        const [old, newer] = await Promise.all([read("get_post", { postId: id }), read("get_post", { postId: pair.newer })]);
        const status = relayPost(old, id, { type: "post", value: id });
        if (!status || relayPost(newer, pair.newer, { type: "post", value: pair.newer }) !== "live") return null;
        return pair.matches(JSON.parse(old), false) && pair.matches(JSON.parse(newer), true) ? status : null;
      };
      const before = await check();
      if (before === "removed") return removalReceipts.already;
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
          !rule || !removalRule(rule) || !removalClass(current.tool)) throw new ToolRefusal("Inget togs bort. Uppdraget eller behörigheten har ändrats.");
      inv.signal.throwIfAborted();
      try {
        await current.tool.execute({ postId: id, confirm: true }, ctx);
      } catch (error) {
        if (inv.signal.aborted) throw error;
        // A timeout may happen after a successful deletion. Read back, do not replay.
        if (await check().catch(() => null) !== "removed") throw new ToolError(unknown);
        if (pair) return "Relay bekräftar att det äldre Facebookinlägget är borttaget och det nya är publicerat.";
        return removalReceipts.checked;
      }
      if (await check().catch(() => null) !== "removed") throw new ToolError(unknown);
      if (pair) return "Relay bekräftar att det äldre Facebookinlägget är borttaget och det nya är publicerat.";
      return removalReceipts.removed;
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
