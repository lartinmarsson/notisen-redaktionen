import { and, desc, eq, gt, isNull, or } from "drizzle-orm";
import type { AppContext } from "../context.js";
import { bots, events, messages, routines, runs, toolCalls, toolRules } from "../db/schema.js";
import { editorialOrigin } from "../gateway/editorial-origin.js";
import type { Invocation } from "../gateway/gateway.js";
import { STOCKHOLM } from "../lib/time.js";
import { MAX_CONSECUTIVE_FAILURES, NOT_FOLLOWUP } from "./routines.js";
import { slackWatchTarget } from "./slack-preflight.js";
import { routineSteps } from "./routine-steps.js";

const recentMs = 15 * 60_000;
const clarify = "Jag har inte ändrat något. Vilken pausad rutin vill du återuppta?";

/** Match the entire request, never a quote, a question or a change to the task. */
export function isRoutineResume(text: string): boolean {
  if (text.length > 100 || /[\p{C}\p{Zl}\p{Zp}]/u.test(text)) return false;
  const command = text.normalize("NFC").trim().replace(/ +/g, " ");
  return /^(?:(?:testa|försök) (?:igen )?att )?(?:återuppta|ta upp|starta om|sätt igång|aktivera) (?:den pausade )?(?:rutinen|bevakningen)(?: igen| nu)?[.!]?$/iu.test(command);
}

/** An owner can resume one existing read-only watch in direct reply to its
 * system pause notice. No model or previous chat text supplies a routine id. */
export async function resumeFailedWatch(app: AppContext, base: Omit<Invocation, "call">): Promise<string> {
  const { ownerId, botId, runId, humanSourceMessageId, threadId, signal } = base;
  if (!humanSourceMessageId || base.slack || base.exchange || base.memoryBlocked || base.untrustedMail ||
      base.skill || base.preApproved || base.newsScoped || base.approvedOnceTools.length) return clarify;
  signal.throwIfAborted();
  const recent = new Date(Date.now() - recentMs);
  const paused = and(eq(routines.botId, botId), eq(routines.ownerId, ownerId), NOT_FOLLOWUP,
    eq(routines.status, "paused"), eq(routines.pausedReason, "failures"), gt(routines.updatedAt, recent));
  const [watch, another] = await app.db.select().from(routines).where(paused).limit(2);
  if (!watch || another || watch.schedule.kind !== "interval" || watch.schedule.minutes !== 5 ||
      watch.delivery !== "decision" || watch.important || watch.skillId || watch.slackWatchId || watch.slackWatchTokenEnc ||
      watch.reportMandate || watch.newsMandate || watch.consecutiveFailures !== MAX_CONSECUTIVE_FAILURES) return clarify;
  const target = slackWatchTarget(watch.task);
  const parts = routineSteps(watch.task).base.split(/[.;]/u).map(part => part.trim());
  const notify = parts.filter(part => /^(?:avisera|meddela) /iu.test(part));
  if (!target?.channel?.startsWith("C") || !target.label || !target.connector || !parts.some(part => /^läs bara$/iu.test(part)) ||
      notify.length !== 1 || !/^meddela mig (?:bara|endast) när jag behöver (?:fatta|ta) (?:ett )?beslut$/iu.test(notify[0]!)) return clarify;

  const result = await app.routines.setPaused(watch, false, async tx => {
    // Lock the same rows as owner steering and routine edits before committing.
    const [run] = await tx.select({ id: runs.id }).from(runs).where(and(eq(runs.id, runId),
      eq(runs.triggerMessageId, humanSourceMessageId), eq(runs.trigger, "message"), isNull(runs.slackThreadId),
      isNull(runs.skillId), or(isNull(runs.untrustedMail), eq(runs.untrustedMail, false)))).for("update");
    const [bot] = await tx.select({ id: bots.id }).from(bots).where(and(eq(bots.id, botId), eq(bots.ownerId, ownerId),
      eq(bots.autonomy, "free"), eq(bots.paused, false), eq(bots.archived, false))).for("update");
    if (!bot || !run || await editorialOrigin(tx, { ...base, call: { id: runId, name: "propose_routine", arguments: "{}" } }) !== "owner") return false;
    const [rule] = await tx.select().from(toolRules).where(and(eq(toolRules.botId, botId), eq(toolRules.tool, "propose_routine"))).for("update");
    if (rule && (!rule.enabled || rule.rule)) return false;
    const [current, extra] = await tx.select().from(routines).where(paused).limit(2).for("update");
    if (!current || extra || JSON.stringify(current) !== JSON.stringify(watch)) return false;
    const [called] = await tx.select({ id: toolCalls.id }).from(toolCalls).where(eq(toolCalls.runId, runId)).limit(1);
    if (called) return false;
    const direct = await tx.select({ id: messages.id }).from(messages)
      .where(and(eq(messages.runId, runId), eq(messages.senderType, "user"))).limit(2);
    if (direct.length !== 1 || direct[0]?.id !== humanSourceMessageId) return false;
    const [order, notice] = await tx.select().from(messages)
      .where(and(eq(messages.threadId, threadId), gt(messages.createdAt, recent)))
      .orderBy(desc(messages.createdAt), desc(messages.id)).limit(2);
    if (!order || order.id !== humanSourceMessageId || order.files.length || order.replyToId ||
        !isRoutineResume(order.text) || !notice || notice.senderType !== "system" || notice.runId || notice.slack ||
        notice.kind !== "chat" || notice.status !== "complete" || notice.superseded ||
        !notice.text.startsWith('Rutinen "' + current.name + '" har misslyckats ' + MAX_CONSECUTIVE_FAILURES + " gånger i rad och är pausad.")) return false;
    const [event] = await tx.select().from(events).where(and(eq(events.botId, botId), eq(events.ownerId, ownerId),
      eq(events.objectType, "routine"), eq(events.objectId, current.id), gt(events.createdAt, recent)))
      .orderBy(desc(events.createdAt), desc(events.id)).limit(1);
    signal.throwIfAborted();
    return !!event && event.type === "routine.paused" && event.actorType === "system" && !event.actorId &&
      event.payload.reason === "failures" && event.payload.failures === MAX_CONSECUTIVE_FAILURES &&
      event.createdAt >= current.updatedAt && event.createdAt >= notice.createdAt && event.createdAt <= order.createdAt;
  });
  if (!result?.nextRunAt) return clarify;
  const time = new Intl.DateTimeFormat("sv-SE", { timeZone: STOCKHOLM, hour: "2-digit", minute: "2-digit" });
  return "Jag har återupptagit " + target.label + " var femte minut. Nästa kontroll är kl. " + time.format(new Date(result.nextRunAt)) + ".";
}
