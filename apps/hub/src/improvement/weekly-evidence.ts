import { coveredMs } from "@redaktionen/shared";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { DbOrTx } from "../db/client.js";
import { approvals, toolCalls } from "../db/schema.js";
import type { RunRow } from "../services/serialize.js";

type Sample = Pick<RunRow, "id" | "status" | "startedAt" | "endedAt" | "checkStatus" | "reviewStatus" | "reviewCorrected">;

/** Only facts about the runs already listed in the reflection. No tool arguments,
 * connector names, model output or free-form error messages enter this summary. */
export async function weeklyEvidence(
  db: DbOrTx, botId: string, rows: Sample[], positive: Set<string>, negative: Set<string>,
): Promise<string[]> {
  if (rows.length < 2) return [];
  const ids = rows.map(r => r.id);
  const tool = sql<string>`case when ${toolCalls.connectorId} is null then ${toolCalls.tool} else 'connector' end`;
  const [calls, decisions] = await Promise.all([
    db.select({
      runId: toolCalls.runId, tool, outcome: toolCalls.outcome,
      ms: sql<number | null>`max(${toolCalls.durationMs})`,
    }).from(toolCalls).where(and(eq(toolCalls.botId, botId), inArray(toolCalls.runId, ids),
      inArray(toolCalls.outcome, ["ok", "error", "denied", "refused"])))
      .groupBy(toolCalls.runId, tool, toolCalls.outcome),
    db.select({ runId: approvals.runId, start: approvals.createdAt, end: approvals.decidedAt })
      .from(approvals).where(and(eq(approvals.botId, botId), inArray(approvals.runId, ids),
        isNotNull(approvals.decidedAt))),
  ]);
  const waits = new Map<string, [number, number][]>();
  for (const card of decisions) {
    if (!card.end) continue;
    const list = waits.get(card.runId) ?? [];
    list.push([card.start.getTime(), card.end.getTime()]);
    waits.set(card.runId, list);
  }
  const work: number[] = [];
  let waiting = 0;
  const clean = new Set<string>();
  const failures = rows.filter(r => r.status === "failed");
  const corrected = rows.filter(r => r.checkStatus === "corrected" || r.reviewStatus === "remarks" || r.reviewCorrected || negative.has(r.id));
  const issues = new Set(corrected.map(r => r.id));
  for (const r of rows) {
    if (r.status !== "completed") continue;
    if (!issues.has(r.id)) clean.add(r.id);
    if (!r.startedAt || !r.endedAt || r.endedAt < r.startedAt) continue;
    const start = r.startedAt.getTime(), end = r.endedAt.getTime();
    const delay = coveredMs(waits.get(r.id) ?? [], start, end);
    work.push(end - start - delay);
    waiting += delay;
  }
  const examples = (rs: string[]) => rs.slice(0, 2).map(id => `[run ${id}]`).join(" ");
  const liked = [...clean].filter(id => positive.has(id));
  const lines = [
    `Mönster i de ${rows.length} visade uppdragen. ${clean.size} klara utan registrerad rättelse eller kritik, varav ${liked.length} fick tummen upp. ${issues.size} med rättelse, anmärkning eller tummen ned. ${failures.length} misslyckades.`,
  ];
  if (liked.length) lines.push(`Positiva exempel ${examples(liked)}`);
  if (work.length >= 2) {
    work.sort((a, b) => a - b);
    const mid = Math.floor(work.length / 2);
    const median = (work[mid]! + work[Math.floor((work.length - 1) / 2)]!) / 2;
    lines.push(`Tid för ${work.length} slutförda uppdrag med tidsdata, exklusive väntan på beslut. Median ${Math.round(median)} ms, P90 ${work[Math.ceil(work.length * .9) - 1]} ms. Väntan på beslut totalt ${waiting} ms.`);
  }

  // Count distinct tasks, so retries within one task are not evidence of recurrence.
  const tools = new Map<string, { runs: Set<string>; failed: Set<string>; declined: Set<string>; ok: Set<string>; slow: Set<string> }>();
  for (const call of calls) {
    const name = toolLabels.get(call.tool);
    if (!name) continue;
    let group = tools.get(name);
    if (!group) {
      group = { runs: new Set(), failed: new Set(), declined: new Set(), ok: new Set(), slow: new Set() };
      tools.set(name, group);
    }
    group.runs.add(call.runId);
    if (call.outcome === "error") group.failed.add(call.runId);
    else if (call.outcome !== "ok") group.declined.add(call.runId);
    else {
      if (clean.has(call.runId)) group.ok.add(call.runId);
      if (call.ms != null && call.ms >= 5000) group.slow.add(call.runId);
    }
  }
  const recurring = [...tools].filter(([, g]) => g.runs.size >= 2)
    .sort(([a, x], [b, y]) => y.failed.size - x.failed.size || y.slow.size - x.slow.size || y.runs.size - x.runs.size || a.localeCompare(b));
  for (const [name, g] of recurring.slice(0, 3)) {
    const successful = [...g.ok].filter(id => !g.failed.has(id) && !g.declined.has(id));
    const sample = g.failed.size >= 2 ? `Exempel på fel ${examples([...g.failed])}`
      : g.slow.size >= 2 ? `Exempel på väntan ${examples([...g.slow])}`
      : successful.length ? `Exempel på slutförda uppdrag ${examples(successful)}` : "";
    lines.push(`${name} i ${g.runs.size} uppdrag. Fel i ${g.failed.size}, nekade eller spärrade anrop i ${g.declined.size}, lyckade anrop på minst 5 s i ${g.slow.size}, klart utan noterade problem i ${successful.length}. ${sample}`.trim());
  }
  return lines;
}

// Connector and unregistered tool names may have come from external text.
const toolLabels = new Map([
  ["connector", "Appkopplingar sammantaget"],
  ["web_search", "Webbsökning"], ["web_fetch", "Webbläsning"], ["delegate_research", "Parallell research"],
  ["search_tools", "Verktygssökning"], ["ask_bot", "Kollegafrågor"], ["hand_off", "Överlämningar"],
  ["read_file", "Filläsning"], ["write_file", "Filskrivning"], ["run_code", "Kodkörning"],
]);
