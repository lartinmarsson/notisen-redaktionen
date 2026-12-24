import { and, asc, eq, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { sha256 } from "../lib/crypto.js";
import type { DbOrTx } from "../db/client.js";
import { bots, connectorTools, exchanges, routineRuns, routines, runs, threadParticipants, threads, toolCalls } from "../db/schema.js";
import { insertMessageRow } from "../services/messages.js";
import { followupReason } from "../gateway/news-reasons.js";
import { matchesHandoffSources, type NewsMandate } from "../gateway/news-mandate.js";
import { directContacts, newsSourceHash } from "../gateway/tools/web-fetch.js";
import { newsOriginal } from "../gateway/news-original.js";
import type { Exchange } from "@redaktionen/shared";
import type { ExchangeRow, RunRow } from "../services/serialize.js";

export const BLOCKED_NEWS = "Nyhetsuppdraget blev inte klart. ";

/** Project a partial delivery for both old and new handoff cards. The failed
 * edit stays in the audit history. Neither a model's answer nor a successful
 * tool transport is evidence that the article became public. */
export async function publishedEdits(db: DbOrTx, rows: ExchangeRow[]) {
  const targets = new Map(rows.flatMap(r =>
    r.kind === "handoff" && !r.crossOwner && r.askerOwnerId === r.targetOwnerId && r.targetRunId &&
    r.status === "failed" && r.statusMessage?.startsWith(BLOCKED_NEWS)
      ? [[r.targetRunId, r] as const] : []));
  const result = new Map<string, Exchange["publishedEdit"]>();
  if (!targets.size) return result;
  const log = await db.select({ run: toolCalls.runId, bot: toolCalls.botId, connector: toolCalls.connectorId,
    tool: toolCalls.tool, ref: toolCalls.editorial, outcome: toolCalls.outcome }).from(toolCalls)
    .where(and(inArray(toolCalls.runId, [...targets.keys()]),
      inArray(toolCalls.tool, ["riks__publish_article", "riks__get_article", "riks__update_article"])))
    .orderBy(asc(toolCalls.createdAt), asc(toolCalls.finishedAt));
  const publications = new Map<string, { connector: string; article: string; visible: boolean; edit?: Exchange["publishedEdit"] }>();
  for (const call of log) {
    const target = targets.get(call.run);
    if (!target || target.targetBotId !== call.bot || !call.connector) continue;
    const ref = call.ref?.site === "riks" && call.ref.ownerId === target.targetOwnerId ? call.ref : null;
    if (call.tool === "riks__publish_article" && call.outcome === "ok" && ref?.action === "publish") {
      publications.set(call.run, { connector: call.connector, article: ref.article, visible: false });
    }
    const p = publications.get(call.run);
    if (!p || p.connector !== call.connector) continue;
    if (call.tool === "riks__get_article" && call.outcome === "ok" && ref?.action === "inspect" &&
        ref.linkHash && ref.article === p.article) p.visible = true;
    if (call.tool === "riks__update_article") {
      if (call.outcome === "refused" || call.outcome === "denied") p.edit = "blocked";
      else if (call.outcome === "error") p.edit = "unconfirmed";
      else if (call.outcome === "ok" && ref?.action === "update" && ref.article === p.article) p.edit = undefined;
    }
  }
  for (const [run, p] of publications) if (p.visible && p.edit) result.set(run, p.edit);
  return result;
}

async function newsLog(db: DbOrTx, run: RunRow) {
  return db.select({ tool: toolCalls.tool, name: connectorTools.name, connector: toolCalls.connectorId,
    image: sql<string | null>`${toolCalls.arguments} -> 'image' ->> 'src'`,
    outcome: toolCalls.outcome, error: toolCalls.error, code: toolCalls.errorCode, ref: toolCalls.editorial,
    argId: sql<string | null>`${toolCalls.arguments} ->> 'id'` }).from(toolCalls)
    .leftJoin(connectorTools, and(eq(connectorTools.connectorId, toolCalls.connectorId), eq(connectorTools.modelName, toolCalls.tool)))
    .where(and(eq(toolCalls.runId, run.id), eq(toolCalls.botId, run.botId),
      inArray(toolCalls.outcome, ["error", "denied", "refused", "ok"])))
    .orderBy(asc(toolCalls.createdAt), asc(toolCalls.finishedAt));
}

type Check = { connector: string; article: string; publish: boolean; uncertain: boolean; attempted: boolean };
// A draft edit is private. A publish or live edit needs a *later*, confirmed
// public read. A transport interruption may also have committed a write, but
// only a prior server receipt can identify its target. Never replay a write.
function publicationChecks(log: Awaited<ReturnType<typeof newsLog>>, ownerId: string, connectorId?: string) {
  const known = new Map<string, "draft" | "publish" | "inspect">();
  const illustrations = new Map<string, string>();
  const pending = new Map<string, Check>();
  for (const row of log) {
    const connector = row.connector;
    if (!connector || (connectorId ? connector !== connectorId : !row.tool.startsWith("riks__"))) continue;
    const ref = row.ref?.ownerId === ownerId && row.ref.site === "riks" ? row.ref : null;
    const article = ref?.article ?? row.argId;
    if (!article) continue;
    const key = connector + ":" + article;
    if (row.name === "create_article" && row.outcome === "ok" && ref?.action === "draft") {
      known.set(key, "draft");
      if (row.image?.startsWith("images/editorial/")) illustrations.set(key, sha256(row.image));
    }
    if (row.name === "get_article") {
      const check = pending.get(key);
      if (check) check.attempted = true;
      if (row.outcome === "ok" && ref?.action === "inspect" && ref.linkHash) {
        known.set(key, "inspect");
        // Visibility confirms a publish, but not the contents of a timed-out edit.
        if (check && (!check.uncertain || check.publish) &&
          (!illustrations.has(key) || illustrations.get(key) === ref.imageHash)) pending.delete(key);
      }
      continue;
    }
    const publish = row.name === "publish_article";
    if (!publish && (row.name !== "update_article" || known.get(key) === "draft")) continue;
    const uncertain = row.outcome === "error" && (row.code === "connector_timeout" || row.code === "connector_connection_lost");
    const prior = known.get(key);
    if (uncertain ? (publish ? prior !== "draft" : prior !== "inspect" && prior !== "publish")
      : row.outcome !== "ok" || ref?.action !== (publish ? "publish" : "update")) continue;
    // From now on an edit is a live write, even before the first readback.
    // A public read can confirm visibility but cannot resolve a timed-out edit.
    if (publish && !uncertain) known.set(key, "publish");
    pending.set(key, { connector, article, publish, uncertain, attempted: false });
  }
  return [...pending.values()];
}

// Only repair a missing verification, never repeat a failed or inconclusive read.
export async function missingArticleRead(db: DbOrTx, run: RunRow, ownerId: string) {
  if (run.trigger !== "handoff" || !run.exchangeId) return null;
  const pending = publicationChecks(await newsLog(db, run), ownerId);
  return pending.length === 1 && !pending[0]!.attempted ? pending[0]! : null;
}

const labels: Record<string, string> = {
  search: "Sökning i Leif", hand_off: "Överlämning", create_article: "Skapa utkast",
  publish_article: "Publicering", update_article: "Ändring av artikel", get_article: "Kontroll av artikel",
};

// Discovery can fail while the watch still reads the original and delivers
// the story. Do not retroactively invalidate that delivery when the editor
// is queued behind another story. Neither a search snippet nor a model's
// claim of success counts as a read.
async function deliveredFromSource(tx: DbOrTx, run: RunRow, grant: NewsMandate) {
  const handoff = alias(toolCalls, "news_handoff");
  const reads = await tx.select({
    args: toolCalls.arguments, ref: toolCalls.editorial, question: exchanges.question, remaining: exchanges.remaining,
  }).from(exchanges)
    .innerJoin(handoff, and(eq(handoff.id, exchanges.askerToolCallId), eq(handoff.exchangeId, exchanges.id),
      eq(handoff.botId, run.botId), eq(handoff.runId, run.id), eq(handoff.tool, "hand_off"), eq(handoff.outcome, "ok")))
    .innerJoin(toolCalls, and(eq(toolCalls.runId, run.id), eq(toolCalls.botId, run.botId),
      eq(toolCalls.tool, "web_fetch"), isNull(toolCalls.connectorId), eq(toolCalls.outcome, "ok"),
      lte(toolCalls.finishedAt, exchanges.createdAt)))
    .where(and(eq(exchanges.askerRunId, run.id), eq(exchanges.kind, "handoff"), eq(exchanges.depth, 1),
      eq(exchanges.askerBotId, grant.sourceBotId), eq(exchanges.targetBotId, grant.targetBotId),
      eq(exchanges.askerOwnerId, grant.ownerId), eq(exchanges.targetOwnerId, grant.ownerId),
      eq(exchanges.crossOwner, false), inArray(exchanges.status, ["running", "accepted", "completed"])));
  return reads.some(({ args, ref, ...link }) => ref?.site === "web" && ref.action === "inspect" &&
    ref.ownerId === grant.ownerId && !args.orgnr && !directContacts(typeof args.fraga === "string" ? args.fraga : undefined) &&
    typeof args.url === "string" && ref.article === newsSourceHash(newsOriginal(args.url)) &&
    matchesHandoffSources([{ url: newsOriginal(args.url) }], link));
}

// Never copy a connector error, model text or article body into the other bot's history.
function safeReason(error: string | null, outcome: string) {
  if (outcome === "error") return "verktygsanropet misslyckades";
  if (outcome === "denied") return "ägaren nekade åtgärden";
  const detail = followupReason(error);
  if (detail) return detail;
  if (error === "Artikel-id saknas eller artikeln har redan publicerats.") return "artikel-id saknades eller artikeln var redan publicerad";
  if (error?.includes("efter kvitterad")) return "överlämningen har inte kvitterats av rätt mottagare";
  if (error?.includes("Artikelns identitet")) return "befintlig artikel kunde inte styrkas i båda leden";
  if (error?.includes("originalkälla från överlämningen")) return "utkastet eller källorna stämde inte med överlämningen";
  if (error?.includes("utkast")) return "utkastet, kategorin eller källan kunde inte styrkas";
  if (error?.includes("inaktuellt")) return "mandatet är inaktuellt";
  if (error?.includes("Mejl är")) return "mejl kan inte ge skrivbehörighet";
  if (error?.includes("innehåll utifrån")) return "externt innehåll saknar mandat";
  return "åtgärden nekades av behörighetsreglerna";
}

const member = alias(threadParticipants, "news_alert_owner");
// Called only at the end of the editor's attempts. A single handoff is allowed
// per routine run. Claim its delivery atomically, even when both runs settle at
// once. Never route a failure to the child, a Slack channel or a new owner.
async function privateAlert(tx: DbOrTx, root: {
  rr: string; thread: string; bot: string; owner: string; routine: string;
}, parent: string, checks: Check[]) {
  const [recipient] = await tx.select({ id: bots.id, ownerId: bots.ownerId }).from(bots)
    .innerJoin(threadParticipants, eq(threadParticipants.botId, bots.id))
    .innerJoin(threads, and(eq(threads.id, threadParticipants.threadId), eq(threads.type, "private")))
    .innerJoin(member, and(eq(member.threadId, threads.id), eq(member.userId, bots.ownerId)))
    .where(and(eq(bots.id, root.bot), eq(bots.ownerId, root.owner), eq(threads.id, root.thread)))
    .for("share", { of: bots });
  if (!recipient) return null;
  const [claimed] = await tx.update(routineRuns).set({ deliveredTo: "decision" }).where(and(
    eq(routineRuns.id, root.rr), eq(routineRuns.runId, parent), isNull(routineRuns.deliveredTo),
  )).returning({ id: routineRuns.id });
  if (!claimed) return null;
  const check = checks.length === 1 ? checks[0] : null;
  const target = check ? "artikel `" + check.article + "`" : "artikeln";
  const issue = !check ? "Jag saknar ett entydigt kvitto efter en ändring på Notisen.se."
    : check.uncertain ? "Jag fick inget svar som bekräftar " + (check.publish ? "publiceringen" : "uppdateringen") +
      " av " + target + " på Notisen.se. Den kan ha gått igenom."
    : "Jag skickade " + (check.publish ? "publiceringen" : "uppdateringen") + " av " + target +
      " till Notisen.se men kunde inte bekräfta att den syns för läsarna.";
  const message = await insertMessageRow(tx, {
    threadId: root.thread, senderType: "bot", senderBotId: root.bot, runId: parent,
    routineId: root.routine, important: true,
    text: issue + " Vill du att jag kontrollerar den igen innan vi gör fler ändringar?",
  });
  return { bot: recipient, message };
}

/** Called with the current run locked. A tool refusal is returned to the model
 * as data. A later TYST, handoff_accept or optimistic summary isn't delivery.
 * Child and parent serialize their final status on the parent run; the child
 * can finish before OR after the routine history has been settled. */
export function newsSkipReason(answer?: string | null) {
  const text = answer?.trim().replace(/^\*+/, "").toLowerCase() ?? "";
  const reasons = ["Dubblett", "Inaktuell", "Källstöd saknas", "Bild saknas", "Ingen ny uppgift", "Redaktionellt beslut"];
  return reasons.find(r => text.startsWith(r.toLowerCase()) && !/\p{L}/u.test(text[r.length] ?? ""));
}

// Persist only controlled labels. Publication comes from receipts, never prose.
function deliveryLabel(log: Awaited<ReturnType<typeof newsLog>>, grant: NewsMandate, answer?: string | null) {
  const calls = log.filter(c => c.connector === grant.riksConnectorId && c.outcome === "ok" &&
    c.ref?.ownerId === grant.ownerId && c.ref.site === "riks");
  for (const [i,c] of calls.entries()) {
    if (c.ref?.action !== "publish" && c.ref?.action !== "update") continue;
    if (calls.slice(i+1).some(later => later.ref?.action === "inspect" && later.ref.linkHash &&
      later.ref.article === c.ref?.article)) {
      return calls.some(p => p.ref?.action === "publish" && p.ref.article === c.ref?.article) ? "Publicerad" : "Uppdaterad";
    }
  }
  if (calls.some(c => c.ref?.action === "draft")) return "Ej publicerad · utkast finns";
  const reason = newsSkipReason(answer);
  if (reason) return "Ej publicerad · " + reason.toLowerCase();
  if (log.some(c => c.tool === "web_fetch" && c.outcome === "error")) return "Ej publicerad · källfel i körningen";
  return "Ej publicerad · skäl saknas";
}

export async function newsFailure(tx: DbOrTx, run: RunRow, answer?: string | null) {
  if (run.trigger !== "handoff" && !(run.trigger === "routine" && !run.triggerMessageId)) return null;
  let parent = run.id;
  let sender: { bot: string; owner: string } | undefined;
  if (run.trigger === "handoff") {
    if (!run.exchangeId) return null;
    const [ex] = await tx.select({ parent: exchanges.askerRunId, bot: exchanges.askerBotId, owner: exchanges.askerOwnerId }).from(exchanges)
      .where(and(eq(exchanges.id, run.exchangeId), eq(exchanges.kind, "handoff"), eq(exchanges.depth, 1),
        eq(exchanges.targetRunId, run.id), eq(exchanges.targetBotId, run.botId),
        eq(exchanges.askerOwnerId, exchanges.targetOwnerId), eq(exchanges.crossOwner, false)));
    if (!ex?.parent) return null;
    parent = ex.parent;
    sender = ex;
  }
  const [root] = await tx.select({ rr: routineRuns.id, error: routineRuns.error, status: runs.status,
    thread: runs.threadId, bot: runs.botId, owner: routines.ownerId, routine: routines.id,
    grant: routines.newsMandate }).from(runs)
    .innerJoin(routineRuns, and(eq(routineRuns.id, runs.routineRunId), eq(routineRuns.runId, runs.id),
      eq(routineRuns.botId, runs.botId), eq(routineRuns.routineId, runs.routineId),
      eq(routineRuns.backgroundThreadId, runs.threadId)))
    .innerJoin(routines, and(eq(routines.id, runs.routineId), eq(routines.botId, runs.botId)))
    .where(and(eq(runs.id, parent), eq(runs.trigger, "routine"), isNull(runs.triggerMessageId),
      isNotNull(routines.newsMandate))).for("update", { of: runs });
  if (!root?.grant) return null;
  if (parent === run.id && root.error?.startsWith(BLOCKED_NEWS)) return { error: root.error, parentHistory: null, alert: null };
  const log = await newsLog(tx, run);
  const failures = new Map<string, string>();
  const pending = publicationChecks(log, root.grant.ownerId, root.grant.riksConnectorId);
  let noReceipt = false;
  let transientSearchOnly = true;
  for (const call of log) {
    const name = call.tool === "hand_off" ? "hand_off" : call.name;
    if (!name || !Object.hasOwn(labels, name)) continue;
    if (name !== "hand_off" && call.connector !== (name === "search" ? root.grant.leifConnectorId : root.grant.riksConnectorId)) continue;
    if (name === "search" && call.outcome !== "ok" && (call.outcome !== "error" ||
        !["connector_unreachable", "connector_connection_lost", "connector_timeout"].includes(call.code ?? ""))) {
      transientSearchOnly = false;
    }
    if (call.outcome !== "ok") failures.set(name, labels[name] + " – " + safeReason(call.error, call.outcome) + ".");
    else if (name === "create_article" && !call.ref) failures.set(name, "Utkastet saknar bekräftat artikel-id.");
    else {
      failures.delete(name);
      if ((name === "publish_article" || name === "update_article") && !call.ref?.article) {
        noReceipt = true;
        failures.set(name, labels[name] + " saknar kvitto med artikel-id.");
      }
    }
  }
  if (pending.length) failures.set("readback", "Ändringen är skickad men publicerad artikel har inte kunnat bekräftas. Läs tillbaka den innan du försöker igen.");
  if (!failures.size) {
    if (sender && run.exchangeId && root.grant.targetBotId === run.botId && root.grant.ownerId === sender.owner) {
      await tx.update(exchanges).set({ statusMessage: deliveryLabel(log, root.grant, answer) })
        .where(and(eq(exchanges.id, run.exchangeId), eq(exchanges.status, "accepted"), eq(exchanges.targetRunId, run.id)));
    }
    return null;
  }
  if (parent === run.id && transientSearchOnly && failures.size === 1 && failures.has("search") &&
      log.some(c => c.tool === "hand_off" && c.outcome === "ok") && await deliveredFromSource(tx, run, root.grant)) return null;
  const error = BLOCKED_NEWS + [...failures.values()].join(" ");
  if (parent === run.id) return { error, parentHistory: null, alert: null };
  const alert = (pending.length || noReceipt) && sender?.owner === root.owner && sender.bot === root.bot &&
    root.grant.ownerId === root.owner && root.grant.sourceBotId === root.bot &&
    root.grant.targetBotId === run.botId && root.grant.routineId === root.routine
    ? await privateAlert(tx, root, parent, pending) : null;
  if (root.status === "completed") {
    await tx.update(runs).set({ status: "failed", error }).where(eq(runs.id, parent));
  }
  const [row] = await tx.update(routineRuns).set({
    error, result: null, ...(root.status === "completed" ? { status: "failed" as const } : {}),
  }).where(and(eq(routineRuns.id, root.rr), inArray(routineRuns.status, ["running", "completed"]))).returning({ id: routineRuns.id });
  return { error, parentHistory: row?.id ?? (alert ? root.rr : null), alert };
}
