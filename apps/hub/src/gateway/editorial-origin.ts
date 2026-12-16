import { RoutineScheduleSchema } from "@redaktionen/shared";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { DbOrTx } from "../db/client.js";
import { bots, exchanges, messages, routineRuns, routines, runs, threadParticipants, threads } from "../db/schema.js";
import type { Invocation } from "./gateway.js";

export { ownerDelegation } from "./owner-delegation.js";

const member = alias(threadParticipants, "editorial_owner");

// Use the original trigger, never a later steering message. No conversation,
// routine task, model output or handoff summary is needed to establish origin.
async function privateRun(db: DbOrTx, ownerId: string, botId: string, runId: string) {
  const [row] = await db
    .select({
      trigger: runs.trigger, threadId: runs.threadId, status: runs.status,
      exchangeId: runs.exchangeId, routineId: runs.routineId, routineRunId: runs.routineRunId,
      sender: messages.senderType, user: messages.senderUserId, bot: messages.senderBotId,
      kind: messages.kind, messageExchange: messages.exchangeId, messageRoutine: messages.routineId,
    })
    .from(runs)
    .innerJoin(bots, and(eq(bots.id, runs.botId), eq(bots.ownerId, ownerId), eq(bots.archived, false)))
    .innerJoin(threads, and(eq(threads.id, runs.threadId), eq(threads.type, "private")))
    .innerJoin(threadParticipants, and(eq(threadParticipants.threadId, threads.id), eq(threadParticipants.botId, bots.id)))
    .innerJoin(member, and(eq(member.threadId, threads.id), eq(member.userId, ownerId)))
    .innerJoin(messages, and(
      eq(messages.id, runs.triggerMessageId), eq(messages.runId, runs.id), eq(messages.threadId, threads.id),
      eq(messages.steered, false), eq(messages.superseded, false), eq(messages.status, "complete"), isNull(messages.slack),
    ))
    .where(and(
      eq(runs.id, runId), eq(runs.botId, botId), isNull(runs.groupId),
      inArray(runs.trigger, ["message", "routine", "handoff"]),
      inArray(runs.status, ["running", "waiting_approval", "completed"]),
    ));
  return row;
}

// No recursion: a handoff's parent must itself be an owner message or a
// regular routine, not another exchange, external event or bot follow-up.
async function rootOrigin(
  db: DbOrTx, ownerId: string, botId: string, runId: string,
  row: NonNullable<Awaited<ReturnType<typeof privateRun>>>,
): Promise<"owner" | "routine" | null> {
  if (row.exchangeId || row.messageExchange || row.bot) return null;
  if (row.trigger === "message") {
    return row.kind === "chat" && row.sender === "user" && row.user === ownerId &&
      !row.routineId && !row.routineRunId && !row.messageRoutine ? "owner" : null;
  }
  if (row.trigger !== "routine" || row.kind !== "routine" || row.sender !== "system" || row.user ||
      !row.routineId || !row.routineRunId || row.messageRoutine !== row.routineId) return null;

  // Recurring routines are saved by the owner or after owner approval.
  // schedule_followup also sets proposedByBot, but stores schedule.kind=once.
  const [routine] = await db.select({ schedule: routines.schedule })
    .from(routineRuns)
    .innerJoin(routines, eq(routines.id, routineRuns.routineId))
    .where(and(
      eq(routineRuns.id, row.routineRunId), eq(routineRuns.runId, runId), eq(routineRuns.botId, botId),
      inArray(routineRuns.trigger, ["schedule", "catch_up", "manual"]),
      inArray(routineRuns.status, ["running", "completed"]),
      eq(routines.id, row.routineId), eq(routines.ownerId, ownerId), eq(routines.botId, botId),
    ));
  return routine && RoutineScheduleSchema.safeParse(routine.schedule).success ? "routine" : null;
}

/** Provenance only; the gateway still enforces the tool, target and owner's permissions. */
export async function editorialOrigin(db: DbOrTx, inv: Invocation): Promise<"owner" | "routine" | "handoff" | null> {
  if (inv.scan || inv.reflection || inv.researchPart || inv.slack || inv.exchange?.crossOwner) return null;
  const { ownerId, botId, runId, threadId, exchange } = inv;
  const row = await privateRun(db, ownerId, botId, runId);
  if (!row || row.status !== "running" || row.threadId !== threadId) return null;
  if (!exchange) return rootOrigin(db, ownerId, botId, runId, row);
  const link = await handoffParent(db, inv, row);
  if (!link) return null;
  const parent = await privateRun(db, ownerId, exchange.askerBotId, link.parent);
  return parent && await rootOrigin(db, ownerId, exchange.askerBotId, link.parent, parent) ? "handoff" : null;
}

/** Reuse the same authenticated one-hop edge without treating a silent check
 * as a general owner order. No task text or inherited history is authority. */
export async function handoffParent(db: DbOrTx, inv: Invocation, current?: Awaited<ReturnType<typeof privateRun>>) {
  const { ownerId, botId, runId, threadId, exchange } = inv;
  if (!exchange || inv.scan || inv.reflection || inv.researchPart || inv.slack || exchange.crossOwner) return null;
  const row = current ?? await privateRun(db, ownerId, botId, runId);
  if (!row || row.status !== "running" || row.threadId !== threadId) return null;
  if (exchange.kind !== "handoff" || exchange.askerOwnerId !== ownerId || exchange.askerBotId === botId ||
      row.trigger !== "handoff" || !row.exchangeId || row.exchangeId !== exchange.exchangeId || row.messageExchange !== row.exchangeId ||
      row.sender !== "bot" || row.bot !== exchange.askerBotId || row.kind !== "handoff" || row.user ||
      row.routineId || row.routineRunId || row.messageRoutine) return null;

  const [link] = await db.select({ parent: exchanges.askerRunId, chain: exchanges.chain,
    status: exchanges.status, question: exchanges.question, remaining: exchanges.remaining, files: exchanges.files,
    created: exchanges.createdAt })
    .from(exchanges)
    .where(and(
      eq(exchanges.id, row.exchangeId), eq(exchanges.kind, "handoff"), eq(exchanges.threadId, threadId),
      eq(exchanges.targetRunId, runId), eq(exchanges.targetBotId, botId), eq(exchanges.targetOwnerId, ownerId),
      eq(exchanges.askerBotId, exchange.askerBotId), eq(exchanges.askerOwnerId, ownerId),
      eq(exchanges.crossOwner, false), eq(exchanges.depth, 1), inArray(exchanges.status, ["running", "accepted"]),
    ));
  if (!link?.parent || link.chain.length !== 1 || link.chain[0] !== exchange.askerBotId) return null;
  return { ...link, parent: link.parent };
}
