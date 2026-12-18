import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, exists, gte, inArray, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import type { AppContext } from "../context.js";
import { botConnectors, connectorConnections, connectors, connectorTools, events, routineRuns, routines, runs, toolCalls } from "../db/schema.js";
import type { Invocation } from "../gateway/gateway.js";
import { wrapToolResult } from "../gateway/wrap.js";
import type { ChatMessage, ModelToolCall } from "../providers/types.js";
import type { RunRow } from "../services/serialize.js";
import { reportPage, type ReportInput } from "./report-input.js";
import { routineSteps, socialCheck } from "./routine-steps.js";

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
  /^dölj verifierade kommentarer i relay när lalle beslutat att dölja$/iu,
  /^svara inte i slack(?: eller på facebook)?(?: och ändra ingenting)?$/iu,
];

export function slackWatchTarget(task: string) {
  const { base, extra: steps } = routineSteps(task);
  const [first, ...rest] = base.trim().replace(/\s+/gu, " ").split(/[.;]\s*/u);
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
  if (steps.length && (label !== "#facebook-comments" || !steps.every(socialCheck) ||
      !rest.some(line => /^läs bara$/iu.test(line)))) return null;
  const channel = parts[2]?.replace(/[()]/g, "") ?? null;
  const source = match[1]!.toLowerCase();
  return { channel, label, connector: source === "slack" || source === "slack-kanalen" ? null : source };
}

export interface SlackPlan {
  call: ModelToolCall;
  /** Socket wake-up or its report reconciliation. No Slack message content. */
  privateUpdate?: { channel: string; binding: string };
  /** Only the separately enabled, bound error channel includes Slack timestamps. */
  reports?: boolean;
  /** The owner explicitly restricted this single-channel job to reading. */
  readOnly?: boolean;
  /** From the owner's task, never from a previous model or a Slack message. */
  label: string | null;
}

// setPaused(false) resets the interval anchor and updatedAt. Only a logged
// automatic failure pause followed by this owner's resume may bridge them.
// A manual pause, unrelated edit, repeated resume or missing audit breaks proof.
async function failureResume(db: AppContext["db"], run: RunRow, ownerId: string, since: Date, anchor: Date, updated: Date) {
  const [pause, resume, extra] = await db.select({
    at: events.createdAt, actor: events.actorType, id: events.actorId, type: events.type,
    bot: events.botId, owner: events.ownerId, data: events.payload,
  }).from(events).where(and(eq(events.objectType, "routine"), eq(events.objectId, run.routineId!),
    gte(events.createdAt, since), ne(events.type, "routine.run_skipped")))
    .orderBy(asc(events.createdAt)).limit(3);
  return !!pause && !!resume && !extra && pause.at > since && pause.at < anchor &&
    pause.type === "routine.paused" && pause.actor === "system" && !pause.id &&
    pause.bot === run.botId && pause.owner === ownerId && pause.data.reason === "failures" && pause.data.failures === 3 &&
    resume.type === "routine.resumed" && resume.actor === "user" && resume.id === ownerId &&
    resume.bot === run.botId && resume.owner === ownerId && resume.at <= run.startedAt! &&
    anchor <= updated && updated <= resume.at && resume.at.getTime() - anchor.getTime() <= 5_000;
}

/** Build a read only. The engine executes it through runTools, including the normal audit and taint handling. */
export async function slackPreflight(
  app: Pick<AppContext, "db" | "gateway">,
  run: RunRow,
  base: Omit<Invocation, "call">,
  incident = false,
  /** Server-verified activation time for a read-only review, never Slack or model input. */
  reviewFrom?: number,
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

  const { base: original, extra } = routineSteps(routine.task);
  const parts = original.split(/[.;]/u).map(part => part.trim());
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
  if (incident && (!bound || target.label !== "#error-reports" || routine.thread !== run.threadId ||
      routine.delivery !== "updates" || routine.trigger === "manual" || run.manual)) return null;
  const resume = bound && target.label && target.connector && routine.schedule.kind === "interval" &&
    minutes > 0 && minutes === routine.schedule.minutes && /sedan (?:den )?senaste lyckade kontrollen$/iu.test(parts[0]!) &&
    notify.length === 1 && /^(?:avisera|meddela) mig i min tråd om nya /iu.test(notify[0]!);
  const earliest = resume
    ? new Date(Math.max(routine.anchor.getTime(), run.startedAt.getTime() - minutes * 60_000))
    : routine.updated;
  const routineId = run.routineId, startedAt = run.startedAt;
  const dayAgo = new Date(startedAt.getTime() - 24 * 60 * 60_000);
  if (reviewFrom !== undefined && (!incident || !Number.isSafeInteger(reviewFrom) ||
      reviewFrom < 0 || reviewFrom >= startedAt.getTime())) return null;
  const checkpoint = (recover: boolean, review?: { from: Date; id: string; name: string; channel: string }) => db.select({
    id: runs.id, since: runs.startedAt, incomplete: routineRuns.slackWindowIncomplete,
  }).from(routineRuns)
    .innerJoin(runs, eq(runs.id, routineRuns.runId))
    .where(and(eq(routineRuns.routineId, routineId), eq(routineRuns.botId, run.botId),
      eq(routineRuns.status, "completed"), eq(runs.status, "completed"), eq(runs.trigger, "routine"),
      incident || recover ? eq(routineRuns.slackWindowIncomplete, false) :
        or(isNull(routineRuns.slackWindowIncomplete), eq(routineRuns.slackWindowIncomplete, false)),
      eq(runs.botId, run.botId), eq(runs.routineId, routineId), eq(runs.routineRunId, routineRuns.id),
      eq(runs.threadId, run.threadId), lt(runs.startedAt, startedAt), gte(runs.startedAt, dayAgo),
      // A concise notification never inspected the report. Only a completed
      // detailed window on this binding can advance the review checkpoint.
      review && and(gte(runs.startedAt, review.from), eq(routineRuns.backgroundThreadId, run.threadId),
        ne(routineRuns.trigger, "manual"), eq(runs.manual, false), isNull(runs.triggerMessageId),
        exists(db.select({ id: toolCalls.id }).from(toolCalls).where(and(
          eq(toolCalls.runId, runs.id), eq(toolCalls.botId, run.botId), eq(toolCalls.connectorId, review.id),
          eq(toolCalls.tool, review.name), eq(toolCalls.toolClass, "read"), eq(toolCalls.outcome, "ok"),
          sql`${toolCalls.arguments} ->> 'response_format' = 'detailed'`,
          sql`${toolCalls.arguments} ->> 'limit' = '8'`,
          sql`${toolCalls.arguments} ->> 'latest' = (trunc(extract(epoch from ${runs.startedAt}), 3)::text || '001')`,
          sql`${toolCalls.arguments} ->> 'channel_id' = ${review.channel}`)))),
      recover ? and(eq(routineRuns.backgroundThreadId, run.threadId), inArray(routineRuns.trigger, ["schedule", "catch_up"]),
        isNull(runs.triggerMessageId), isNull(runs.skillId), eq(runs.important, false), eq(runs.manual, false)) :
        gte(runs.startedAt, earliest < routine.updated ? earliest : routine.updated)))
    .orderBy(desc(routineRuns.createdAt)).limit(1);
  let [previous] = reviewFrom === undefined ? await checkpoint(false) : [];
  // A model-led first check after resume (NULL) is not evidence that the gap
  // was covered. A subsequent verified window (false) closes recovery.
  if (!incident && previous?.incomplete !== false && readOnly && target.label === "#facebook-comments" &&
      target.channel?.startsWith("C") && target.connector === "slack redaktionen" && !routine.binding && !routine.hasToken &&
      routine.thread === run.threadId && !run.manual && ["schedule", "catch_up"].includes(routine.trigger) &&
      !routine.skillId && !routine.important && routine.schedule.kind === "interval" && routine.schedule.minutes === 5 &&
      routine.delivery === "decision" && /sedan (?:den )?senaste lyckade kontrollen$/iu.test(parts[0]!) &&
      notify.length === 1 && /^meddela mig bara när jag behöver fatta beslut$/iu.test(notify[0]!)) {
    const [verified] = await checkpoint(true);
    if (verified?.since && verified.since < routine.updated) {
      // Only a task-only append performed by this owner on the original channel
      // can reuse a verified cursor. Any other edit still breaks continuity.
      const edits = extra.length ? await db.select({ type: events.type, data: events.payload, actor: events.actorId, kind: events.actorType })
        .from(events).where(and(eq(events.ownerId, base.ownerId), eq(events.botId, run.botId),
          eq(events.objectType, "routine"), eq(events.objectId, routineId), gte(events.createdAt, verified.since),
          ne(events.type, "routine.run_skipped"))).limit(extra.length + 1) : [];
      const appended = edits.length <= extra.length && edits.some(e => e.data.watchUpdated === routine.updated.getTime()) &&
        edits.every(e => e.type === "routine.updated" && e.data.operation === "append" &&
          ((e.kind === "bot" && e.actor === run.botId) || (e.kind === "user" && e.actor === base.ownerId)));
      if (appended || await failureResume(db, run, base.ownerId, verified.since, routine.anchor, routine.updated)) previous = verified;
    }
  }
  const latest = (run.startedAt.getTime() / 1000).toFixed(3) + "001";
  const issue = async (read: { id: string; name: string }, channel: string, oldest: string): Promise<SlackPlan | null> => {
    // Both Slack bounds are exclusive. Include exactly this start by adding one Slack microsecond.
    const call = {
      id: randomUUID(), name: read.name,
      arguments: JSON.stringify({ channel_id: channel, oldest, latest, limit: incident ? 8 : 50,
        response_format: incident ? "detailed" : "concise" }),
    };
    const allowed = await app.gateway.concurrency({ ...base, call, foundTools: [...(base.foundTools ?? []), call.name] });
    if (allowed?.lane !== "connector:" + read.id || !allowed.taints) return null;
    const plan: SlackPlan = { call, label: target.label, readOnly };
    if (incident) plan.reports = true;
    if (bound && routine.binding && (incident || (routine.trigger === "slack" && routine.thread === run.threadId &&
        routine.delivery === "updates" && notify.length === 1 &&
        /^meddela mig i min tråd om nya meddelanden(?: |$)/iu.test(notify[0]!)))) {
      plan.privateUpdate = { channel, binding: routine.binding };
    }
    return plan;
  };
  const reviewedSlack = and(eq(connectorTools.name, "slack_read_channel"), eq(connectorTools.toolClass, "read"),
    eq(connectorTools.reviewed, true), eq(connectorTools.contentHash, connectorTools.reviewedHash), eq(connectorTools.available, true),
    eq(connectors.kind, "remote"), eq(connectors.authMode, "oauth"), eq(connectors.enabled, true),
    inArray(connectors.url, slackUrls), eq(connectorConnections.status, "connected"));
  if (!previous?.since) {
    // A cold start needs an unambiguous owner grant. Never select a connection
    // or a time range from a prior model turn, a Slack post or a guessed name.
    if (!incident || !target.channel || routine.schedule.kind !== "interval") return null;
    const readers = await db.select({
      id: connectors.id, name: connectorTools.modelName, source: connectors.name,
      categories: connectorTools.categories, connected: connectorConnections.connectedAt,
    }).from(botConnectors)
      .innerJoin(connectors, eq(connectors.id, botConnectors.connectorId))
      .innerJoin(connectorTools, eq(connectorTools.connectorId, connectors.id))
      .innerJoin(connectorConnections, and(eq(connectorConnections.connectorId, connectors.id), eq(connectorConnections.userId, base.ownerId)))
      .where(and(eq(botConnectors.botId, run.botId), ne(botConnectors.access, "off"), reviewedSlack,
        lte(connectorConnections.connectedAt, run.startedAt)));
    const [reader, other] = readers.filter(r => !target.connector || r.source.toLowerCase() === target.connector);
    if (!reader?.connected || other || reader.categories.length) return null;
    const window = Math.min(15, minutes || routine.schedule.minutes) * 60_000;
    let start = Math.max(routine.updated.getTime(), routine.anchor.getTime(), reader.connected.getTime(),
      reviewFrom ?? run.startedAt.getTime() - window, dayAgo.getTime());
    if (reviewFrom !== undefined) {
      // SlackWatch.set records the binding change separately from updatedAt.
      const [binding] = await db.select({ at: events.createdAt }).from(events).where(and(
        eq(events.objectType, "routine"), eq(events.objectId, routineId), eq(events.type, "routine.updated"),
        eq(events.botId, run.botId), eq(events.ownerId, base.ownerId), gte(events.createdAt, new Date(start)),
        sql`${events.payload} ->> 'slackWatch' = 'true'`)).orderBy(desc(events.createdAt)).limit(1);
      if (binding) start = Math.max(start, binding.at.getTime());
      const [covered] = await checkpoint(false, { from: new Date(start), id: reader.id, name: reader.name, channel: target.channel });
      if (covered?.since) start = Math.max(start, covered.since.getTime());
    }
    if (start >= run.startedAt.getTime()) return null;
    return issue(reader, target.channel, String(start / 1000));
  }
  if (previous.since < routine.updated && previous.incomplete !== false) return null;

  const reads = await db.select({
    name: toolCalls.tool, args: toolCalls.arguments, id: connectors.id, source: connectors.name,
    categories: connectorTools.categories,
  }).from(toolCalls)
    .innerJoin(connectorTools, and(eq(connectorTools.connectorId, toolCalls.connectorId), eq(connectorTools.modelName, toolCalls.tool)))
    .innerJoin(connectors, eq(connectors.id, connectorTools.connectorId))
    .innerJoin(connectorConnections, and(eq(connectorConnections.connectorId, connectors.id), eq(connectorConnections.userId, base.ownerId)))
    .where(and(eq(toolCalls.runId, previous.id), eq(toolCalls.botId, run.botId), eq(toolCalls.outcome, "ok"),
      eq(toolCalls.toolClass, "read"), reviewedSlack, lte(connectorConnections.connectedAt, previous.since)));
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
  if ((incident || previous.since < routine.updated) && !reads.some(({ args }) =>
    (args.response_format === "concise" || (incident && args.response_format === "detailed")) &&
    args.latest === (startMs / 1000).toFixed(3) + "001")) return null;
  const minute = Math.floor(startMs / 60_000) * 60;
  const rounded = previous.incomplete === null && reads.some(({ args }) =>
    typeof args.latest === "string" && args.latest.replace(/\.0{1,6}$/, "") === String(minute));
  const oldest = rounded ? `${minute - 1}.999999` : String(startMs / 1000);
  return issue(read, channel, oldest);
}

const endOfPages = "There are no more messages available.\n";
const nextPage = /^There are more messages available\. To view the next page, use cursor: \x60([A-Za-z0-9+/_=-]{1,512})\x60\n{1,2}$/u;

/** Match only the official envelope, not cursor instructions in a channel message. */
function page(plan: SlackPlan, turn: ChatMessage | undefined) {
  const { call } = plan;
  if (!call.name.endsWith("__slack_read_channel") || turn?.role !== "tool" || turn.imageIds?.length || turn.images?.length) return null;
  try {
    const args = JSON.parse(call.arguments);
    if (args?.response_format !== (plan.reports ? "detailed" : "concise") ||
        typeof args.channel_id !== "string" || !channelId.test(args.channel_id)) return null;
    const data = JSON.parse(turn.content.split("\n")[2]!);
    const { messages, pagination_info } = data;
    if (typeof messages !== "string" || typeof pagination_info !== "string") return null;
    if (plan.reports && (plan.label !== "#error-reports" || !plan.readOnly || args.limit !== 8 ||
        plan.privateUpdate?.channel !== args.channel_id || plan.privateUpdate?.binding.split(":")[2] !== args.channel_id ||
        Object.keys(data).some(key => !["messages", "pagination_info", "owner_id", "owner_name"].includes(key)))) return null;
    if (turn.content !== wrapToolResult(call.name, JSON.stringify(plan.reports ? data : { messages, pagination_info }))) return null;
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
function progress(plan: SlackPlan, turns: readonly ChatMessage[], pages?: string[]): true | string | null {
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
              args.latest === first.latest && args.response_format === first.response_format &&
              (!plan.reports || (args.limit === first.limit && Object.keys(args).length === 6))) { id = call.id; break; }
        } catch { /* malformed model call cannot complete the window */ }
      }
    }
    if (turn.role !== "tool" || turn.toolCallId !== id) continue;
    const result = page(plan, turn);
    if (!result) return null;
    pages?.push(turn.content);
    if (!result.cursor) return true;
    if (seen.has(result.cursor)) return null;
    seen.add(result.cursor);
    cursor = result.cursor;
    id = null;
  }
  return id ? null : cursor;
}

export function slackWindowComplete(plan: SlackPlan, turns: readonly ChatMessage[]): boolean {
  return plan.reports ? readReports(plan, turns).valid : progress(plan, turns) === true;
}

/** Only the exact tool results in the verified, complete cursor chain. */
export function conciseSlackPages(plan: SlackPlan, turns: readonly ChatMessage[]): string[] {
  const pages: string[] = [];
  return !plan.reports && progress(plan, turns, pages) === true ? pages : [];
}

/** Match only the planned, wrapped tool results. A valid block on a partial
 * page can still open a case, but the next check must cover the gap again. */
export function readReports(plan: SlackPlan, turns: readonly ChatMessage[]): { valid: boolean; inputs: ReportInput[] } {
  const invalid = { valid: false, inputs: [] };
  if (!plan.reports || !plan.privateUpdate) return invalid;
  const pages: string[] = [];
  let valid: boolean;
  let oldest: number, latest: number;
  try {
    const args = JSON.parse(plan.call.arguments);
    if (!/^\d{10}(?:\.\d{1,6})?$/u.test(args.oldest) || !/^\d{10}\.\d{6}$/u.test(args.latest) ||
        Object.keys(args).length !== 5) return invalid;
    oldest = Number(args.oldest);
    latest = Number(args.latest);
    if (oldest >= latest) return invalid;
    valid = progress(plan, turns, pages) === true;
  } catch {
    return invalid;
  }
  const byTime = new Map<string, ReportInput | null>();
  for (const content of pages) {
    const parsed = reportPage(content, plan.privateUpdate.channel, plan.call.name);
    if (!parsed.valid || parsed.inputs.length > 8) valid = false;
    for (const input of parsed.inputs) {
      if (Number(input.ts) <= oldest || Number(input.ts) >= latest) {
        valid = false;
        continue;
      }
      if (byTime.has(input.ts)) {
        if (byTime.get(input.ts)?.text !== input.text) {
          valid = false;
          byTime.set(input.ts, null);
        }
      } else byTime.set(input.ts, input);
    }
  }
  return { valid, inputs: [...byTime.values()].filter(input => input !== null) };
}

export function slackNextPage(plan: SlackPlan, turns: readonly ChatMessage[]): ModelToolCall | null {
  const cursor = progress(plan, turns);
  if (typeof cursor !== "string") return null;
  return { id: randomUUID(), name: plan.call.name, arguments: JSON.stringify({ ...JSON.parse(plan.call.arguments), cursor }) };
}
