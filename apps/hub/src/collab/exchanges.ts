import type {
  DecideExchangePermissionRequest,
  Exchange,
  ExchangeStatus,
  InboxItem,
  ToolCallErrorCode,
  ToolCallOutcome,
} from "@redaktionen/shared";
import { and, asc, desc, eq, inArray, isNotNull, lt, ne, or, type SQL, sql } from "drizzle-orm";
import type { AppContext } from "../context.js";
import type { DbOrTx } from "../db/client.js";
import {
  approvals,
  botAskEntries,
  botConnectors,
  bots,
  connectorConnections,
  connectors,
  exchanges,
  messages,
  models,
  runs,
  threadParticipants,
  threads,
  toolCalls,
  users,
} from "../db/schema.js";
import type { ExchangeRunContext } from "../engine/state.js";
import { conflict, notFound } from "../lib/errors.js";
import { logActivity } from "../services/activity.js";
import { spentTodayUsd } from "../services/bots.js";
import { insertMessageRow } from "../services/messages.js";
import {
  type BotRow,
  type ExchangeRow,
  type RunRow,
  toApproval,
  toMessage,
  toRun,
  toToolCall,
  type UserRow,
} from "../services/serialize.js";
import { getSettings } from "../services/settings.js";
import { iso, isoOrNull } from "../lib/time.js";
import { askEntryFor } from "./access.js";
import { safeName } from "../engine/prompt.js";

/** S-09: at most this many questions in one chain (A asks B asks C … ). */
export const MAX_ASK_DEPTH = 6;

export const OPEN_EXCHANGE_STATUSES: ExchangeStatus[] = ["awaiting_permission", "running"];

/** The asking side of a call to ask_bot (from the gateway). */
export interface AskInput {
  askerRunId: string;
  askerBotId: string;
  askerToolCallId: string;
  /** Set when the asking run itself answers another bot's question. */
  askerExchange: ExchangeRunContext | null;
  recipient: string;
  question: string;
  context: string | null;
}

export type AskStart =
  | { kind: "refused"; code: ToolCallErrorCode; message: string; exchangeId: string | null }
  | { kind: "pending"; exchangeId: string; statusLine: string };

/** What the asker's ask_bot call returns once the exchange has ended. */
export interface AskResult {
  outcome: ToolCallOutcome;
  errorCode: ToolCallErrorCode | null;
  /** Text for the model (wrapped as tool data by the gateway). */
  text: string;
  /** The text carries words from the other side (an answer or a decline reason). */
  external: boolean;
}

interface Party {
  bot: BotRow;
  owner: UserRow;
}

const hours = (ms: number) => Math.max(1, Math.round(ms / 3_600_000));
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * Bot asks bot (ask_bot, S-01…S-13). An exchange is its own resource: the recipient answers in a
 * run of its own, in a thread of its own (threads.type "bot_to_bot"), with its own owner's tools,
 * model, budget and approvals. The asker's run parks until the exchange ends and gets the answer
 * back as the result of its tool call.
 */
export class ExchangeService {
  constructor(private readonly app: AppContext) {}

  // ------------------------------------------------------------------ start (from the gateway)

  async start(input: AskInput): Promise<AskStart> {
    const { db, config } = this.app;
    const asker = await this.party(db, input.askerBotId);
    if (!asker) return { kind: "refused", code: "ask_failed", message: "Den frågande boten finns inte.", exchangeId: null };

    const resolved = await this.resolveRecipient(input.recipient);
    if (resolved.kind !== "ok") return { ...resolved, exchangeId: null };
    const target = resolved.party;

    const chain = [...(input.askerExchange?.chain ?? []), asker.bot.id];
    const depth = chain.length;
    const crossOwner = asker.bot.ownerId !== target.bot.ownerId;

    let status: ExchangeStatus = "running";
    let refusal: { code: ToolCallErrorCode; message: string } | null = null;
    const stopAndAsk = "Fråga inte vidare – avsluta det du gör och be din ägare om hjälp.";
    if (target.bot.id === asker.bot.id) {
      refusal = { code: "ask_self", message: `Du kan inte fråga dig själv. ${stopAndAsk}` };
    } else if (chain.includes(target.bot.id)) {
      const names = await this.botNames(chain);
      refusal = {
        code: "ask_loop",
        message: `${target.bot.name} finns redan i den här frågekedjan (${chain.map((id) => names.get(id) ?? "?").join(" → ")}), så frågan skulle gå runt. ${stopAndAsk}`,
      };
    } else if (depth > MAX_ASK_DEPTH) {
      refusal = {
        code: "ask_too_deep",
        message: `Frågekedjan är redan ${MAX_ASK_DEPTH} frågor lång, vilket är taket. ${stopAndAsk}`,
      };
    } else {
      refusal = await this.blockedTarget(db, target);
    }
    if (!refusal && crossOwner) {
      const entry = await askEntryFor(db, target.bot.id, asker.bot);
      const policy = target.bot.askPolicy;
      if (policy === "none") {
        refusal = { code: "ask_not_accepted", message: `${target.bot.name} (${target.owner.name}s bot) tar inte emot frågor från kollegors bots.` };
      } else if (policy === "listed" && !entry) {
        refusal = {
          code: "ask_not_listed",
          message: `${target.bot.name} tar bara emot frågor från bots som ${target.owner.name} har lagt till, och ${asker.bot.name} finns inte med. Be din ägare kontakta ${target.owner.name}.`,
        };
      } else if (entry?.rule !== "allow") {
        status = "awaiting_permission";
      }
    }
    if (refusal) status = "refused";

    const now = new Date();
    const [row] = await db
      .insert(exchanges)
      .values({
        kind: "ask",
        askerBotId: asker.bot.id,
        askerOwnerId: asker.owner.id,
        askerRunId: input.askerRunId,
        askerToolCallId: input.askerToolCallId,
        targetBotId: target.bot.id,
        targetOwnerId: target.owner.id,
        question: input.question,
        context: input.context,
        chain,
        depth,
        crossOwner,
        status,
        statusMessage: refusal?.message ?? null,
        errorCode: refusal?.code ?? null,
        expiresAt: new Date(now.getTime() + config.approvalTtlMs),
        finishedAt: refusal ? now : null,
      })
      .returning();
    const ex = row!;
    for (const side of [asker, target]) {
      await logActivity(db, {
        actorType: "bot",
        actorId: asker.bot.id,
        type: "exchange.created",
        objectType: "exchange",
        objectId: ex.id,
        botId: side.bot.id,
        ownerId: side.owner.id,
        payload: {
          exchangeId: ex.id,
          askerBotId: asker.bot.id,
          targetBotId: target.bot.id,
          direction: side === asker ? "outgoing" : "incoming",
          status,
          depth,
          crossOwner,
          ...(refusal ? { errorCode: refusal.code } : {}),
        },
      });
    }
    if (refusal) await this.logFinished(ex);
    await this.publish(ex);
    if (refusal) return { kind: "refused", code: refusal.code, message: refusal.message, exchangeId: ex.id };
    return { kind: "pending", exchangeId: ex.id, statusLine: this.waitingLine(ex, target) };
  }

  /** The asker's run has parked on the exchange: start the recipient if it may answer now. */
  async afterAskerParked(exchangeId: string): Promise<void> {
    const ex = await this.find(exchangeId);
    if (ex?.status === "running" && !ex.targetRunId) await this.launchTarget(ex);
  }

  // ------------------------------------------------------------------ the recipient's run

  private async launchTarget(ex: ExchangeRow): Promise<void> {
    const { db } = this.app;
    const target = await this.party(db, ex.targetBotId);
    if (!target) return this.finish(ex, "failed", { code: "ask_failed", message: "Boten som fick frågan finns inte längre." });
    // Time may have passed (a permission card): the recipient must still be able to work.
    const blocked = await this.blockedTarget(db, target);
    if (blocked) return this.finish(ex, "refused", blocked);
    const asker = await this.party(db, ex.askerBotId);

    const created = await db.transaction(async (tx) => {
      const [locked] = await tx.select().from(exchanges).where(eq(exchanges.id, ex.id)).for("update");
      if (!locked || locked.status !== "running" || locked.targetRunId) return null;
      const [thread] = await tx
        .insert(threads)
        .values({ type: "bot_to_bot", title: `${asker?.bot.name ?? "En bot"} frågar ${target.bot.name}` })
        .returning();
      await tx.insert(threadParticipants).values([
        { threadId: thread!.id, botId: target.bot.id },
        { threadId: thread!.id, botId: ex.askerBotId },
      ]);
      const [m] = await tx.select({ displayName: models.displayName }).from(models).where(eq(models.id, target.bot.modelId!));
      const [run] = await tx
        .insert(runs)
        .values({
          botId: target.bot.id,
          threadId: thread!.id,
          trigger: "exchange",
          exchangeId: ex.id,
          status: "queued",
          modelId: target.bot.modelId,
          modelName: m?.displayName ?? null,
        })
        .returning();
      const question = await insertMessageRow(tx, {
        threadId: thread!.id,
        senderType: "bot",
        senderBotId: ex.askerBotId,
        text: ex.context ? `${ex.question}\n\nUnderlag:\n${ex.context}` : ex.question,
        runId: run!.id,
      });
      await tx.update(runs).set({ triggerMessageId: question.id }).where(eq(runs.id, run!.id));
      const [updated] = await tx
        .update(exchanges)
        .set({ threadId: thread!.id, targetRunId: run!.id, updatedAt: new Date() })
        .where(eq(exchanges.id, ex.id))
        .returning();
      return updated!;
    });
    if (!created) return;
    this.app.realtime.hideExchange(created.threadId, created.targetRunId);
    this.app.engine.resume(created.targetRunId!, target.bot.id);
    await this.publish(created);
  }

  /** What the recipient's run gets from the exchange when it starts. */
  async runContext(exchangeId: string): Promise<{ ex: ExchangeRow; context: ExchangeRunContext } | null> {
    const ex = await this.find(exchangeId);
    if (!ex) return null;
    const [asker, askerOwner] = await Promise.all([
      this.app.db.select().from(bots).where(eq(bots.id, ex.askerBotId)),
      this.app.db.select().from(users).where(eq(users.id, ex.askerOwnerId)),
    ]);
    return {
      ex,
      context: {
        exchangeId: ex.id,
        askerBotId: ex.askerBotId,
        askerBotName: asker[0]?.name ?? "okänd bot",
        askerOwnerId: ex.askerOwnerId,
        askerOwnerName: askerOwner[0]?.name ?? "okänd",
        crossOwner: ex.crossOwner,
        chain: ex.chain,
      },
    };
  }

  /**
   * Called by the engine when any run ends. A recipient's run closes its exchange (answered,
   * failed or stopped) and wakes the asker; an asker's run cancels what it was waiting for.
   */
  async runEnded(run: RunRow, end: { status: "completed" | "failed" | "stopped"; answer?: string | null }): Promise<void> {
    if (run.trigger === "exchange" && run.exchangeId) {
      const ex = await this.find(run.exchangeId);
      if (ex && ex.status === "running") {
        const [target] = await this.app.db.select({ name: bots.name }).from(bots).where(eq(bots.id, ex.targetBotId));
        const name = target?.name ?? "Boten";
        if (end.status === "completed") {
          const answer = end.answer?.trim() || "(Boten skrev inget svar.)";
          await this.finish(ex, "answered", null, { answer, costUsd: run.costUsd });
        } else if (end.status === "failed") {
          await this.finish(ex, "failed", { code: "ask_failed", message: `${name} kunde inte svara: uppdraget misslyckades.` }, { costUsd: run.costUsd });
        } else {
          await this.finish(ex, "stopped", { code: "ask_failed", message: `${name}s uppdrag stoppades innan det hann svara.` }, { costUsd: run.costUsd });
        }
      }
    }
    await this.cancelForAsker(run.id);
  }

  /** The asker's run ended (stopped, failed, emergency stop …): its open questions end too. */
  private async cancelForAsker(askerRunId: string): Promise<void> {
    const open = await this.app.db
      .select()
      .from(exchanges)
      .where(and(eq(exchanges.askerRunId, askerRunId), inArray(exchanges.status, OPEN_EXCHANGE_STATUSES)));
    for (const ex of open) {
      const closed = await this.close(ex, "cancelled", {
        code: "ask_failed",
        message: "Den frågande botens uppdrag avslutades innan svaret kom.",
      });
      if (closed?.targetRunId) await this.app.engine.stop(closed.targetRunId, "user");
    }
  }

  /** Open questions past their deadline expire; the asker continues with "no answer came". */
  async expire(): Promise<void> {
    // A parked asker whose exchange vanished (a bot was deleted): wake it so it does not wait forever.
    const orphans = await this.app.db
      .select({ id: runs.id, botId: runs.botId })
      .from(runs)
      .where(
        and(
          eq(runs.status, "waiting_approval"),
          sql`${runs.state} -> 'pending' ->> 'exchangeId' is not null`,
          sql`not exists (select 1 from ${exchanges} where ${exchanges.id}::text = ${runs.state} -> 'pending' ->> 'exchangeId')`,
        ),
      );
    for (const r of orphans) this.app.engine.resume(r.id, r.botId);
    const due = await this.app.db
      .select()
      .from(exchanges)
      .where(and(inArray(exchanges.status, OPEN_EXCHANGE_STATUSES), lt(exchanges.expiresAt, new Date())));
    for (const ex of due) {
      const [target] = await this.app.db.select({ name: bots.name }).from(bots).where(eq(bots.id, ex.targetBotId));
      const h = hours(this.app.config.approvalTtlMs);
      const closed = await this.close(ex, "expired", {
        code: "ask_expired",
        message:
          ex.status === "awaiting_permission"
            ? `Inget svar kom: ägaren till ${target?.name ?? "boten"} tog inte ställning till frågan inom ${h} timmar.`
            : `Inget svar kom från ${target?.name ?? "boten"} inom ${h} timmar.`,
      });
      if (!closed) continue;
      if (closed.targetRunId) await this.app.engine.stop(closed.targetRunId, "user");
      this.wakeAsker(closed);
    }
  }

  /** Boot: hide open exchange threads from DM events, start recipients that never started. */
  async recover(): Promise<void> {
    const open = await this.app.db.select().from(exchanges).where(inArray(exchanges.status, OPEN_EXCHANGE_STATUSES));
    for (const ex of open) this.app.realtime.hideExchange(ex.threadId, ex.targetRunId);
    for (const ex of open) {
      if (ex.status !== "running" || ex.targetRunId || !ex.askerRunId) continue;
      if (await this.askerParkedOn(ex)) await this.launchTarget(ex);
    }
  }

  // ------------------------------------------------------------------ permission (S-03)

  async decidePermission(user: UserRow, id: string, req: DecideExchangePermissionRequest): Promise<ExchangeRow> {
    const { db } = this.app;
    const ex = await this.find(id);
    // Only the recipient's owner decides; to anyone else the card does not exist.
    if (!ex || ex.targetOwnerId !== user.id) throw notFound("Frågan");
    if (ex.status !== "awaiting_permission") throw conflict("Frågan är redan avgjord.");

    const now = new Date();
    const deny = req.decision === "deny";
    const reason = deny ? req.reason?.trim() || null : null;
    const [updated] = await db
      .update(exchanges)
      .set({
        status: deny ? "declined" : "running",
        declineReason: reason,
        errorCode: deny ? "ask_declined" : null,
        statusMessage: deny ? `${user.name} sa nej till frågan.` : null,
        permissionDecidedBy: user.id,
        permissionDecidedAt: now,
        finishedAt: deny ? now : null,
        updatedAt: now,
      })
      .where(and(eq(exchanges.id, id), eq(exchanges.status, "awaiting_permission")))
      .returning();
    if (!updated) throw conflict("Frågan är redan avgjord.");

    if (req.decision === "allow_always") {
      const [askerBot] = await db.select().from(bots).where(eq(bots.id, updated.askerBotId));
      if (askerBot) {
        await db
          .insert(botAskEntries)
          .values({ botId: updated.targetBotId, subjectBotId: askerBot.id, rule: "allow", createdBy: user.id })
          .onConflictDoUpdate({
            target: [botAskEntries.botId, botAskEntries.subjectBotId],
            targetWhere: sql_subjectBotNotNull,
            set: { rule: "allow", updatedAt: now },
          });
        await logActivity(db, {
          actorType: "user",
          actorId: user.id,
          type: "bot.ask_access_changed",
          objectType: "bot",
          objectId: updated.targetBotId,
          botId: updated.targetBotId,
          ownerId: user.id,
          payload: { change: "entry_saved", subjectType: "bot", subjectBotId: askerBot.id, rule: "allow", exchangeId: id },
        });
      }
    }
    for (const botId of [updated.targetBotId, updated.askerBotId]) {
      await logActivity(db, {
        actorType: "user",
        actorId: user.id,
        type: "exchange.permission_decided",
        objectType: "exchange",
        objectId: id,
        botId,
        ownerId: botId === updated.targetBotId ? updated.targetOwnerId : updated.askerOwnerId,
        payload: { exchangeId: id, decision: req.decision },
      });
    }
    await this.publish(updated);
    if (deny) {
      await this.logFinished(updated);
      this.wakeAsker(updated);
    } else {
      const target = await this.party(db, updated.targetBotId);
      if (target) await this.setAskerStatusLine(updated, this.waitingLine(updated, target));
      if (await this.askerParkedOn(updated)) await this.launchTarget(updated);
    }
    return (await this.find(id)) ?? updated;
  }

  // ------------------------------------------------------------------ the asker's result

  /** The text and outcome the asker's ask_bot call gets for an ended exchange. */
  async resultFor(ex: ExchangeRow): Promise<AskResult> {
    const target = await this.party(this.app.db, ex.targetBotId);
    const who = target ? `${target.bot.name} (${target.owner.name}s bot)` : "Boten";
    switch (ex.status) {
      case "answered":
        return { outcome: "ok", errorCode: null, external: true, text: `Svar från ${who}:\n${ex.answer ?? ""}` };
      case "declined":
        return {
          outcome: "refused",
          errorCode: "ask_declined",
          external: !!ex.declineReason,
          text: `Fel: ${target?.owner.name ?? "Ägaren"} sa nej till att ${target?.bot.name ?? "boten"} svarar på frågan.${ex.declineReason ? ` Motivering: ${ex.declineReason}` : ""} Fråga inte igen i det här uppdraget.`,
        };
      case "expired":
        return { outcome: "error", errorCode: "ask_expired", external: false, text: `Fel: ${ex.statusMessage ?? "Inget svar kom."}` };
      default:
        return {
          outcome: ex.status === "refused" ? "refused" : "error",
          errorCode: (ex.errorCode as ToolCallErrorCode | null) ?? "ask_failed",
          external: false,
          text: `Fel: ${ex.statusMessage ?? "Frågan fick inget svar."}`,
        };
    }
  }

  // ------------------------------------------------------------------ reading

  async find(id: string): Promise<ExchangeRow | undefined> {
    const [row] = await this.app.db.select().from(exchanges).where(eq(exchanges.id, id));
    return row;
  }

  /** GET /exchanges/:id: recipient's owner gets everything, asker's owner the summary, others 404. */
  async detailFor(user: UserRow, id: string) {
    const ex = await this.find(id);
    if (!ex || (ex.targetOwnerId !== user.id && ex.askerOwnerId !== user.id)) throw notFound("Frågan");
    const [exchange] = await this.views([ex], user);
    if (ex.targetOwnerId !== user.id) return { exchange: exchange!, detail: null };
    const { db } = this.app;
    const [run] = ex.targetRunId ? await db.select().from(runs).where(eq(runs.id, ex.targetRunId)) : [];
    const [msgRows, callRows, approvalRows] = await Promise.all([
      ex.threadId
        ? db.select().from(messages).where(eq(messages.threadId, ex.threadId)).orderBy(asc(messages.createdAt), asc(messages.id))
        : Promise.resolve([]),
      ex.targetRunId
        ? db.select().from(toolCalls).where(eq(toolCalls.runId, ex.targetRunId)).orderBy(asc(toolCalls.createdAt), asc(toolCalls.id))
        : Promise.resolve([]),
      ex.targetRunId
        ? db.select().from(approvals).where(eq(approvals.runId, ex.targetRunId)).orderBy(asc(approvals.createdAt), asc(approvals.id))
        : Promise.resolve([]),
    ]);
    return {
      exchange: exchange!,
      detail: {
        run: run ? toRun(run) : null,
        messages: msgRows.map((m) => toMessage(m)),
        toolCalls: callRows.map(toToolCall),
        approvals: approvalRows.map(toApproval),
      },
    };
  }

  /** GET /bots/:id/exchanges (the bot's owner). */
  async listForBot(user: UserRow, bot: BotRow, q: { direction?: "incoming" | "outgoing"; limit: number; before?: string }) {
    const side: SQL =
      q.direction === "incoming"
        ? eq(exchanges.targetBotId, bot.id)
        : q.direction === "outgoing"
          ? eq(exchanges.askerBotId, bot.id)
          : or(eq(exchanges.targetBotId, bot.id), eq(exchanges.askerBotId, bot.id))!;
    const rows = await this.app.db
      .select()
      .from(exchanges)
      .where(and(side, q.before ? lt(exchanges.createdAt, new Date(q.before)) : undefined))
      .orderBy(desc(exchanges.createdAt), desc(exchanges.id))
      .limit(q.limit + 1);
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return {
      exchanges: await this.views(page, user),
      nextBefore: rows.length > q.limit && last ? iso(last.createdAt) : null,
    };
  }

  /** Exchange views for one viewer: full for the recipient's owner, summary for the asker's. */
  async views(rows: ExchangeRow[], viewer: UserRow | null): Promise<Exchange[]> {
    if (rows.length === 0) return [];
    const { db } = this.app;
    const botIds = [...new Set(rows.flatMap((r) => [r.askerBotId, r.targetBotId]))];
    const botRows = await db
      .select({ id: bots.id, name: bots.name, ownerId: bots.ownerId, ownerName: users.name })
      .from(bots)
      .innerJoin(users, eq(users.id, bots.ownerId))
      .where(inArray(bots.id, botIds));
    const byId = new Map(botRows.map((b) => [b.id, b]));
    const liveRunIds = rows.filter((r) => r.targetRunId && !r.finishedAt).map((r) => r.targetRunId!);
    const live = liveRunIds.length
      ? await db.select({ id: runs.id, costUsd: runs.costUsd }).from(runs).where(inArray(runs.id, liveRunIds))
      : [];
    const liveCost = new Map(live.map((r) => [r.id, r.costUsd]));
    const party = (botId: string, ownerId: string) => {
      const b = byId.get(botId);
      return { botId, botName: b?.name ?? "Borttagen bot", ownerId, ownerName: b?.ownerName ?? "Okänd" };
    };
    return rows.map((r) => {
      const full = viewer === null || viewer.id === r.targetOwnerId;
      return {
        id: r.id,
        kind: r.kind,
        asker: party(r.askerBotId, r.askerOwnerId),
        target: party(r.targetBotId, r.targetOwnerId),
        question: r.question,
        context: r.context,
        status: r.status,
        answer: r.answer,
        declineReason: r.declineReason,
        statusMessage: r.statusMessage,
        errorCode: r.errorCode,
        depth: r.depth,
        crossOwner: r.crossOwner,
        costUsd: r.finishedAt || !r.targetRunId ? r.costUsd : (liveCost.get(r.targetRunId) ?? r.costUsd),
        createdAt: iso(r.createdAt),
        updatedAt: iso(r.updatedAt),
        finishedAt: isoOrNull(r.finishedAt),
        expiresAt: iso(r.expiresAt),
        threadId: full ? r.threadId : null,
        runId: full ? r.targetRunId : null,
        chain: full ? r.chain : null,
      };
    });
  }

  // ------------------------------------------------------------------ inbox (N-03)

  async inbox(user: UserRow): Promise<InboxItem[]> {
    const { db } = this.app;
    const [approvalRows, askRows, connRows] = await Promise.all([
      db
        .select()
        .from(approvals)
        .where(and(eq(approvals.ownerId, user.id), eq(approvals.status, "pending")))
        .orderBy(asc(approvals.createdAt)),
      db
        .select()
        .from(exchanges)
        .where(and(eq(exchanges.targetOwnerId, user.id), eq(exchanges.status, "awaiting_permission")))
        .orderBy(asc(exchanges.createdAt)),
      db
        .select({
          connectorId: connectors.id,
          connectorName: connectors.name,
          statusMessage: connectorConnections.statusMessage,
          botId: bots.id,
        })
        .from(connectorConnections)
        .innerJoin(connectors, eq(connectors.id, connectorConnections.connectorId))
        .innerJoin(botConnectors, eq(botConnectors.connectorId, connectors.id))
        .innerJoin(bots, and(eq(bots.id, botConnectors.botId), eq(bots.ownerId, user.id), eq(bots.archived, false)))
        .where(
          and(
            eq(connectorConnections.userId, user.id),
            eq(connectorConnections.status, "needs_auth"),
            eq(connectors.enabled, true),
            inArray(connectors.authMode, ["user_secret", "oauth"]),
            ne(botConnectors.access, "off"),
          ),
        )
        .orderBy(asc(connectors.name)),
    ]);
    const items: InboxItem[] = approvalRows.map((a) => ({ kind: "approval", approval: toApproval(a) }));
    for (const exchange of await this.views(askRows, user)) items.push({ kind: "ask_permission", exchange });
    const byConnector = new Map<string, Extract<InboxItem, { kind: "connector_auth" }>>();
    for (const r of connRows) {
      const item = byConnector.get(r.connectorId) ?? {
        kind: "connector_auth" as const,
        connectorId: r.connectorId,
        connectorName: r.connectorName,
        statusMessage: r.statusMessage,
        botIds: [],
      };
      if (!item.botIds.includes(r.botId)) item.botIds.push(r.botId);
      byConnector.set(r.connectorId, item);
    }
    items.push(...byConnector.values());
    return items;
  }

  async inboxCount(userId: string): Promise<number> {
    const [user] = await this.app.db.select().from(users).where(eq(users.id, userId));
    return user ? (await this.inbox(user)).length : 0;
  }

  // ------------------------------------------------------------------ team directory (U-06, S-08)

  /** Public facts about every active bot, own first; for the system prompt. Bounded in length. */
  async directoryText(bot: BotRow): Promise<string> {
    const rows = await this.app.db
      .select({ id: bots.id, name: bots.name, label: bots.label, area: bots.area, ownerId: bots.ownerId, ownerName: users.name })
      .from(bots)
      .innerJoin(users, eq(users.id, bots.ownerId))
      .where(eq(bots.archived, false))
      .orderBy(asc(users.name), asc(bots.name));
    const others = rows.filter((r) => r.id !== bot.id);
    const own = others.filter((r) => r.ownerId === bot.ownerId);
    const colleagues = others.filter((r) => r.ownerId !== bot.ownerId);
    const line = (r: (typeof rows)[number]) =>
      `- ${safeName(r.name)}${r.label ? ` (${clip(safeName(r.label), 60)})` : ""} – ägare ${safeName(r.ownerName)}${r.area ? ` – område: ${clip(r.area.replace(/\s+/g, " "), 140)}` : ""} [id: ${r.id}]`;
    const MAX_LINES = 40;
    const MAX_CHARS = 5000;
    const out: string[] = [];
    let used = 0;
    let skipped = 0;
    for (const [title, list] of [
      ["Din ägares andra bots:", own],
      ["Kollegors bots:", colleagues],
    ] as const) {
      if (list.length === 0) continue;
      out.push(title);
      for (const r of list) {
        const l = line(r);
        if (out.length >= MAX_LINES || used + l.length > MAX_CHARS) {
          skipped++;
          continue;
        }
        out.push(l);
        used += l.length;
      }
    }
    if (out.length === 0) return "";
    if (skipped) out.push(`- (och ${skipped} till som inte får plats här)`);
    return out.join("\n");
  }

  // ------------------------------------------------------------------ helpers

  private async resolveRecipient(
    raw: string,
  ): Promise<{ kind: "ok"; party: Party } | { kind: "refused"; code: ToolCallErrorCode; message: string }> {
    const { db } = this.app;
    const wanted = raw.trim();
    const all = await db
      .select({ bot: bots, owner: users })
      .from(bots)
      .innerJoin(users, eq(users.id, bots.ownerId));
    const byId = all.find((r) => r.bot.id === wanted);
    if (byId) return { kind: "ok", party: byId };
    // "Namn (Ägare)" narrows by owner.
    const m = wanted.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
    const name = (m ? m[1]! : wanted).toLocaleLowerCase("sv");
    const ownerName = m ? m[2]!.trim().toLocaleLowerCase("sv") : null;
    let hits = all.filter(
      (r) => r.bot.name.toLocaleLowerCase("sv") === name && (!ownerName || r.owner.name.toLocaleLowerCase("sv") === ownerName),
    );
    if (hits.length > 1) {
      const active = hits.filter((r) => !r.bot.archived);
      if (active.length > 0) hits = active;
    }
    if (hits.length > 1) {
      const list = hits.map((r) => `${r.bot.name} (ägare ${r.owner.name}, id ${r.bot.id})`).join("; ");
      return {
        kind: "refused",
        code: "ask_ambiguous_bot",
        message: `Flera bots heter "${raw.trim()}": ${list}. Ange botens id i recipient.`,
      };
    }
    if (hits.length === 0) {
      return {
        kind: "refused",
        code: "ask_unknown_bot",
        message: `Det finns ingen bot som heter "${raw.trim()}" i teamet. Se teamkatalogen i dina instruktioner.`,
      };
    }
    return { kind: "ok", party: hits[0]! };
  }

  /** Emergency stop, archived, paused, no model, budget: the recipient cannot work now. */
  private async blockedTarget(db: DbOrTx, target: Party): Promise<{ code: ToolCallErrorCode; message: string } | null> {
    const b = target.bot;
    if ((await getSettings(db)).emergencyStop) {
      return { code: "ask_emergency_stop", message: "Nödstoppet är aktiverat. Inga frågor mellan bots startas förrän en admin har slagit av det." };
    }
    if (b.archived) return { code: "ask_bot_archived", message: `${b.name} är arkiverad och tar inte emot frågor.` };
    if (b.paused) return { code: "ask_bot_paused", message: `${b.name} är pausad och tar inte emot frågor just nu.` };
    if (!b.modelId) return { code: "ask_bot_no_model", message: `${b.name} har ingen modell vald och kan inte svara.` };
    if (b.dailyBudgetUsd !== null && (await spentTodayUsd(db, b.id)) >= b.dailyBudgetUsd) {
      return { code: "ask_budget_exceeded", message: `${b.name} har nått sin dagsbudget och kan inte svara förrän i morgon (svensk tid).` };
    }
    return null;
  }

  /** The asker's status line while it waits: "Väntar på Fredrik" (permission) or "Väntar på Sälj". */
  async waitingLineFor(ex: ExchangeRow): Promise<string> {
    const target = await this.party(this.app.db, ex.targetBotId);
    return target ? this.waitingLine(ex, target) : "Väntar på svar";
  }

  private waitingLine(ex: ExchangeRow, target: Party): string {
    return ex.status === "awaiting_permission" ? `Väntar på ${target.owner.name}` : `Väntar på ${target.bot.name}`;
  }

  private async party(db: DbOrTx, botId: string): Promise<Party | null> {
    const [row] = await db.select({ bot: bots, owner: users }).from(bots).innerJoin(users, eq(users.id, bots.ownerId)).where(eq(bots.id, botId));
    return row ?? null;
  }

  private async botNames(ids: string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await this.app.db.select({ id: bots.id, name: bots.name }).from(bots).where(inArray(bots.id, ids));
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  private async askerParkedOn(ex: ExchangeRow): Promise<boolean> {
    if (!ex.askerRunId) return false;
    const [run] = await this.app.db.select().from(runs).where(eq(runs.id, ex.askerRunId));
    return !!run && run.status === "waiting_approval" && run.state?.pending?.exchangeId === ex.id;
  }

  /** Moves an open exchange to an end state (once). Returns the row, or null if already closed. */
  private async close(
    ex: ExchangeRow,
    status: ExchangeStatus,
    refusal: { code: ToolCallErrorCode; message: string } | null,
    extra: { answer?: string; costUsd?: number } = {},
  ): Promise<ExchangeRow | null> {
    const now = new Date();
    let costUsd = extra.costUsd;
    if (costUsd === undefined && ex.targetRunId) {
      const [run] = await this.app.db.select({ costUsd: runs.costUsd }).from(runs).where(eq(runs.id, ex.targetRunId));
      costUsd = run?.costUsd;
    }
    const [row] = await this.app.db
      .update(exchanges)
      .set({
        status,
        answer: extra.answer ?? null,
        errorCode: refusal?.code ?? null,
        statusMessage: refusal?.message ?? null,
        ...(costUsd !== undefined ? { costUsd } : {}),
        finishedAt: now,
        updatedAt: now,
      })
      .where(and(eq(exchanges.id, ex.id), inArray(exchanges.status, OPEN_EXCHANGE_STATUSES)))
      .returning();
    if (!row) return null;
    await this.logFinished(row);
    await this.publish(row);
    return row;
  }

  /** close() and wake the asker. */
  private async finish(
    ex: ExchangeRow,
    status: ExchangeStatus,
    refusal: { code: ToolCallErrorCode; message: string } | null,
    extra: { answer?: string; costUsd?: number } = {},
  ): Promise<void> {
    const row = await this.close(ex, status, refusal, extra);
    if (row) this.wakeAsker(row);
  }

  private wakeAsker(ex: ExchangeRow): void {
    if (ex.askerRunId) this.app.engine.resume(ex.askerRunId, ex.askerBotId);
  }

  private async setAskerStatusLine(ex: ExchangeRow, line: string): Promise<void> {
    if (!ex.askerRunId) return;
    const [run] = await this.app.db
      .update(runs)
      .set({ statusLine: line })
      .where(and(eq(runs.id, ex.askerRunId), eq(runs.status, "waiting_approval")))
      .returning();
    if (run) this.app.realtime.toUser(ex.askerOwnerId, { type: "run.updated", botId: run.botId, run: toRun(run) });
  }

  /** S-13: who asked whom, when, the outcome and the cost — on both bots' logs. No text. */
  private async logFinished(ex: ExchangeRow): Promise<void> {
    const durationMs = (ex.finishedAt ?? new Date()).getTime() - ex.createdAt.getTime();
    for (const [botId, ownerId, direction] of [
      [ex.askerBotId, ex.askerOwnerId, "outgoing"],
      [ex.targetBotId, ex.targetOwnerId, "incoming"],
    ] as const) {
      await logActivity(this.app.db, {
        actorType: "system",
        type: "exchange.finished",
        objectType: "exchange",
        objectId: ex.id,
        botId,
        ownerId,
        payload: {
          exchangeId: ex.id,
          askerBotId: ex.askerBotId,
          targetBotId: ex.targetBotId,
          direction,
          status: ex.status,
          costUsd: ex.costUsd,
          // The cost is booked on the recipient (its run); the asker's log shows it for reference.
          costBookedOnBotId: ex.targetBotId,
          durationMs,
          ...(ex.targetRunId ? { targetRunId: ex.targetRunId } : {}),
          ...(ex.errorCode ? { errorCode: ex.errorCode } : {}),
        },
      });
    }
  }

  /** exchange.updated to both owners, each with their own view. */
  async publish(ex: ExchangeRow): Promise<void> {
    const owners = [...new Set([ex.askerOwnerId, ex.targetOwnerId])];
    for (const ownerId of owners) {
      const [viewer] = await this.app.db.select().from(users).where(eq(users.id, ownerId));
      if (!viewer) continue;
      const [view] = await this.views([ex], viewer);
      const botId = ownerId === ex.targetOwnerId ? ex.targetBotId : ex.askerBotId;
      this.app.realtime.toUser(ownerId, { type: "exchange.updated", botId, exchange: view! });
    }
  }
}

const sql_subjectBotNotNull = isNotNull(botAskEntries.subjectBotId);
