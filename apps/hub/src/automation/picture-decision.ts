import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { and, eq, lt } from "drizzle-orm";
import type { AppContext } from "../context.js";
import { bots, messages, reportCases, routines, routineRuns, runs } from "../db/schema.js";
import { wrapToolResult } from "../gateway/wrap.js";
import { sha256 } from "../lib/crypto.js";
import { badRequest, notFound } from "../lib/errors.js";
import { insertMessageRow, publishMessageCompleted, publishMessageCreated } from "../services/messages.js";
import type { RunRow } from "../services/serialize.js";
import { imageStep, routineSteps } from "./routine-steps.js";
import { relay, socialAccess } from "./social-decision.js";
import { resolveSocialTarget } from "./social-target.js";
import { anonymize, type PictureComment } from "./social-triage.js";
import { applyPicture, comparePictures, pictureByLink, picturePost, pictureSearchResult, type PhotoPlan, type PhotoReview } from "./picture-review.js";

type Pins = NonNullable<Awaited<ReturnType<typeof socialAccess.pins>>>;
type Case = typeof reportCases.$inferSelect;
export type PhotoCase = { plan: PhotoPlan; pins: Pins; writePin: string };
const writing = "relay__replace_post_image";
const unanswered = "Bildbytet kunde inte bekräftas. Kontrollera inlägget i Relay innan du går vidare.";
const reads = new Set(["relay__get_post", "relay__list_posts", "bildhantering__search_images", "bildhantering__get_image"]);
const endpoint = "https://relay.notisen.se/mcp";

async function writePin(app: AppContext, owner: string, bot: string, pins: Pins) {
  const resolved = await app.connectors.resolveForBot(bot, owner, writing);
  if (!resolved || resolved.refusal || resolved.needsAuth || resolved.connector.id !== pins.connectorId ||
      resolved.connector.url !== endpoint || !resolved.tool.reviewed || !resolved.tool.connector?.reviewedHash ||
      resolved.tool.toolClass !== "write" || resolved.tool.categories.some(c => c !== "send_external")) throw Error("Relay saknas");
  const rule = await app.gateway.effectiveRule(bot, resolved.tool);
  if (!rule.enabled || rule.rule !== "allow") throw Error("Åtkomst saknas");
  return resolved.tool.connector.reviewedHash;
}

// Only the click handler holds the pinned write hash. A review has no write path.
function client(app: AppContext, run: RunRow, ownerId: string, pins: Pins, signal: AbortSignal, approved?: string) {
  return async (name: string, args: Record<string, unknown>) => {
    signal.throwIfAborted();
    const write = name === writing;
    if ((write ? !approved : !reads.has(name)) || !isDeepStrictEqual(await socialAccess.pins(app.db, run, ownerId), pins))
      throw Error("Rutinen har ändrats");
    const entry = await app.connectors.resolveForBot(run.botId, ownerId, name);
    const hash = entry?.tool.connector?.reviewedHash;
    const url = name.startsWith("relay__") ? endpoint : "https://yrzhxuzgfucoyarmxcee.supabase.co/functions/v1/mcp";
    if (!entry || !hash || entry.connector.url !== url || (write && approved !== hash) ||
        (url === endpoint && entry.connector.id !== pins.connectorId)) throw Error("Fel anslutning");
    const r = await app.gateway.invoke({
      ownerId, runId: run.id, threadId: run.threadId, botId: run.botId, signal,
      humanSourceMessageId: null, approvedOnceTools: [], tainted: true, memoryBlocked: true,
      reportTool: { id: entry.connector.id, hash, write, url },
      call: { id: randomUUID(), name, arguments: JSON.stringify(args) },
    });
    if (r.kind !== "result") throw Error("Inget svar");
    const text = r.content.split("\n").slice(2, -1).join("\n");
    if (wrapToolResult(name, text) !== r.content) throw Error("Ofullständigt svar");
    return name === "bildhantering__search_images" ? pictureSearchResult(text) : JSON.parse(text);
  };
}

export async function offerPicture(app: AppContext, run: RunRow, ownerId: string, item: PictureComment,
  signal: AbortSignal, review: PhotoReview) {
  if (!run.routineId || !run.routineRunId || run.status !== "running" || Math.abs(+run.createdAt - item.time) > 3600000) return false;
  const pins = await socialAccess.pins(app.db, run, ownerId);
  if (!pins) return false;
  const [watch] = await app.db.select({ task: routines.task }).from(routines).where(eq(routines.id, run.routineId));
  if (!watch || sha256(watch.task) !== pins.taskHash || !routineSteps(watch.task).extra.some(imageStep)) return false;
  const verified = await resolveSocialTarget({ ...item, site: item.site.toLowerCase() }, relay(app, run, ownerId, pins, signal).read, true);
  const read = client(app, run, ownerId, pins, signal);
  const target = verified
    ? { site: verified.site, id: verified.postId, platform: verified.platformPostId, account: verified.accountId }
    : await pictureByLink(item.site.toLowerCase(), item.link, read);
  if (!target) return false;
  const post = picturePost(await read("relay__get_post", { postId: target.id }), target);
  if (!verified && new URL(post.url).pathname.replace(/\/$/u, "") !== new URL(item.link).pathname.replace(/\/$/u, "")) return false;
  const key = "fb-picture:" + target.account + ":" + target.id + ":" + post.hash;
  const [old] = await app.db.select({ id: reportCases.id }).from(reportCases)
    .where(and(eq(reportCases.ownerId, ownerId), eq(reportCases.sourceKey, key)));
  if (old) return true;
  const result = await comparePictures(target, post, anonymize(item.text, item.author), read, review, signal);
  if (!result) return true;
  const { text, decision, plan } = result;
  const photo = decision ? { plan, pins, writePin: await writePin(app, ownerId, run.botId, pins) } : undefined;
  const created = await app.db.transaction(async tx => {
    if (!isDeepStrictEqual(await socialAccess.pins(tx, run, ownerId), pins)) return false;
    const [claimed] = await tx.insert(reportCases).values({
      ownerId, botId: run.botId, routineId: run.routineId!, runId: run.id, sourceKey: key,
      phase: decision ? "photo_waiting" : "photo_closed", payload: { link: post.url, since: item.time, photo },
    }).onConflictDoNothing().returning();
    if (!claimed) return true;
    const m = await insertMessageRow(tx, { senderType: "bot", senderBotId: run.botId, threadId: run.threadId,
      runId: run.id, routineId: run.routineId, text, reportDecision: decision });
    await tx.update(reportCases).set({ messageId: m.id }).where(eq(reportCases.id, claimed.id));
    await tx.update(routineRuns).set({ deliveredTo: "decision" }).where(eq(routineRuns.id, run.routineRunId!));
    return m;
  });
  if (typeof created === "boolean") return created;
  publishMessageCreated(app, { id: run.botId, ownerId }, created);
  if (decision) await app.notifications.notify({ userId: ownerId, botId: run.botId, kind: "suggestion",
    title: "Bildval på " + target.site, body: decision.question, urgent: false,
    link: { type: "report_decision", id: created.id } }).catch(() => console.warn("Bildval saknar avisering"));
  return true;
}

async function finishPicture(app: AppContext, row: Case, result: string) {
  const m = await app.db.transaction(async tx => {
    const [done] = await tx.update(reportCases).set({ phase: "photo_closed", updatedAt: new Date(), payload: { ...row.payload, result } })
      .where(and(eq(reportCases.id, row.id), eq(reportCases.phase, "photo_acting"))).returning();
    if (!done?.messageId) return;
    const [msg] = await tx.select().from(messages).where(eq(messages.id, done.messageId)).for("update");
    if (!msg?.reportDecision?.selected || msg.reportDecision.selected !== row.payload.choice) return;
    const [changed] = await tx.update(messages).set({ reportDecision: { ...msg.reportDecision, result }, updatedAt: new Date() })
      .where(eq(messages.id, msg.id)).returning();
    return changed;
  });
  if (m) publishMessageCompleted(app, { id: row.botId, ownerId: row.ownerId }, m);
  return m?.reportDecision;
}

// Never replay an interrupted public change.
export async function recoverPictures(app: AppContext, botId: string, ownerId: string) {
  const rows = await app.db.select().from(reportCases).where(and(eq(reportCases.ownerId, ownerId),
    eq(reportCases.botId, botId), eq(reportCases.phase, "photo_acting"), lt(reportCases.updatedAt, new Date(Date.now() - 180000))));
  for (const row of rows) await finishPicture(app, row, unanswered);
}

export async function decidePicture(app: AppContext, ownerId: string, botId: string, messageId: string, choice: string) {
  const keep = choice === "photo_keep";
  const claimed = await app.db.transaction(async tx => {
    const [entry] = await tx.select({ row: reportCases, run: runs }).from(reportCases)
      .innerJoin(runs, eq(runs.id, reportCases.runId)).innerJoin(bots, eq(bots.id, reportCases.botId))
      .where(and(eq(reportCases.messageId, messageId), eq(reportCases.botId, botId), eq(reportCases.ownerId, ownerId),
        eq(bots.ownerId, ownerId), eq(bots.archived, false), eq(runs.botId, botId))).for("update", { of: reportCases });
    if (!entry?.row.payload.photo) throw notFound("Bildvalet");
    const { row, run } = entry;
    const photo = entry.row.payload.photo;
    const [m] = await tx.select().from(messages).where(and(eq(messages.id, messageId), eq(messages.senderBotId, botId),
      eq(messages.threadId, run.threadId), eq(messages.runId, run.id))).for("update");
    const decision = m?.reportDecision;
    const option = decision?.options.find(o => o.id === choice);
    if (!m || !decision || !option || row.routineId !== run.routineId) throw badRequest("Ogiltigt val.");
    if (decision.selected) {
      if (decision.selected !== choice) throw badRequest("Beslutet är redan fattat.");
      return { existing: decision };
    }
    const selected = choice === "photo_1" ? photo.plan.photos[0] : choice === "photo_2" ? photo.plan.photos[1] : undefined;
    if (row.phase !== "photo_waiting" || (!keep && (!selected || option.preview !== selected.imageUrl ||
        !isDeepStrictEqual(photo.pins, await socialAccess.pins(tx, run, ownerId)) || Date.now() - +row.createdAt > 86400000)))
      throw badRequest("Bildvalet är inaktuellt. Be Rille kontrollera bilden igen.");
    const result = keep ? "Jag har lämnat bilden oförändrad." : "Kontrollerar bilden i Relay …";
    const [saved] = await tx.update(reportCases).set({ phase: keep ? "photo_closed" : "photo_acting",
      updatedAt: new Date(), payload: { ...row.payload, choice, result } }).where(eq(reportCases.id, row.id)).returning();
    const [message] = await tx.update(messages).set({ reportDecision: { ...decision, selected: choice, result },
      updatedAt: new Date() }).where(eq(messages.id, messageId)).returning();
    return { row: saved!, message: message!, run, photo };
  });
  if (claimed.existing) return { decision: claimed.existing };
  const { row, message, run, photo } = claimed;
  publishMessageCompleted(app, { id: botId, ownerId }, message);
  if (keep) return { decision: message.reportDecision! };
  const signal = AbortSignal.timeout(60000);
  const read = client(app, run, ownerId, photo.pins, signal);
  const write = client(app, run, ownerId, photo.pins, signal, photo.writePin);
  const verified = await applyPicture(photo.plan, choice, read, write, signal).catch(() => null);
  const result = verified === null ? "Jag kunde inte verifiera inlägget och den valda bilden på nytt. Inget byte påbörjades."
    : verified ? "Relay bekräftar att den valda bilden visas på Facebookinlägget." : unanswered;
  const decision = await finishPicture(app, row, result);
  if (!decision) throw badRequest("Kontrollera ärendets aktuella status.");
  return { decision };
}
