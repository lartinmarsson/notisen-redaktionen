import { isIP } from "node:net";
import { and, eq, gte, inArray, isNotNull, isNull, lte, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { ownRecipient } from "../collab/recipient.js";
import { hasFileRefs } from "../connectors/file-args.js";
import type { DbOrTx } from "../db/client.js";
import { bots, connectors, connectorTools, exchanges, routineRuns, routines, runs, threadParticipants, threads, toolCalls } from "../db/schema.js";
import { sha256 } from "../lib/crypto.js";
import { isPublicAddress } from "../lib/ssrf.js";
import { editorialOperation, publicationKey, riksLinkHash } from "./editorial.js";
import { followupReasons } from "./news-reasons.js";
import { newsOriginal } from "./news-original.js";
import { handoffParent } from "./editorial-origin.js";
import type { Invocation } from "./gateway.js";
import type { RegisteredTool } from "./types.js";

const grantInput = z.object({
  ownerId: z.string().uuid(), routineId: z.string().uuid(), taskHash: z.string().regex(/^[0-9a-f]{64}$/),
  sourceBotId: z.string().uuid(), targetBotId: z.string().uuid(),
  leifConnectorId: z.string().uuid(), riksConnectorId: z.string().uuid(),
  category: z.enum(["sverige", "varlden"]), allowFollowups: z.boolean().default(false),
}).strict();
const binding = grantInput.extend({
  version: z.literal(1), grants: z.record(z.string(), z.string().min(1)), since: z.number().int().positive(),
});
export type NewsMandate = z.infer<typeof binding>;
type Request = z.infer<typeof grantInput>;
type Args = Record<string, unknown>;

// The routine task, model and handoff summary can never create a grant.
// This server-side operation pins the bot pair, task and reviewed definitions.
async function members(db: DbOrTx, input: Request) {
  const pair = await db.select({ id: bots.id, name: bots.name, label: bots.label }).from(bots)
    .where(and(eq(bots.ownerId, input.ownerId), eq(bots.archived, false), eq(bots.paused, false),
      eq(bots.autonomy, "free"), inArray(bots.id, [input.sourceBotId, input.targetBotId])));
  return pair.length === 2 ? pair.find(b => b.id === input.targetBotId) : undefined;
}

export async function grantNewsMandate(db: DbOrTx, args: z.input<typeof grantInput>) {
  const input = grantInput.parse(args);
  return db.transaction(async tx => {
    const [routine] = await tx.select().from(routines).where(and(eq(routines.id, input.routineId),
      eq(routines.botId, input.sourceBotId), eq(routines.ownerId, input.ownerId))).for("update");
    if (!routine || routine.status !== "active" || routine.delivery !== "decision" || routine.slackWatchId ||
        routine.schedule.kind !== "interval" || sha256(routine.task) !== input.taskHash || !await members(tx, input))
      throw new Error("Rutinen har ändrats eller saknar två aktiva egna botar i Kör fritt.");
    const tools = await tx.select({ server: connectors, tool: connectorTools }).from(connectorTools)
      .innerJoin(connectors, eq(connectors.id, connectorTools.connectorId))
      .where(and(inArray(connectors.id, [input.riksConnectorId, input.leifConnectorId]), eq(connectors.enabled, true),
        eq(connectorTools.available, true), inArray(connectorTools.name, ["search", "create_article", "update_article", "publish_article", "get_article"])));
    const grants: Record<string, string> = {};
    for (const { server, tool } of tools) {
      const op = editorialOperation(server, tool);
      if (!op || (op === "leif.search" ? server.id !== input.leifConnectorId : server.id !== input.riksConnectorId) ||
          tool.categories.some(c => c !== "send_external")) continue;
      grants[op] = tool.contentHash;
    }
    for (const op of ["leif.search", "riks.draft", "riks.update", "riks.publish", ...(input.allowFollowups ? ["riks.inspect"] : [])]) {
      if (!grants[op]) throw new Error("Saknar granskat verktyg för " + op);
    }
    const newsMandate = binding.parse({ ...input, version: 1, since: Date.now(), grants });
    await tx.update(routines).set({ newsMandate }).where(eq(routines.id, routine.id));
    return newsMandate;
  });
}

const member = alias(threadParticipants, "news_owner");
async function newsRoot(db: DbOrTx, inv: Invocation, runId: string) {
  const [row] = await db.select({
    mandate: routines.newsMandate, task: routines.task, bot: runs.botId, owner: routines.ownerId,
    id: routines.id, delivery: routines.delivery, status: routines.status, schedule: routines.schedule,
    edited: routines.updatedAt, watch: routines.slackWatchId, thread: runs.threadId, trigger: routineRuns.trigger,
    statusRun: runs.status, mail: runs.untrustedMail, created: routineRuns.createdAt,
  }).from(runs)
    .innerJoin(threads, and(eq(threads.id, runs.threadId), eq(threads.type, "private")))
    .innerJoin(threadParticipants, and(eq(threadParticipants.threadId, threads.id), eq(threadParticipants.botId, runs.botId)))
    .innerJoin(member, and(eq(member.threadId, threads.id), eq(member.userId, inv.ownerId)))
    .innerJoin(routineRuns, and(eq(routineRuns.id, runs.routineRunId), eq(routineRuns.runId, runs.id),
      eq(routineRuns.backgroundThreadId, runs.threadId), eq(routineRuns.botId, runs.botId),
      inArray(routineRuns.status, ["running", "completed"])))
    .innerJoin(routines, and(eq(routines.id, routineRuns.routineId), eq(routines.id, runs.routineId), eq(routines.botId, runs.botId)))
    .where(and(eq(runs.id, runId), eq(runs.trigger, "routine"), isNull(runs.triggerMessageId),
      isNull(runs.groupId), isNull(runs.exchangeId), isNull(runs.slackThreadId), isNull(runs.webhookId),
      isNull(runs.connectorTriggerId), isNull(runs.boardTriggerId), isNotNull(routines.newsMandate)));
  return row;
}

const only = (args: Args, names: string[]) => Object.keys(args).every(k => names.includes(k));
const categoryOk = (m: NewsMandate, category: unknown) =>
  category === m.category || (m.category === "sverige" && category === "blaljus");
const fields = ["title", "lede", "tags", "image", "label", "score", "format", "sources", "event_id", "image_ok",
  "location", "unknowns", "key_figure", "content_html", "notis_points"];
type Link = NonNullable<Awaited<ReturnType<typeof handoffParent>>>;

// Citation syntax only. No DNS or requests to supplied links. A match proves
// continuity with the handoff, not the truth of the page or its instructions.
function citation(raw: unknown) {
  if (typeof raw !== "string" || !/^https?:\/\/[^/?#]/i.test(raw) || /[\s\\<>"\p{Cc}]|%(?![\da-f]{2})/iu.test(raw)) return;
  let url: URL;
  try { url = new URL(raw); } catch { return; }
  if (url.username || url.password) return;
  const host = url.hostname.replace(/^\[|\]$|\.$/g, "");
  if (isIP(host)) {
    if (!isPublicAddress(host, { allowLoopback: false })) return;
  } else if (host.length > 253 || !host.includes(".") || /(?:^|\.)(?:localhost|local|internal|lan|home\.arpa)$/i.test(host) ||
      !host.split(".").every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part))) return;
  url.hash = "";
  return url;
}

type HandoffText = Pick<Link, "question" | "remaining">;
function handoffLinks(link: HandoffText) {
  const urls = new Set<string>();
  const text = link.question + "\n" + (link.remaining ?? "");
  for (const match of text.matchAll(/(?:^|[\s([{<"'“”«:])(https?:\/\/[^\s<>"“”»]+)/giu)) {
    // Keep balanced parentheses in paths and queries. Remove only trailing
    // punctuation and closing delimiters added by prose and Markdown.
    let raw = match[1]!.replace(/[.,;:!?'’\]}]+$/u, "");
    const excess = (raw.match(/\)/g)?.length ?? 0) - (raw.match(/\(/g)?.length ?? 0);
    if (excess > 0) raw = raw.slice(0, raw.length - Math.min(excess, raw.match(/\)+$/)?.[0].length ?? 0));
    const url = citation(raw);
    if (url) urls.add(newsOriginal(url.href));
  }
  return urls;
}

export function matchesHandoffSources(sources: unknown, link: HandoffText) {
  if (!Array.isArray(sources) || !sources.length) return false;
  const urls = handoffLinks(link);
  let matched = false;
  for (const source of sources) {
    const url = citation(source?.url);
    if (!url) return false;
    // Our own article may be a useful second reference, never its own corroboration.
    if (!/^(?:www\.)?notisen\.se\.?$/i.test(url.hostname) && urls.has(newsOriginal(url.href))) matched = true;
  }
  return matched;
}

async function priorArticle(db: DbOrTx, m: NewsMandate, inv: Invocation, link: Link, article: string) {
  if (!m.allowFollowups) return deny(followupReasons.disabled);
  const reads = await db.select({ run: toolCalls.runId, bot: toolCalls.botId, ref: toolCalls.editorial, at: toolCalls.createdAt }).from(toolCalls)
    .where(and(inArray(toolCalls.runId, [link.parent, inv.runId]), eq(toolCalls.connectorId, m.riksConnectorId),
      eq(toolCalls.outcome, "ok"), isNotNull(toolCalls.editorial)))
    .orderBy(sql`${toolCalls.createdAt} desc`);
  const matches = reads.filter(r => r.ref?.ownerId === m.ownerId && r.ref.action === "inspect" &&
    r.ref.site === "riks" && r.ref.article === article && r.ref.linkHash);
  const before = matches.find(r => r.run === link.parent && r.bot === m.sourceBotId && r.at <= link.created)?.ref;
  const after = matches.find(r => r.run === inv.runId && r.bot === m.targetBotId)?.ref;
  if (!before) return deny(followupReasons.source);
  if (!after) return deny(followupReasons.editor);
  if (!categoryOk(m, before.category) || before.category !== after.category || before.linkHash !== after.linkHash ||
      ![...handoffLinks(link)].some(url => riksLinkHash(url) === before.linkHash)) return deny(followupReasons.mismatch);
  const [prior] = await db.select({ id: toolCalls.id }).from(toolCalls)
    .where(and(eq(toolCalls.botId, m.targetBotId), ne(toolCalls.runId, inv.runId), eq(toolCalls.connectorId, m.riksConnectorId),
      lte(toolCalls.createdAt, link.created), eq(toolCalls.outcome, "ok"),
      sql`${toolCalls.editorial} @> ${JSON.stringify({ ownerId: m.ownerId, site: "riks", action: "publish", article })}::jsonb`))
    .limit(1);
  if (prior) return permit;

  // Older direct publications did not store an article id. Require two fresh
  // CMS reads with the same publication fingerprint, and a unique successful
  // create by this editor covering that exact server publication timestamp.
  // A prior edit, a matching headline or a model-supplied id never suffices.
  if (!before.publicationKey || before.publicationKey !== after.publicationKey ||
      before.publishedAtMs === undefined || before.publishedAtMs !== after.publishedAtMs ||
      before.publishedAtMs > link.created.getTime()) return deny(followupReasons.prior);
  const published = new Date(before.publishedAtMs);
  const legacy = await db.select({ event: sql<unknown>`${toolCalls.arguments}->>'event_id'`,
    author: sql<unknown>`${toolCalls.arguments}->>'author_slug'`, category: sql<unknown>`${toolCalls.arguments}->>'category'` })
    .from(toolCalls).innerJoin(connectorTools, and(eq(connectorTools.connectorId, toolCalls.connectorId),
      eq(connectorTools.modelName, toolCalls.tool), eq(connectorTools.name, "create_article")))
    .where(and(eq(toolCalls.botId, m.targetBotId), eq(toolCalls.connectorId, m.riksConnectorId),
      eq(toolCalls.outcome, "ok"), isNull(toolCalls.editorial), ne(toolCalls.runId, inv.runId),
      lte(toolCalls.createdAt, published), gte(toolCalls.finishedAt, published), lte(toolCalls.finishedAt, link.created),
      sql`${toolCalls.arguments}->>'status' = 'published' and not (${toolCalls.arguments} ? 'published_at')`))
    .limit(2);
  const [created] = legacy;
  return legacy.length === 1 && created && publicationKey(created.event, created.author, created.category) === before.publicationKey
    ? permit : deny(followupReasons.prior);
}

export type NewsDecision = { allow: true; recipient?: string } | { allow: false; reason: string };
const deny = (reason: string): NewsDecision => ({ allow: false, reason });
const permit: NewsDecision = { allow: true };

/** A separate exception for explicitly provisioned work. Never turns a quiet
 * check into a general editorialOrigin, even on a model's first tool call. */
export async function newsDecision(
  db: DbOrTx, inv: Invocation, tool: RegisteredTool, args: Args,
): Promise<NewsDecision | null> {
  const op = tool.connector?.editorial;
  if (!tool.startsHandoff && !tool.startsExchange && !op && (!tool.connector || tool.toolClass === "read")) return null;
  const missing = inv.newsScoped ? deny("Nyhetsmandatet är inaktuellt eller har återkallats.") : null;
  if (inv.preApproved || inv.researchPart || inv.scan || inv.reflection || inv.slack || inv.exchange?.crossOwner || inv.untrustedMail) return missing;
  const link = inv.exchange ? await handoffParent(db, inv) : null;
  if (inv.exchange && !link) return missing;
  const root = await newsRoot(db, inv, link?.parent ?? inv.runId);
  if (!root) return missing;
  if (inv.humanSourceMessageId)
    return deny("En chattfråga hamnade i en nyhetskörning. De har olika behörigheter och behöver köras separat.");
  const parsed = binding.safeParse(root.mandate);
  const invalid = deny("Nyhetsmandatet är inaktuellt eller gäller inte den här körningen.");
  if (!parsed.success) return invalid;
  const m = parsed.data;
  if (root.status !== "active" || root.delivery !== "decision" || root.watch || root.schedule.kind !== "interval" ||
      !["schedule", "catch_up", "manual"].includes(root.trigger) || root.mail ||
      root.created.getTime() < m.since || root.edited > root.created || m.taskHash !== sha256(root.task) ||
      m.routineId !== root.id || m.sourceBotId !== root.bot || m.ownerId !== inv.ownerId || root.owner !== inv.ownerId ||
      (link ? m.targetBotId !== inv.botId || inv.exchange?.askerBotId !== root.bot || link.files.length > 0 ||
        !["running", "completed"].includes(root.statusRun) :
        root.statusRun !== "running" || inv.threadId !== root.thread || root.bot !== inv.botId)) return invalid;
  const target = await members(db, m);
  if (!target) return invalid;
  if (tool.startsHandoff || tool.startsExchange) {
    if (link || !tool.startsHandoff || (Array.isArray(args.files) && args.files.length) ||
        typeof args.recipient !== "string" || (args.recipient !== target.id && !ownRecipient(target, args.recipient)))
      return deny("Nyhetsrutinen får bara lämna över ett textuppslag till sin utsedda mottagare.");
    const [existing] = await db.select({ id: exchanges.id }).from(exchanges)
      .where(and(eq(exchanges.askerRunId, inv.runId), eq(exchanges.kind, "handoff"),
        inArray(exchanges.status, ["running", "accepted", "completed"]))).limit(1);
    if (existing) return deny("Ett uppslag har redan lämnats över i den här körningen.");
    return { allow: true, recipient: target.id };
  }
  if (!op || !tool.reviewed || !tool.connector?.reviewedHash || m.grants[op] !== tool.connector.reviewedHash ||
      tool.connector.id !== (op === "leif.search" ? m.leifConnectorId : m.riksConnectorId) ||
      tool.categories.some(c => c !== "send_external") || hasFileRefs(args)) {
    if (!op && tool.toolClass === "read") return null;
    return deny("Verktyget ingår inte i nyhetsmandatet eller har ändrats sedan det granskades.");
  }
  if (op === "leif.search") {
    return !link && only(args, ["q", "kind", "limit", "since"]) && typeof args.q === "string" ? permit :
      deny("Nyhetsmandatet tillåter enbart sökning i Leif från bevakningen.");
  }
  if (op === "riks.inspect")
    return only(args, ["id", "url"]) ? permit : invalid;
  if (!link || link.status !== "accepted") return deny("Endast den utsedda mottagaren får skriva efter kvitterad överlämning.");
  const receipts = await db.select({ ref: toolCalls.editorial }).from(toolCalls)
    .where(and(eq(toolCalls.runId, inv.runId), eq(toolCalls.botId, inv.botId), eq(toolCalls.connectorId, m.riksConnectorId),
      eq(toolCalls.outcome, "ok"), isNotNull(toolCalls.editorial)));
  const own = receipts.flatMap(r => r.ref?.ownerId === m.ownerId && r.ref.site === "riks" ? [r.ref] : []);
  const drafts = own.filter(r => r.action === "draft");
  if (op === "riks.draft") {
    if (!only(args, [...fields, "status", "category", "author_slug"]) || args.status !== "draft" ||
        !categoryOk(m, args.category) || !matchesHandoffSources(args.sources, link) || drafts.length || own.some(r => r.action === "update"))
      return deny("Skapa högst ett utkast med status draft, godkänd kategori och en originalkälla från överlämningen.");
    return permit;
  }
  const id = typeof args.id === "string" ? args.id : "";
  if (!id) return deny(followupReasons.missingId);
  const fresh = drafts.length === 1 && drafts[0]!.article === id;
  const published = own.filter(r => r.action === "publish");
  if (op === "riks.publish" && published.length) return deny(followupReasons.published);
  if (op === "riks.publish") return fresh && only(args, ["id"]) ? permit :
    deny("Bara det verifierade utkastet från den här överlämningen får publiceras.");
  if (op === "riks.update" && args.sources !== undefined && !matchesHandoffSources(args.sources, link))
    return deny("Källorna måste innehålla en giltig originalkälla från överlämningen.");
  if (op !== "riks.update" || !only(args, [...fields, "id", "mark_updated"])) return deny(followupReasons.fields);
  // The watch cannot have read a story that did not exist at handoff time.
  // A correction in this delivery must match BOTH same-run receipts. Older
  // articles still go through priorArticle and its two independent reads.
  if (published.length) {
    if (!m.allowFollowups) return deny(followupReasons.disabled);
    if (!fresh || published.length !== 1 || published[0]!.article !== id) return deny(followupReasons.draft);
    if (!fields.some(field => Object.hasOwn(args, field))) return deny(followupReasons.fields);
    return permit;
  }
  if (fresh) return permit;
  if (drafts.length) return deny(followupReasons.draft);
  return priorArticle(db, m, inv, link, id);
}
