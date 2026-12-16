import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { ReportDecision } from "@redaktionen/shared";
import { and, eq, inArray, isNull, lt } from "drizzle-orm";
import type { AppContext } from "../context.js";
import type { DbOrTx } from "../db/client.js";
import { bots, connectors, connectorTools, messages, reportCases, routines, routineRuns, runs } from "../db/schema.js";
import { wrapToolResult } from "../gateway/wrap.js";
import { sha256 } from "../lib/crypto.js";
import { badRequest, notFound } from "../lib/errors.js";
import { insertMessageRow, publishMessageCompleted, publishMessageCreated } from "../services/messages.js";
import type { RunRow } from "../services/serialize.js";
import { slackWatchTarget } from "./slack-preflight.js";
import { resolveSocialTarget, socialState, type SocialTarget } from "./social-target.js";
import type { SocialCandidate } from "./social-triage.js";

const endpoint = "https://relay.notisen.se/mcp";
const operations = ["list_account_comments", "get_post_comments", "hide_comment"];
type Pins = { connectorId: string; listHash: string; postHash: string; hideHash: string; taskHash: string };
export type SocialPayload = { target: SocialTarget; pins: Pins; pattern?: SocialCandidate["pattern"]; confirmed?: boolean };
type Case = typeof reportCases.$inferSelect;

// Only verified tools, and only the active, private decision-only watch.
// Pins prove which definitions were reviewed. The gateway still checks the
// bot's own credential, access and effective rules on every individual call.
export const socialAccess = {
  async pins(db: DbOrTx, run: RunRow, ownerId: string): Promise<Pins | null> {
    if (!run.routineId || !run.routineRunId || run.manual || run.trigger !== "routine" || run.groupId ||
        run.triggerMessageId || run.skillId || run.important) return null;
    const [watch] = await db.select({ task: routines.task, schedule: routines.schedule }).from(routines)
      .innerJoin(bots, eq(bots.id, routines.botId)).where(and(eq(routines.id, run.routineId),
        eq(routines.ownerId, ownerId), eq(routines.botId, run.botId), eq(bots.ownerId, ownerId),
        eq(bots.archived, false), eq(bots.paused, false), eq(bots.autonomy, "free"),
        inArray(bots.name, ["Rille - Relay & Social", "Rille – Relay & Social"]), eq(routines.delivery, "decision"),
        eq(routines.status, "active"), isNull(routines.slackWatchId), isNull(routines.skillId), eq(routines.important, false)));
    const source = watch && slackWatchTarget(watch.task);
    if (!watch || watch.schedule.kind !== "interval" || watch.schedule.minutes !== 5 ||
        source?.connector !== "slack redaktionen" || source.label !== "#facebook-comments" || !source.channel ||
        !/läs bara[.;]/iu.test(watch.task) || !/meddela mig bara när jag behöver fatta beslut/iu.test(watch.task)) return null;
    const rows = await db.select({ id: connectors.id, t: connectorTools }).from(connectorTools)
      .innerJoin(connectors, eq(connectors.id, connectorTools.connectorId)).where(and(
        eq(connectors.slug, "relay"), eq(connectors.url, endpoint), eq(connectors.kind, "remote"), eq(connectors.enabled, true),
        inArray(connectorTools.name, operations), eq(connectorTools.available, true), eq(connectorTools.reviewed, true)));
    const connectorId = rows[0]?.id;
    if (!connectorId || rows.length !== 3) return null;
    const hashes = new Map<string, string>();
    for (const { id, t } of rows) {
      const write = t.name === "hide_comment";
      if (id !== connectorId || t.reviewedHash !== t.contentHash || t.toolClass !== (write ? "write" : "read") ||
          t.categories.some(c => !write || c !== "send_external")) return null;
      hashes.set(t.name, t.contentHash);
    }
    if (hashes.size !== 3) return null;
    return { connectorId, taskHash: sha256(watch.task), listHash: hashes.get(operations[0]!)!,
      postHash: hashes.get(operations[1]!)!, hideHash: hashes.get(operations[2]!)! };
  },
};

function relay(app: AppContext, run: RunRow, ownerId: string, pins: Pins, signal: AbortSignal) {
  const call = async (name: string, args: Record<string, unknown>, hash: string, write: boolean) => {
    signal.throwIfAborted();
    if (!isDeepStrictEqual(await socialAccess.pins(app.db, run, ownerId), pins)) throw Error("Åtkomsten ändrades.");
    const result = await app.gateway.invoke({
      ownerId, botId: run.botId, threadId: run.threadId, runId: run.id, signal,
      humanSourceMessageId: null, approvedOnceTools: [], tainted: true, memoryBlocked: true,
      reportTool: { id: pins.connectorId, hash, write, url: endpoint },
      call: { id: randomUUID(), name, arguments: JSON.stringify(args) },
    });
    if (result.kind !== "result") throw Error("Saknar svar.");
    const raw = result.content.split("\n").slice(2, -1).join("\n");
    if (wrapToolResult(name, raw) !== result.content) throw Error("Ofullständigt svar.");
    const value = JSON.parse(raw);
    if (!value || value.isError || value.error || value.truncated) throw Error("Kan inte verifiera.");
    return value;
  };
  return {
    read: (name: string, args: Record<string, unknown>) => {
      if (name === "relay__list_account_comments") return call(name, args, pins.listHash, false);
      if (name === "relay__get_post_comments") return call(name, args, pins.postHash, false);
      throw Error("Endast läsning av kommentarer.");
    },
    // Never expose this to a model or the watch. IDs come from the locked case only.
    hide: (target: SocialTarget) => call("relay__hide_comment", {
      postId: target.postId, commentId: target.commentId, hidden: true,
    }, pins.hideHash, true),
  };
}

const plain = (s: string) => s.replace(/https?:\S+|www\.\S+|\S+@\S+|(?:\d[ ().-]*){7,}/giu, "…")
  .replace(/[\p{C}[\]()*_<>~§#@\\|]/gu, " ").replace(/\s+/gu, " ").trim();

export async function offerSocialDecision(app: AppContext, run: RunRow, ownerId: string, item: SocialCandidate, signal: AbortSignal) {
  if (!run.routineId || !run.routineRunId || run.groupId || run.status !== "running" ||
      !["ask", "hide"].includes(item.review.verdict) || !Number.isFinite(item.time) ||
      Math.abs(run.createdAt.valueOf() - item.time) > 3_600_000) return false;
  const pins = await socialAccess.pins(app.db, run, ownerId);
  if (!pins) return false;
  const { read } = relay(app, run, ownerId, pins, signal);
  const target = await resolveSocialTarget(item, read);
  if (!target) return false;
  const key = "fb-comment:" + target.accountId + ":" + target.commentId + ":" + target.digest;
  const question = "Hur gör vi med kommentaren på " + target.site + "?";
  const decision: ReportDecision = { question, options: [
    { id: "hide_comment", label: "Dölj kommentaren", detail: "Bara denna kommentar på Facebook. Inget svar skickas." },
    { id: "keep_comment", label: "Låt den stå kvar", detail: "Avsluta ärendet utan att ändra något på Facebook." },
  ] };
  const excerpt = plain(item.text);
  if (!excerpt || excerpt.length > 700) return false;
  const text = "**" + target.site + "** · [Visa kommentaren på Facebook](" + target.link + ")\n\n" +
    "> " + excerpt + "\n\n" + (item.review.verdict === "hide" ? "Jag föreslår att vi döljer kommentaren. " :
      "Jag behöver din bedömning. ") + plain(item.review.basis) +
    "\n\nJag har kontrollerat kommentaren i Relay. Den är synlig där. Inget är ändrat.";
  const message = await app.db.transaction(async tx => {
    if (!isDeepStrictEqual(await socialAccess.pins(tx, run, ownerId), pins)) return null;
    const [claimed] = await tx.insert(reportCases).values({
      ownerId, botId: run.botId, routineId: run.routineId!, runId: run.id, sourceKey: key,
      phase: "social_waiting", payload: { link: target.link, since: item.time, social: { target, pins, pattern: item.pattern } },
    }).onConflictDoNothing().returning();
    if (!claimed) return "duplicate" as const;
    const m = await insertMessageRow(tx, { senderType: "bot", senderBotId: run.botId, threadId: run.threadId,
      runId: run.id, routineId: run.routineId, text, reportDecision: decision });
    await tx.update(reportCases).set({ messageId: m.id }).where(eq(reportCases.id, claimed.id));
    await tx.update(routineRuns).set({ deliveredTo: "decision" }).where(eq(routineRuns.id, run.routineRunId!));
    return m;
  });
  if (!message) return false;
  if (message !== "duplicate") {
    publishMessageCreated(app, { id: run.botId, ownerId }, message);
    await app.notifications.notify({ userId: ownerId, botId: run.botId, kind: "suggestion", title: "Kommentar behöver beslut",
      body: question, urgent: false, link: { type: "bot", id: run.botId } }).catch(() => console.warn("Avisering saknas för kommentar."));
  }
  return true;
}

const uncertain = "Det gick inte att bekräfta utfallet. Kontrollera kommentaren i Relay innan du går vidare.";
async function finish(app: AppContext, row: Case, result: string, confirmed = false) {
  const message = await app.db.transaction(async tx => {
    const [closed] = await tx.update(reportCases).set({ phase: "social_closed", updatedAt: new Date(),
      payload: { ...row.payload, result, social: { ...row.payload.social!, confirmed } } })
      .where(and(eq(reportCases.id, row.id), eq(reportCases.phase, "social_acting"))).returning();
    if (!closed?.messageId) return;
    const [m] = await tx.select().from(messages).where(eq(messages.id, closed.messageId)).for("update");
    if (!m?.reportDecision?.selected) return;
    const [done] = await tx.update(messages).set({ reportDecision: { ...m.reportDecision, result },
      updatedAt: new Date() }).where(eq(messages.id, m.id)).returning();
    return done;
  });
  if (message) publishMessageCompleted(app, { id: row.botId, ownerId: row.ownerId }, message);
  return message?.reportDecision;
}

// Never retry a write after a crash. Check the exact same target on the next watch.
export async function recoverSocial(app: AppContext, run: RunRow, ownerId: string, signal: AbortSignal) {
  if (!run.routineId || run.manual || run.groupId) return;
  const lost = await app.db.select().from(reportCases).where(and(eq(reportCases.botId, run.botId),
    eq(reportCases.ownerId, ownerId), eq(reportCases.routineId, run.routineId),
    eq(reportCases.phase, "social_acting"), lt(reportCases.updatedAt, new Date(Date.now() - 120_000)))).limit(3);
  for (const row of lost) {
    const social = row.payload.social;
    if (!social) continue;
    const state = await socialState(social.target, relay(app, run, ownerId, social.pins, signal).read);
    await finish(app, row, state === "hidden" ? "Relay bekräftar att kommentaren är dold." : uncertain);
  }
}

export async function decideSocial(app: AppContext, ownerId: string, botId: string, messageId: string, choice: string) {
  if (choice !== "hide_comment" && choice !== "keep_comment") throw badRequest("Ogiltigt val.");
  const claim = await app.db.transaction(async tx => {
    const [entry] = await tx.select({ row: reportCases, run: runs }).from(reportCases)
      .innerJoin(runs, eq(runs.id, reportCases.runId)).innerJoin(bots, eq(bots.id, reportCases.botId))
      .where(and(eq(reportCases.messageId, messageId), eq(reportCases.botId, botId), eq(reportCases.ownerId, ownerId),
        eq(bots.ownerId, ownerId), eq(bots.archived, false), eq(runs.botId, botId))).for("update", { of: reportCases });
    if (!entry?.row.payload.social) throw notFound("Kommentaren");
    const { row, run } = entry;
    const [m] = await tx.select().from(messages).where(and(eq(messages.id, messageId), eq(messages.senderBotId, botId),
      eq(messages.threadId, run.threadId), eq(messages.runId, run.id))).for("update");
    const decision = m?.reportDecision;
    if (!decision?.options.some(o => o.id === choice) || row.routineId !== run.routineId) throw badRequest("Ogiltigt val.");
    if (decision.selected) {
      if (decision.selected !== choice) throw badRequest("Beslutet är redan fattat.");
      return { existing: decision };
    }
    const hide = choice === "hide_comment";
    if (row.phase !== "social_waiting" || (hide && (!isDeepStrictEqual(row.payload.social!.pins,
      await socialAccess.pins(tx, run, ownerId)) || Date.now() - row.createdAt.valueOf() > 24 * 3600_000))) {
      throw badRequest("Valet är inaktuellt. Kontrollera kommentaren och rutinens åtkomst.");
    }
    const result = hide ? undefined : "Jag avslutade ärendet utan att ändra kommentaren.";
    const [claimed] = await tx.update(reportCases).set({ phase: hide ? "social_acting" : "social_closed",
      payload: { ...row.payload, choice, result, social: { ...row.payload.social!, confirmed: !hide } },
      updatedAt: new Date() }).where(eq(reportCases.id, row.id)).returning();
    const [selected] = await tx.update(messages).set({ reportDecision: { ...decision, selected: choice, result },
      updatedAt: new Date() }).where(eq(messages.id, messageId)).returning();
    return { row: claimed!, run, message: selected! };
  });
  if (claim.existing) return { decision: claim.existing };
  const { row, message, run } = claim;
  publishMessageCompleted(app, { id: botId, ownerId }, message);
  if (choice === "keep_comment") return { decision: message.reportDecision! };
  const { target, pins } = row.payload.social!;
  const client = relay(app, run, ownerId, pins, AbortSignal.timeout(45_000));
  const before = await socialState(target, client.read);
  let confirmed = false;
  let result = "Kommentaren har ändrats eller kunde inte identifieras säkert. Jag har inte försökt dölja den.";
  if (before === "hidden") result = "Kommentaren var redan dold enligt Relay.";
  if (before === "visible") {
    await client.hide(target).catch(() => undefined);
    // A successful HTTP request is not proof of a moderation action.
    const after = await socialState(target, client.read);
    confirmed = after === "hidden";
    result = after === "hidden" ? "Relay bekräftar att kommentaren är dold." :
      after === "visible" ? "Kommentaren är fortfarande synlig enligt Relay. Kontrollera den i Facebook." : uncertain;
  }
  const decision = await finish(app, row, result, confirmed);
  if (!decision) throw badRequest("Kontrollera ärendets aktuella status.");
  return { decision };
}
