import { and, asc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { DbOrTx } from "../db/client.js";
import { connectorTools, exchanges, routineRuns, routines, runs, toolCalls } from "../db/schema.js";
import type { RunRow } from "../services/serialize.js";

export const BLOCKED_NEWS = "Nyhetsuppdraget blev inte klart. ";

// Only repair a missing verification. A failed or inconclusive read stays a failure,
// as does an ambiguous handoff. Never infer an article from model prose.
export async function missingArticleRead(db: DbOrTx, run: RunRow, ownerId: string) {
  if (run.trigger !== "handoff" || !run.exchangeId) return null;
  const rows = await db.select({ tool: toolCalls.tool, connector: toolCalls.connectorId,
    result: toolCalls.outcome, ref: toolCalls.editorial, args: toolCalls.arguments })
    .from(toolCalls).where(and(eq(toolCalls.runId, run.id), eq(toolCalls.botId, run.botId),
      inArray(toolCalls.tool, ["riks__get_article", "riks__update_article", "riks__publish_article"])))
    .orderBy(asc(toolCalls.createdAt), asc(toolCalls.finishedAt));
  let pending: { connector: string; article: string } | null = null;
  for (const row of rows) {
    if (row.tool === "riks__get_article") {
      if (pending && row.connector === pending.connector && row.args.id === pending.article) pending = null;
      continue;
    }
    const ref = row.ref;
    if (row.result !== "ok" || !row.connector || ref?.site !== "riks" ||
        ref.ownerId !== ownerId || (ref.action !== "publish" && ref.action !== "update") ||
        (pending && (pending.connector !== row.connector || pending.article !== ref.article))) return null;
    pending = { connector: row.connector, article: ref.article };
  }
  return pending;
}

const labels: Record<string, string> = {
  search: "Sökning i Leif", hand_off: "Överlämning", create_article: "Skapa utkast",
  publish_article: "Publicering", update_article: "Ändring av artikel", get_article: "Kontroll av artikel",
};

// Never copy a connector error, model text or article body into the other bot's history.
function safeReason(error: string | null, outcome: string) {
  if (outcome === "error") return "verktygsanropet misslyckades";
  if (outcome === "denied") return "ägaren nekade åtgärden";
  if (error?.includes("efter kvitterad")) return "överlämningen har inte kvitterats av rätt mottagare";
  if (error?.includes("Artikelns identitet")) return "befintlig artikel kunde inte styrkas i båda leden";
  if (error?.includes("originalkälla från överlämningen")) return "utkastet eller källorna stämde inte med överlämningen";
  if (error?.includes("utkast")) return "utkastet, kategorin eller källan kunde inte styrkas";
  if (error?.includes("inaktuellt")) return "mandatet är inaktuellt";
  if (error?.includes("Mejl är")) return "mejl kan inte ge skrivbehörighet";
  if (error?.includes("innehåll utifrån")) return "externt innehåll saknar mandat";
  return "åtgärden nekades av behörighetsreglerna";
}

/** Called with the current run locked. A tool refusal is returned to the model
 * as data. A later TYST, handoff_accept or optimistic summary isn't delivery.
 * Child and parent serialize their final status on the parent run; the child
 * can finish before OR after the routine history has been settled. */
export async function newsFailure(tx: DbOrTx, run: RunRow) {
  if (run.trigger !== "handoff" && !(run.trigger === "routine" && !run.triggerMessageId)) return null;
  let parent = run.id;
  if (run.trigger === "handoff") {
    if (!run.exchangeId) return null;
    const [ex] = await tx.select({ parent: exchanges.askerRunId }).from(exchanges)
      .where(and(eq(exchanges.id, run.exchangeId), eq(exchanges.kind, "handoff"), eq(exchanges.depth, 1),
        eq(exchanges.targetRunId, run.id), eq(exchanges.targetBotId, run.botId),
        eq(exchanges.askerOwnerId, exchanges.targetOwnerId), eq(exchanges.crossOwner, false)));
    if (!ex?.parent) return null;
    parent = ex.parent;
  }
  const [root] = await tx.select({ rr: routineRuns.id, error: routineRuns.error, status: runs.status,
    grant: routines.newsMandate }).from(runs)
    .innerJoin(routineRuns, and(eq(routineRuns.id, runs.routineRunId), eq(routineRuns.runId, runs.id),
      eq(routineRuns.backgroundThreadId, runs.threadId)))
    .innerJoin(routines, and(eq(routines.id, runs.routineId), eq(routines.botId, runs.botId)))
    .where(and(eq(runs.id, parent), eq(runs.trigger, "routine"), isNull(runs.triggerMessageId),
      isNotNull(routines.newsMandate))).for("update", { of: runs });
  if (!root?.grant) return null;
  if (parent === run.id && root.error?.startsWith(BLOCKED_NEWS)) return { error: root.error, parentHistory: null };
  const log = await tx.select({ tool: toolCalls.tool, name: connectorTools.name, connector: toolCalls.connectorId,
    outcome: toolCalls.outcome, error: toolCalls.error, ref: toolCalls.editorial }).from(toolCalls)
    .leftJoin(connectorTools, and(eq(connectorTools.connectorId, toolCalls.connectorId), eq(connectorTools.modelName, toolCalls.tool)))
    .where(and(eq(toolCalls.runId, run.id), eq(toolCalls.botId, run.botId),
      inArray(toolCalls.outcome, ["error", "denied", "refused", "ok"])))
    .orderBy(asc(toolCalls.createdAt), asc(toolCalls.finishedAt));
  const failures = new Map<string, string>();
  const pending = new Set<string>();
  for (const call of log) {
    const name = call.tool === "hand_off" ? "hand_off" : call.name;
    if (!name || !Object.hasOwn(labels, name)) continue;
    if (name !== "hand_off" && call.connector !== (name === "search" ? root.grant.leifConnectorId : root.grant.riksConnectorId)) continue;
    if (call.outcome !== "ok") failures.set(name, labels[name] + " – " + safeReason(call.error, call.outcome) + ".");
    else if (name === "create_article" && !call.ref) failures.set(name, "Utkastet saknar bekräftat artikel-id.");
    else {
      failures.delete(name);
      if (name === "publish_article" || name === "update_article") {
        if (call.ref?.article) pending.add(call.ref.article);
        else failures.set(name, labels[name] + " saknar kvitto med artikel-id.");
      }
      if (name === "get_article" && call.ref?.action === "inspect" &&
          call.ref.ownerId === root.grant.ownerId && call.ref.linkHash) pending.delete(call.ref.article);
    }
  }
  if (pending.size) failures.set("readback", "Ändringen är skickad men publicerad artikel har inte kunnat bekräftas. Läs tillbaka den innan du försöker igen.");
  if (!failures.size) return null;
  const error = BLOCKED_NEWS + [...failures.values()].join(" ");
  if (parent === run.id) return { error, parentHistory: null };
  if (root.status === "completed") {
    await tx.update(runs).set({ status: "failed", error }).where(eq(runs.id, parent));
  }
  const [row] = await tx.update(routineRuns).set({
    error, result: null, ...(root.status === "completed" ? { status: "failed" as const } : {}),
  }).where(and(eq(routineRuns.id, root.rr), inArray(routineRuns.status, ["running", "completed"]))).returning({ id: routineRuns.id });
  return { error, parentHistory: row?.id ?? null };
}
