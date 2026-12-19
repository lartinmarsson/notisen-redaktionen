import { and, desc, eq, gt, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import type { ToolRule } from "@redaktionen/shared";
import { hasFileRefs } from "../connectors/file-args.js";
import type { DbOrTx } from "../db/client.js";
import { messages, runs, toolCalls } from "../db/schema.js";
import { sha256 } from "../lib/crypto.js";
import type { Invocation } from "./gateway.js";
import type { RegisteredTool } from "./types.js";
import { editorialDirective } from "./editorial-directive.js";
import { editorialOrigin } from "./editorial-origin.js";
import { canonicalArticle } from "./relay-history.js";

type Receipt = NonNullable<typeof toolCalls.$inferSelect.editorial>;
type Args = Record<string, unknown>;
export type EditorialOperation = "leif.search" | "riks.inspect" | "gmail.read" | "bild.upload" | "hub.draft" | "hub.update" | "hub.publish"
  | "riks.draft" | "riks.update" | "riks.publish" | "hub.inspect";

// An app's display name, tool prefix and openWorldHint are never authority.
// Pin both the endpoint and the administrator's review of the current definition.
export function editorialOperation(
  connector: { kind: string; url: string | null },
  row: { name: string; reviewed: boolean; reviewedHash: string | null; contentHash: string; annotations: Args },
): EditorialOperation | undefined {
  if (!row.reviewed || !row.reviewedHash || row.reviewedHash !== row.contentHash ||
      row.annotations.destructiveHint === true || connector.kind !== "remote") return;
  switch (connector.url) {
    case "https://leif.srv1589190.hstgr.cloud/mcp":
      if (row.name === "search") return "leif.search";
      break;
    case "https://gmailmcp.googleapis.com/mcp/v1self":
      if (row.annotations.readOnlyHint === true && row.annotations.openWorldHint === false &&
        ["search_threads", "get_thread", "list_drafts", "list_filters", "list_labels"].includes(row.name)) return "gmail.read";
      break;
    case "https://yrzhxuzgfucoyarmxcee.supabase.co/functions/v1/mcp":
      if (row.name === "upload_image") return "bild.upload";
      break;
    case "https://hub.notisen.se/api/mcp":
      if (row.name === "article" && row.annotations.readOnlyHint === true) return "hub.inspect";
      if (row.name === "article_create") return "hub.draft";
      if (row.name === "article_update") return "hub.update";
      if (row.name === "article_publish") return "hub.publish";
      break;
    case "https://notisen.se/api/mcp":
      if (row.name === "get_article") return "riks.inspect";
      if (row.name === "create_article") return "riks.draft";
      if (row.name === "update_article") return "riks.update";
      if (row.name === "publish_article") return "riks.publish";
  }
}

function articleId(value: unknown): string | null {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(value) ? value : null;
}

function target(op: EditorialOperation, args: Args) {
  return articleId(op === "bild.upload" ? args.article_id : op.startsWith("hub.") ? args.article : args.id);
}

function object(value: unknown): Args {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Args : {};
}

function envelope(text: string): Args {
  try {
    const parsed = object(JSON.parse(text));
    if (parsed.error || parsed.success === false || parsed.ok === false) return {};
    return object(parsed.data ?? parsed.result ?? parsed);
  } catch { return {}; }
}

// Only these public Notisen addresses are equivalent. Never discard arbitrary
// query strings, slug segments or changes of host on external sources.
export function riksLinkHash(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const path = /^https:\/\/(?:www\.)?notisen\.se(\/[\w-]+\/[\w-]+)\/?$/i.exec(value)?.[1];
  if (path) return sha256("https://notisen.se" + path);
}

export function publicationKey(event: unknown, author: unknown, category: unknown): string | undefined {
  if (![event, author, category].every(s => typeof s === "string" && s.trim() && s.length <= 256)) return;
  return sha256(JSON.stringify([event, author, category]));
}

// Do not parse IDs from prose, HTML, prompts or links. A missing receipt just
// means a later request will need confirmation.
export function editorialReceipt(op: EditorialOperation | undefined, args: Args, text: string, ownerId: string): Receipt | undefined {
  if (!op || op === "gmail.read" || op === "leif.search") return;
  if (op === "hub.inspect") {
    const item = object(envelope(text).article);
    const article = articleId(item.id);
    const link = typeof item.url === "string" && canonicalArticle(item.url);
    if (!article || !link || item.isPublished !== true || item.truncated || !/^\d+$/.test(String(item.externalId)) ||
        !link.endsWith("-" + item.externalId) || (args.article !== article && args.article !== item.url)) return;
    return { ownerId, site: "hub", action: "inspect", article, linkHash: sha256(link), ...hubCopy(item) };
  }
  if (op === "riks.inspect") {
    const item = object(envelope(text).article);
    const article = articleId(item.id);
    const linkHash = riksLinkHash(item.url);
    if (!article || !linkHash || item.status !== "published" || item.visible_to_readers !== true ||
        typeof item.category !== "string" || !item.category || item.category.length > 256 ||
        (args.id === undefined && args.url === undefined) ||
        (args.id !== undefined && article !== articleId(args.id)) ||
        (args.url !== undefined && riksLinkHash(args.url) !== linkHash)) return;
    const key = publicationKey(item.event_id, item.author_slug, item.category);
    const at = typeof item.published_at === "string" && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(item.published_at)
      ? Date.parse(item.published_at) : NaN;
    return { ownerId, site: "riks", article, action: "inspect", linkHash, category: item.category,
      ...(item.image_ok === true && typeof object(item.image).src === "string"
        ? { imageHash: sha256(String(object(item.image).src)) } : {}),
      ...(key && Number.isFinite(at) ? { publicationKey: key, publishedAtMs: at } : {}) };
  }
  const site = op.startsWith("hub.") ? "hub" : op.startsWith("riks.") ? "riks" : "bild";
  if (op.endsWith(".draft")) {
    const data = envelope(text);
    const item = object(data.article ?? data);
    const article = articleId(item.id ?? item.article_id ?? item.articleId);
    // create_article can publish directly. Never infer publication from the
    // request alone or turn a request to create a draft into a publish receipt.
    if (op === "riks.draft" && article && args.status === "published" && item.status === "published" &&
        item.visible_to_readers === true && item.published !== false) {
      return { ownerId, site, article, action: "publish" };
    }
    if (!article || args.publish === true || args.status === "published" || item.published === true ||
      (item.status !== undefined && item.status !== "draft" && item.status !== "review")) return;
    return { ownerId, site, article, action: "draft" };
  }
  const article = target(op, args);
  if (!article) return;
  if (op === "bild.upload") {
    const data = envelope(text);
    const url = data.url ?? data.imageUrl ?? data.image_url ?? data.publicUrl ?? data.public_url ?? object(data.image).url;
    return { ownerId, site, article, action: "upload", ...(typeof url === "string" && url.startsWith("https://") ? { imageHash: sha256(url) } : {}) };
  }
  return { ownerId, site, article, action: op.endsWith(".publish") ? "publish" : "update",
    ...(op === "hub.update" ? hubCopy(args) : {}) };
}

function hubCopy(fields: Args) {
  const hash = (value: string) => sha256(value.normalize("NFC").trim().replace(/\s+/g, " "));
  return {
    ...(typeof fields.title === "string" ? { titleHash: hash(fields.title) } : {}),
    ...(typeof fields.excerpt === "string" ? { excerptHash: hash(fields.excerpt) } : {}),
    ...(typeof fields.imageUrl === "string" && /^https:\/\/res\.cloudinary\.com\/notisen\/image\/upload\/(?:v\d+\/)?images\/[\w-]+(?:\.(?:png|jpe?g|webp))?$/u.test(fields.imageUrl)
      ? { imageHash: sha256(fields.imageUrl) } : {}),
  };
}

const only = (args: Args, keys: string[]) => Object.keys(args).every(k => keys.includes(k));
const imagePath = /^workspace(?:-base64)?:(\/workspace\/bifogat\/[a-zA-Z0-9_-]+\/[^/\\\x00-\x1f]+\.(?:jpg|jpeg|png|webp|avif|gif))$/i;

export async function currentDirective(db: DbOrTx, inv: Invocation) {
  if (!inv.humanSourceMessageId) return null;
  const rows = await db.select({ id: messages.id, text: messages.text })
    .from(messages).where(and(eq(messages.threadId, inv.threadId), eq(messages.runId, inv.runId),
      eq(messages.senderType, "user"), eq(messages.senderUserId, inv.ownerId), eq(messages.kind, "chat"),
      isNull(messages.slack), eq(messages.superseded, false)))
    .orderBy(desc(messages.createdAt), desc(messages.id)).limit(8);
  // A steering message awaiting injection can withdraw permission immediately.
  if (rows[0]?.id !== inv.humanSourceMessageId) return "cancel" as const;
  for (const row of rows) {
    const intent = editorialDirective(row.text);
    if (intent) return intent;
    // Only a narrow factual credit can accompany an earlier directive. Never
    // silently carry one over another request, e.g. a change of topic.
    if (!/^(?:byline|foto|fotograf|bildbyline)(?: på bilden)?(?: är |: )[\p{L}\d .&'-]{1,70}$/iu.test(row.text.trim())) return null;
  }
  return null;
}

async function relevantWork(db: DbOrTx, inv: Invocation, privateChat: boolean) {
  const [previous] = privateChat ? await db.select({ id: runs.id }).from(runs)
    .innerJoin(messages, eq(messages.id, runs.triggerMessageId))
    .where(and(eq(runs.threadId, inv.threadId), eq(runs.botId, inv.botId), ne(runs.id, inv.runId),
      eq(runs.trigger, "message"), eq(messages.senderUserId, inv.ownerId), eq(messages.senderType, "user"),
      gt(runs.createdAt, sql<Date>`now() - interval '24 hours'`)))
    .orderBy(desc(runs.createdAt)).limit(1) : [];
  const ids = previous ? [inv.runId, previous.id] : [inv.runId];
  const rows = await db.select({ run: toolCalls.runId, ref: toolCalls.editorial, connector: toolCalls.connectorId,
      outcome: toolCalls.outcome, tool: toolCalls.tool, at: toolCalls.createdAt })
    .from(toolCalls).where(and(inArray(toolCalls.runId, ids), eq(toolCalls.botId, inv.botId),
      isNotNull(toolCalls.connectorId)));
  const current = rows.filter(r => r.run === inv.runId);
  const receipts = rows.filter(r => r.ref?.ownerId === inv.ownerId && r.outcome === "ok");
  return { current, receipts, previous: previous?.id };
}

/** A direct instruction can replace a default card for one known draft. It
 * cannot replace a stored ask rule, a limit, a skill, or an external trigger. */
export async function coveredEditorialAction(
  db: DbOrTx, inv: Invocation, tool: RegisteredTool, args: Args, eff: { rule: ToolRule; isDefault: boolean },
): Promise<boolean> {
  const op = tool.connector?.editorial;
  if (!op || op === "leif.search" || op === "riks.inspect" || op === "hub.inspect" || !tool.reviewed || !tool.connector || inv.preApproved || inv.researchPart || inv.scan || inv.reflection ||
      inv.slack || inv.exchange?.crossOwner || tool.categories.some(c => c !== "send_external")) return false;
  const granted = eff.rule === "allow" || eff.rule === "allow_within";
  if (!granted && !(eff.isDefault && eff.rule === "ask")) return false;
  if (op === "gmail.read") return granted && !hasFileRefs(args);
  const origin = await editorialOrigin(db, inv);
  if (!origin) return false;
  const direct = origin === "owner" ? await currentDirective(db, inv) : null;
  if (direct === "cancel") return false;
  if (op.endsWith(".draft")) {
    return granted && !hasFileRefs(args) && !args.publishedAt && !args.published_at &&
      (op === "hub.draft" ? (args.publish === false || args.publish === undefined) : args.status === "draft");
  }
  const article = target(op, args);
  if (!article) return false;
  const { current, receipts, previous } = await relevantWork(db, inv, origin === "owner");
  const same = current.filter(r => r.tool === tool.name && r.connector === tool.connector!.id);
  if (same.some(r => r.outcome !== "ok")) return false;
  const drafts = receipts.filter(r => r.ref?.action === "draft");
  const active = drafts.some(r => r.run === inv.runId) ? drafts.filter(r => r.run === inv.runId) : drafts;
  const draft = active.length === 1 ? active[0] : undefined;
  if (!draft?.ref || draft.ref.article !== article || receipts.some(r => r.ref?.action === "publish" && r.ref.article === article)) return false;
  if (op === "bild.upload") {
    if ((!granted && direct !== "publish" && direct !== "upload") || (same.length && !granted)) return false;
    const { image_base64, ...metadata } = args;
    const file = typeof image_base64 === "string" ? imagePath.exec(image_base64)?.[1] : null;
    if (!file || hasFileRefs(metadata) || !only(metadata, ["article_id","alt","byline","caption","provider","licensetype","companyname"])) return false;
    const attachments = await db.select({ files: messages.files }).from(messages)
      .where(and(eq(messages.threadId, inv.threadId), eq(messages.senderUserId, inv.ownerId), eq(messages.senderType, "user"),
        eq(messages.kind, "chat"), isNull(messages.slack),
        inArray(messages.runId, previous ? [previous, inv.runId] : [inv.runId])))
      .limit(30);
    const images = new Set(attachments.flatMap(m => m.files.map(f => f.path)).filter(p => imagePath.test("workspace:" + p)));
    return images.has(file) && (granted || images.size === 1);
  }
  if (draft.connector !== tool.connector.id || hasFileRefs(args)) return false;
  if (op.endsWith(".publish")) {
    return direct === "publish" && !same.length && (op === "hub.publish"
      ? only(args, ["article", "published"]) && args.published === true : only(args, ["id"]));
  }
  if (args.publishedAt != null || args.published_at != null || "status" in args || "publish" in args || "published" in args) return false;
  if (granted || (direct === "edit" && !same.length)) return true;
  if (direct !== "publish" || same.length || op !== "hub.update" ||
    !only(args, ["article", "imageUrl", "imageType", "imageByline", "imageProvider", "imageAltText"]) ||
    typeof args.imageUrl !== "string") return false;
  const hash = sha256(args.imageUrl);
  return current.some(r => r.outcome === "ok" && r.ref?.action === "upload" && r.ref.ownerId === inv.ownerId &&
    r.ref.article === article && r.ref.imageHash === hash);
}
