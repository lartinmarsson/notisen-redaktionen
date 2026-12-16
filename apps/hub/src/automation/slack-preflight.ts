import { randomUUID } from "node:crypto";
import { and, desc, eq, gte, inArray, isNull, lt, lte, ne, or } from "drizzle-orm";
import type { AppContext } from "../context.js";
import { botConnectors, connectorConnections, connectors, connectorTools, routineRuns, routines, runs, toolCalls } from "../db/schema.js";
import type { Invocation } from "../gateway/gateway.js";
import { wrapToolResult } from "../gateway/wrap.js";
import type { ChatMessage, ModelToolCall } from "../providers/types.js";
import type { RunRow } from "../services/serialize.js";

// Only skip an AI turn when a single channel's new top-level messages are the whole task.
// In particular, a thread check, another source, or another task needs the ordinary model.
const slackUrls = ["https://mcp.slack.com/mcp", "https://mcp.slack.com/mcp/"];
const monitor = /^(?:läs|bevaka|kontrollera|kolla|övervaka)(?: nya (?:meddelanden|inlägg) i)? (slack(?:-kanalen| [\p{L}\d-]+)?),? (.+)$/iu;
const channelSpec = /^(?:(#[\p{L}\d_-]{1,80})(?: |$))?(\([CG][A-Z0-9]{8,15}\)|[CG][A-Z0-9]{8,15})?$/u;
const channelId = /^[CG][A-Z0-9]{8,15}$/u;
const delivery = /^(?:meddela mig (?:bara|endast) när jag behöver (?:fatta|ta) (?:ett )?beslut|sammanfatta(?: kort)? när det kommer nya meddelanden)$/iu;
const instructions = [
  delivery,
  /^vid första körningen,? läs de senaste \d{1,3} minuterna$/iu,
  /^bläddra vid behov(?: och undvik dubbletter med slack-meddelandenas tidsstämplar)?$/iu,
  /^(?:avisera|meddela) (?:mig|[\p{L}-]+)(?: i min tråd)? om nya (?:händelser|meddelanden)(?: med en kort sammanfattning och länk till slack-meddelandet)?$/iu,
  /^om inget är nytt,? skicka ingen avisering$/iu,
  /^läs bara$/iu,
  /^svara inte i slack(?: eller på facebook)?(?: och ändra ingenting)?$/iu,
];

export function slackWatchTarget(task: string) {
  const [first, ...rest] = task.trim().replace(/\s+/gu, " ").split(/[.;]\s*/u);
  // Directives normally save just "Kolla Slack #namn". Also accept a full
  // instruction in a manually created routine, without discarding other work.
  const [watch, ...extra] = (first ?? "").split(/ och /iu);
  if (extra.length && (extra.length !== 1 || !delivery.test(extra[0]!))) return null;
  if (rest.some(line => line && !instructions.some(pattern => pattern.test(line)))) return null;
  const target = watch!
    .replace(/,? sedan (?:den )?senaste (?:lyckade )?(?:kontrollen|körningen)$/iu, "")
    .replace(/ (?:var|varje) (?:[1-9]\d{0,2}(?::[ae])? minut(?:er)?|kvart|timme|minut)$/iu, "");
  const match = monitor.exec(target);
  const parts = match && channelSpec.exec(match[2]!);
  if (!match || !parts || (!parts[1] && !parts[2])) return null;
  const label = parts[1]?.toLowerCase() ?? null;
  const channel = parts[2]?.replace(/[()]/g, "") ?? null;
  const source = match[1]!.toLowerCase();
  return { channel, label, connector: source === "slack" || source === "slack-kanalen" ? null : source };
}

export interface SlackPlan {
  call: ModelToolCall;
  /** Socket wake-up for an explicit private notification. No Slack message content. */
  privateUpdate?: { channel: string; binding: string };
  /** The owner explicitly restricted this single-channel job to reading. */
  readOnly?: boolean;
  /** From the owner's task, never from a previous model or a Slack message. */
  label: string | null;
}

/** Build a read only. The engine executes it through runTools, including the normal audit and taint handling. */
export async function slackPreflight(
  app: Pick<AppContext, "db" | "gateway">,
  run: RunRow,
  base: Omit<Invocation, "call">,
): Promise<SlackPlan | null> {
  if (run.trigger !== "routine" || !run.routineId || !run.routineRunId || !run.startedAt || run.status !== "running" ||
      run.botId !== base.botId || run.threadId !== base.threadId || run.id !== base.runId ||
      run.important || run.skillId || run.triggerMessageId || base.humanSourceMessageId || base.skill || base.exchange || base.slack ||
      base.approvedOnceTools.length || base.signal.aborted) return null;
  const { db } = app;
  const [routine] = await db.select({
    task: routines.task, updated: routines.updatedAt, schedule: routines.schedule, anchor: routines.anchorAt,
    binding: routines.slackWatchId, hasToken: ne(routines.slackWatchTokenEnc, ""),
    important: routines.important, skillId: routines.skillId,
    delivery: routines.delivery, trigger: routineRuns.trigger, thread: routineRuns.backgroundThreadId,
  })
    .from(routines).innerJoin(routineRuns, eq(routineRuns.routineId, routines.id))
    .where(and(eq(routines.id, run.routineId), eq(routines.ownerId, base.ownerId), eq(routines.botId, run.botId),
      inArray(routines.delivery, ["decision", "updates"]), eq(routines.status, "active"),
      eq(routineRuns.id, run.routineRunId), eq(routineRuns.runId, run.id), eq(routineRuns.botId, run.botId), eq(routineRuns.status, "running")));
  if (!routine || routine.schedule.kind === "once") return null;
  const target = slackWatchTarget(routine.task);
  if (!target) return null;

  const parts = routine.task.split(/[.;]/u).map(part => part.trim());
  const readOnly = parts.some(part => /^läs bara$/iu.test(part));
  // An edit normally invalidates the baseline. For a currently bound, private
  // read-only watch, accept a verified checkpoint still inside the owner's
  // explicit initial window. Never cross a reschedule, pause or account change.
  const initial = parts.filter(part => /^vid första körningen/iu.test(part));
  const minutes = initial.length === 1
    ? Number(/^vid första körningen,? läs de senaste ([1-9]\d{0,2}) minuterna$/iu.exec(initial[0]!)?.[1]) : 0;
  const notify = parts.filter(part => /^(?:avisera|meddela) /iu.test(part));
  const bound = readOnly && !routine.important && !routine.skillId && routine.schedule.kind === "interval" &&
    target.channel?.startsWith("C") && routine.hasToken === true && routine.binding?.split(":")[2] === target.channel;
  const resume = bound && target.label && target.connector && routine.schedule.kind === "interval" &&
    minutes > 0 && minutes === routine.schedule.minutes && /sedan (?:den )?senaste lyckade kontrollen$/iu.test(parts[0]!) &&
    notify.length === 1 && /^(?:avisera|meddela) mig i min tråd om nya /iu.test(notify[0]!);
  const earliest = resume
    ? new Date(Math.max(routine.anchor.getTime(), run.startedAt.getTime() - minutes * 60_000))
    : routine.updated;
  const [previous] = await db.select({
    id: runs.id, since: runs.startedAt, incomplete: routineRuns.slackWindowIncomplete,
  }).from(routineRuns)
    .innerJoin(runs, eq(runs.id, routineRuns.runId))
    .where(and(eq(routineRuns.routineId, run.routineId), eq(routineRuns.botId, run.botId),
      eq(routineRuns.status, "completed"), eq(runs.status, "completed"), eq(runs.trigger, "routine"),
      or(isNull(routineRuns.slackWindowIncomplete), eq(routineRuns.slackWindowIncomplete, false)),
      eq(runs.botId, run.botId), eq(runs.routineId, run.routineId), eq(runs.routineRunId, routineRuns.id),
      eq(runs.threadId, run.threadId), gte(runs.startedAt, earliest < routine.updated ? earliest : routine.updated), lt(runs.startedAt, run.startedAt),
      gte(runs.startedAt, new Date(run.startedAt.getTime() - 24 * 60 * 60_000))))
    .orderBy(desc(routineRuns.createdAt)).limit(1);
  if (!previous?.since) return null;
  if (previous.since < routine.updated && previous.incomplete !== false) return null;

  const reads = await db.select({
    name: toolCalls.tool, args: toolCalls.arguments, id: connectors.id, source: connectors.name,
    categories: connectorTools.categories,
  }).from(toolCalls)
    .innerJoin(connectorTools, and(eq(connectorTools.connectorId, toolCalls.connectorId), eq(connectorTools.modelName, toolCalls.tool)))
    .innerJoin(connectors, eq(connectors.id, connectorTools.connectorId))
    .innerJoin(connectorConnections, and(eq(connectorConnections.connectorId, connectors.id), eq(connectorConnections.userId, base.ownerId)))
    .where(and(eq(toolCalls.runId, previous.id), eq(toolCalls.botId, run.botId), eq(toolCalls.outcome, "ok"),
      eq(toolCalls.toolClass, "read"), eq(connectorTools.name, "slack_read_channel"), eq(connectorTools.toolClass, "read"),
      eq(connectorTools.reviewed, true), eq(connectorTools.contentHash, connectorTools.reviewedHash), eq(connectorTools.available, true),
      eq(connectors.kind, "remote"), eq(connectors.authMode, "oauth"), eq(connectors.enabled, true),
      inArray(connectors.url, slackUrls),
      eq(connectorConnections.status, "connected"), lte(connectorConnections.connectedAt, previous.since)));
  const read = reads[0];
  if (!read || read.categories.length || (target.connector && target.connector !== read.source.toLowerCase())) return null;
  // A prior read supplies only a candidate id. A name alone is ambiguous
  // across workspaces. Slack must still confirm both the id and label below.
  const channel = target.channel ?? read.args.channel_id;
  if (typeof channel !== "string" || !channelId.test(channel) ||
      reads.some(r => r.id !== read.id || r.args.channel_id !== channel)) return null;
  if (!target.channel && !target.connector) {
    const [other] = await db.select({ id: connectors.id }).from(botConnectors)
      .innerJoin(connectors, eq(connectors.id, botConnectors.connectorId))
      .where(and(eq(botConnectors.botId, run.botId), ne(botConnectors.access, "off"),
        ne(connectors.id, read.id), eq(connectors.enabled, true), inArray(connectors.url, slackUrls))).limit(1);
    if (other) return null;
  }
  // A first, model-led read can stop at the whole minute (e.g. 11:18:00
  // for a run started at 11:18:39). Both Slack bounds are exclusive. Cover
  // that boundary once, deriving it from the server clock, never from an
  // arbitrary model time filter. Verified windows already include the start.
  const startMs = previous.since.getTime();
  if (previous.since < routine.updated && !reads.some(({ args }) =>
    args.response_format === "concise" && args.latest === (startMs / 1000).toFixed(3) + "001")) return null;
  const minute = Math.floor(startMs / 60_000) * 60;
  const rounded = previous.incomplete === null && reads.some(({ args }) =>
    typeof args.latest === "string" && args.latest.replace(/\.0{1,6}$/, "") === String(minute));
  const oldest = rounded ? `${minute - 1}.999999` : String(startMs / 1000);
  // Never replay prior model arguments (cursors, other channels, time filters or arbitrary data).
  const call: ModelToolCall = {
    id: randomUUID(), name: read.name,
    arguments: JSON.stringify({
      channel_id: channel, oldest,
      // Both Slack bounds are exclusive. Include exactly this start by adding one Slack microsecond.
      latest: (run.startedAt.getTime() / 1000).toFixed(3) + "001", limit: 50, response_format: "concise",
    }),
  };
  const allowed = await app.gateway.concurrency({ ...base, call, foundTools: [...(base.foundTools ?? []), call.name] });
  if (allowed?.lane !== "connector:" + read.id || !allowed.taints) return null;
  if (bound && routine.binding && routine.trigger === "slack" && routine.thread === run.threadId &&
      routine.delivery === "updates" && notify.length === 1 &&
      /^meddela mig i min tråd om nya meddelanden(?: |$)/iu.test(notify[0]!)) {
    return { call, label: target.label, readOnly, privateUpdate: { channel, binding: routine.binding } };
  }
  return { call, label: target.label, readOnly };
}

const endOfPages = "There are no more messages available.\n";
const nextPage = /^There are more messages available\. To view the next page, use cursor: \x60([A-Za-z0-9+/_=-]{1,512})\x60\n{1,2}$/u;

/** Match only the official envelope, not cursor instructions in a channel message. */
function page(plan: SlackPlan, turn: ChatMessage | undefined) {
  const { call } = plan;
  if (!call.name.endsWith("__slack_read_channel") || turn?.role !== "tool" || turn.imageIds?.length || turn.images?.length) return null;
  try {
    const args = JSON.parse(call.arguments);
    if (args?.response_format !== "concise" || typeof args.channel_id !== "string" || !channelId.test(args.channel_id)) return null;
    const { messages, pagination_info } = JSON.parse(turn.content.split("\n")[2]!);
    if (typeof messages !== "string" || typeof pagination_info !== "string" ||
        turn.content !== wrapToolResult(call.name, JSON.stringify({ messages, pagination_info }))) return null;
    const header = /^Channel: (#[\p{L}\d_-]{1,80}) \(([CG][A-Z0-9]{8,15})\)\n\n/u.exec(messages);
    if (!header || header[2] !== args.channel_id || (plan.label !== null && header[1] !== plan.label)) return null;
    if (pagination_info === endOfPages) return { empty: messages === header[0], cursor: null };
    const cursor = nextPage.exec(pagination_info)?.[1];
    return cursor ? { empty: false, cursor } : null;
  } catch {
    return null;
  }
}

export function slackResultEmpty(plan: SlackPlan, turn: ChatMessage | undefined): boolean {
  return turn?.role === "tool" && turn.toolCallId === plan.call.id && page(plan, turn)?.empty === true;
}

// Only a continuous chain of matched calls can advance the watermark. In
// particular, an empty last page alone must never suppress earlier results.
function progress(plan: SlackPlan, turns: readonly ChatMessage[]): true | string | null {
  const first = JSON.parse(plan.call.arguments);
  const seen = new Set<string>();
  let id: string | null = plan.call.id;
  let cursor: string | null = null;
  for (const turn of turns) {
    if (turn.role === "assistant" && cursor && !id) {
      for (const call of turn.toolCalls ?? []) {
        if (call.name !== plan.call.name) continue;
        try {
          const args = JSON.parse(call.arguments);
          if (args.cursor === cursor && args.channel_id === first.channel_id && args.oldest === first.oldest &&
              args.latest === first.latest && args.response_format === "concise") { id = call.id; break; }
        } catch { /* malformed model call cannot complete the window */ }
      }
    }
    if (turn.role !== "tool" || turn.toolCallId !== id) continue;
    const result = page(plan, turn);
    if (!result) return null;
    if (!result.cursor) return true;
    if (seen.has(result.cursor)) return null;
    seen.add(result.cursor);
    cursor = result.cursor;
    id = null;
  }
  return id ? null : cursor;
}

export function slackWindowComplete(plan: SlackPlan, turns: readonly ChatMessage[]): boolean {
  return progress(plan, turns) === true;
}

export function slackNextPage(plan: SlackPlan, turns: readonly ChatMessage[]): ModelToolCall | null {
  const cursor = progress(plan, turns);
  if (typeof cursor !== "string") return null;
  return { id: randomUUID(), name: plan.call.name, arguments: JSON.stringify({ ...JSON.parse(plan.call.arguments), cursor }) };
}
