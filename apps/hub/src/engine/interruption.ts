import { and, desc, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "../db/client.js";
import { toolCalls } from "../db/schema.js";
import type { RunRow, ToolCallRow } from "../services/serialize.js";

type Write = Pick<ToolCallRow, "tool" | "outcome" | "errorCode" | "durationMs" | "approvalId">;
type Cause = "restart" | "shutdown";
export type Interruption = { message: string; check: boolean };

// Hints for a human reading this run's activity. Never use tool names to
// authorize an operation or copy arguments, connector text or errors into push.
function checkTarget(tool: string): string {
  if (tool.startsWith("relay__")) return "inlägget eller kommentaren i Relay och på Facebook";
  if (tool === "bildhantering__upload_image") return "senaste uppladdningarna i Bildnotisen";
  if (tool === "riks__create_article") return "utkasten på Notisen.se och bilderna i Bildnotisen";
  if (tool.startsWith("riks__")) return "artikeln och publiceringsstatusen på Notisen.se";
  if (tool.startsWith("hub__")) return "artikelversionen och ärendets status i HUB";
  if (tool.startsWith("leif__")) return "statusen i Leif";
  if (tool === "send_email" || tool.startsWith("gmail__")) return "Skickat och Utkast i mejlen";
  if (tool === "hand_off") return "överlämningen hos mottagande bot";
  return "resultatet där åtgärden skulle utföras";
}

// A transport timeout can hide a committed write. An "ok" tool may have
// changed something too, without proving the final result of the entire job.
export function interruptionNotice(cause: Cause, writes: readonly Write[]): Interruption {
  const reason = cause === "restart" ? "Hubben startades om" : "Hubben stängdes av";
  const start = reason + " medan uppdraget pågick.";
  const uncertain = writes.find(w => w.outcome === "running" ||
    (w.outcome === "aborted" && (!w.approvalId || w.durationMs !== null)) ||
    (w.outcome === "error" && (!w.errorCode || ["connector_timeout", "connector_connection_lost",
      "connector_error", "tool_failed"].includes(w.errorCode))));
  const step = uncertain ?? writes.find(w => w.outcome === "ok");
  if (!step) return { check: false, message: start + " Uppdraget avbröts. Du kan se de senaste stegen i Aktivitet." };
  const detail = uncertain ? "En ändring kan ha gått igenom utan kvitto." : "Ett skrivsteg fick svar före avbrottet.";
  return { check: true, message: start + " " + detail +
    " Öppna uppdraget i Aktivitet och kontrollera " + checkTarget(step.tool) + " innan du försöker igen." };
}

/** Read the audit trail before endRun closes open calls. Never replay a write. */
export async function interruptedRun(db: DbOrTx, run: RunRow, cause: Cause): Promise<Interruption> {
  const writes = await db.select({ tool: toolCalls.tool, outcome: toolCalls.outcome, errorCode: toolCalls.errorCode,
    durationMs: toolCalls.durationMs, approvalId: toolCalls.approvalId }).from(toolCalls)
    .where(and(eq(toolCalls.runId, run.id), eq(toolCalls.botId, run.botId), eq(toolCalls.toolClass, "write"),
      inArray(toolCalls.outcome, ["running", "aborted", "error", "ok"])))
    .orderBy(desc(toolCalls.createdAt), desc(toolCalls.id));
  if (!writes.length && run.status === "queued" && !run.startedAt) {
    const reason = cause === "restart" ? "startades om" : "stängdes av";
    return { check: false, message: "Uppdraget låg i kö när hubben " + reason + " och hann aldrig starta." };
  }
  return interruptionNotice(cause, writes);
}
