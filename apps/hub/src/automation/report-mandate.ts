import { randomUUID } from "node:crypto";
import { and, eq, inArray, ne } from "drizzle-orm";
import type { AppContext } from "../context.js";
import type { DbOrTx } from "../db/client.js";
import { bots, connectors, connectorTools, routines } from "../db/schema.js";
import { sha256 } from "../lib/crypto.js";
import type { RunRow } from "../services/serialize.js";
import { wrapToolResult } from "../gateway/wrap.js";
import { extractLinks } from "../gateway/links.js";

const urls: Record<string, string> = {
  hub: "https://hub.notisen.se/api/mcp",
  atlas: "https://atlas.srv1589190.hstgr.cloud/api/mcp",
  relay: "https://relay.notisen.se/mcp",
};
const writes = new Set(["hub__article_update", "hub__article_publish", "hub__error_report_update", "atlas__logga_fel"]);
const operations = new Set([...writes, "hub__article", "hub__error_report", "hub__error_reports",
  "atlas__fellogg", "relay__list_posts", "relay__get_post"]);
type Pin = { id: string; hash: string; write: boolean };
type Scope = { ownerId: string; botId: string; routineId: string; taskHash: string; binding: string };
const reviewReads = new Set(["hub__error_reports", "hub__error_report", "hub__article"]);
export type ReportMandate = Scope & {
  since: number; tools: Record<string, Pin>;
  /** Source review only. No standing write permission, even for an unequivocal error. */
  mode?: "review"; reviewFrom?: number;
};

export function reviewStart(grant: ReportMandate) {
  return grant.mode === "review" && grant.reviewFrom !== undefined && Number.isSafeInteger(grant.reviewFrom)
    ? Math.max(grant.since - 86_400_000, Math.min(grant.reviewFrom, grant.since)) : grant.since;
}

async function scope(db: DbOrTx, id: string, owner: string, bot: string) {
  const [r] = await db.select({ grant: routines.reportMandate, task: routines.task, binding: routines.slackWatchId,
    schedule: routines.schedule, important: routines.important, skill: routines.skillId }).from(routines)
    .innerJoin(bots, eq(bots.id, routines.botId)).where(and(eq(routines.id, id), eq(routines.botId, bot),
      eq(routines.ownerId, owner), eq(bots.ownerId, owner), eq(bots.archived, false), eq(bots.paused, false),
      eq(bots.autonomy, "free"), eq(routines.status, "active"), eq(routines.delivery, "updates"),
      ne(routines.slackWatchTokenEnc, "")));
  if (!r?.binding || r.important || r.skill || r.schedule.kind !== "interval" ||
      !r.task.includes("#error-reports (" + r.binding.split(":")[2] + ")")) return null;
  return r;
}

// Administrative provisioning only. A Slack post, routine form or model can never issue this grant.
export async function grantReportMandate(db: DbOrTx, input: Scope & { mode?: "review"; reviewFrom?: number }) {
  return db.transaction(async tx => {
    await tx.select({ id: routines.id }).from(routines).where(eq(routines.id, input.routineId)).for("update");
    const r = await scope(tx, input.routineId, input.ownerId, input.botId);
    if (!r || r.binding !== input.binding || sha256(r.task) !== input.taskHash) throw Error("Fel bevakning.");
    const rows = await tx.select({ server: connectors, t: connectorTools }).from(connectorTools)
      .innerJoin(connectors, eq(connectors.id, connectorTools.connectorId))
      .where(and(inArray(connectors.slug, Object.keys(urls)), eq(connectors.kind, "remote"), eq(connectors.enabled, true),
        eq(connectorTools.available, true), eq(connectorTools.reviewed, true)));
    const required = input.mode === "review" ? reviewReads : operations;
    const tools: Record<string, Pin> = {};
    for (const { server, t } of rows) {
      const name = server.slug + "__" + t.name;
      const write = writes.has(name);
      if (!required.has(name) || server.url !== urls[server.slug] || t.reviewedHash !== t.contentHash ||
          t.toolClass !== (write ? "write" : "read") || t.categories.some(c => !write || c !== "send_external")) continue;
      if (tools[name]) throw Error("Flera anslutningar med samma namn.");
      tools[name] = { id: server.id, hash: t.contentHash, write };
    }
    for (const name of required) if (!tools[name]) throw Error("Saknar granskat verktyg " + name);
    const grant: ReportMandate = { ...input, since: Date.now(), tools };
    await tx.update(routines).set({ reportMandate: grant }).where(eq(routines.id, input.routineId));
    return grant;
  });
}

export async function reportGrant(db: DbOrTx, run: RunRow, ownerId: string) {
  if (run.trigger !== "routine" || run.groupId || run.manual || !run.routineId || !run.routineRunId ||
      run.triggerMessageId || run.skillId || run.important) return null;
  const r = await scope(db, run.routineId, ownerId, run.botId);
  const grant = r?.grant;
  if (!r || !grant || grant.ownerId !== ownerId || grant.botId !== run.botId || grant.routineId !== run.routineId ||
      grant.binding !== r.binding || grant.taskHash !== sha256(r.task) || grant.since > run.createdAt.valueOf()) return null;
  return grant;
}

// This closure never goes into tools, serialized run state or a prompt. Only the case state machine
// constructs writes. Re-check revocation, actual resolved connector, rule and review on every call.
export function reportTools(app: AppContext, run: RunRow, grant: ReportMandate, signal: AbortSignal) {
  const seen = new Set<string>();
  return async (name: string, args: Record<string, unknown>): Promise<unknown> => {
    signal.throwIfAborted();
    const current = await reportGrant(app.db, run, grant.ownerId);
    if (current?.since !== grant.since || current.mode !== grant.mode) throw Error("Ärendet saknar aktivt mandat.");
    const web = name === "web_fetch" || name === "web_search";
    const pin = current.tools[name];
    if (current.mode === "review" && !web && (!reviewReads.has(name) || pin?.write !== false))
      throw Error("Bevakningen får bara läsa anmälan, artikeln och källorna.");
    if (!web && (!pin || !operations.has(name))) throw Error("Okänt ärendeverktyg.");
    const res = await app.gateway.invoke({
      ownerId: grant.ownerId, botId: grant.botId, runId: run.id, threadId: run.threadId,
      humanSourceMessageId: null, approvedOnceTools: [], tainted: true, memoryBlocked: true, signal,
      reportTool: web ? "web" : { ...pin!, url: urls[name.split("__")[0]!]! }, seenUrls: [...seen],
      relayRead: pin && (name === "relay__list_posts" || name === "relay__get_post")
        ? { connectorId: pin.id, operation: name === "relay__list_posts" ? "list_posts" : "get_post" } : undefined,
      call: { id: randomUUID(), name, arguments: JSON.stringify(args) },
    });
    if (res.kind !== "result") throw Error("Ingen bekräftelse.");
    const raw = res.content.split("\n").slice(2, -1).join("\n");
    if (wrapToolResult(name, raw) !== res.content || /^Fel:/u.test(raw)) throw Error("Verktyget kunde inte verifieras.");
    if (name === "hub__article" || name === "web_search") for (const link of extractLinks(raw)) seen.add(link);
    if (web) return raw;
    const value = JSON.parse(raw);
    if (!value || value.isError || value.error || value.truncated) throw Error("Ofullständigt underlag.");
    return value;
  };
}
