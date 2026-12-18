import { randomUUID } from "node:crypto";
import { BLOCKED_NEWS, publishedEdits } from "../automation/news-outcome.js";
import type { DecideExchangePermissionRequest, Exchange, ExchangeStatus, InboxItem, ToolCallErrorCode, ToolCallOutcome } from "@redaktionen/shared";
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, ne, or, type SQL, sql } from "drizzle-orm";
import type { AppContext } from "../context.js";
import { type AreaHint, areaHints } from "./area-match.js";
import type { DbOrTx } from "../db/client.js";
import {
  approvals,
  botAskEntries,
  botConnectors,
  bots,
  groups,
  connectorConnections,
  connectors,
  exchanges,
  messages,
  models,
  reportCases,
  runQueue,
  runs,
  threadParticipants,
  threads,
  toolCalls,
  users,
} from "../db/schema.js";
import type { ExchangeRunContext } from "../engine/state.js";
import { conflict, notFound } from "../lib/errors.js";
import { logActivity } from "../services/activity.js";
import { privateThreadId, setBotStatus, spentTodayUsd } from "../services/bots.js";
import { insertMessageRow, publishMessageCreated } from "../services/messages.js";
import { type BotRow, type ExchangeRow, type RunRow, toApproval, toMessage, toRun, toToolCall, type UserRow } from "../services/serialize.js";
import { getSettings } from "../services/settings.js";
import { iso, isoOrNull } from "../lib/time.js";
import { askEntryFor } from "./access.js";
import { safeName } from "../engine/prompt.js";
import { directoryName, ownRecipient } from "./recipient.js";
import {
  checkHandoffFiles,
  deliverHandoffFiles,
  discardHandoffFiles,
  HandoffFileError,
  handoffFolder,
  handoffRoomProblem,
  stageHandoffFiles,
} from "./handoff-files.js";

/** S-09: at most this many questions in one chain (A asks B asks C … ). */
export const MAX_ASK_DEPTH = 6;

/** Not ended yet. "accepted" only occurs on hand-overs. */
export const OPEN_EXCHANGE_STATUSES: ExchangeStatus[] = ["awaiting_permission", "running", "accepted"];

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

/** The sending side of a call to hand_off (from the gateway). */
export interface HandoffInput {
  askerRunId: string;
  askerBotId: string;
  askerToolCallId: string;
  askerExchange: ExchangeRunContext | null;
  recipient: string;
  summary: string;
  remaining: string | null;
  /** Paths in the sender's workspace. */
  files: string[];
}

export type HandoffStart =
  | { kind: "refused"; code: ToolCallErrorCode; message: string; exchangeId: string | null }
  | { kind: "started"; exchangeId: string; message: string };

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

export interface Party {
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

    const resolved = await this.resolveRecipient(input.recipient, asker.bot.ownerId);
    if (resolved.kind !== "ok") return { ...resolved, exchangeId: null };
    const target = resolved.party;

    const chain = [...(input.askerExchange?.chain ?? []), asker.bot.id];
    const { status, refusal, depth, crossOwner } = await this.admit(db, asker, target, chain, "ask");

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
    await this.logCreated(ex, asker, target);
    if (refusal) await this.logFinished(ex);
    await this.publish(ex);
    if (refusal) return { kind: "refused", code: refusal.code, message: refusal.message, exchangeId: ex.id };
    return { kind: "pending", exchangeId: ex.id, statusLine: this.waitingLine(ex, target) };
  }

  /**
   * Who may receive a question or a hand-over (S-03, S-09): not yourself, no cycles, at most
   * MAX_ASK_DEPTH links, a recipient that can work, and the recipient owner's ask policy.
   */
  private async admit(db: DbOrTx, asker: Party, target: Party, chain: string[], kind: "ask" | "handoff") {
    const depth = chain.length;
    const crossOwner = asker.bot.ownerId !== target.bot.ownerId;
    const what = kind === "ask" ? "frågan" : "överlämningen";
    let status: ExchangeStatus = "running";
    let refusal: { code: ToolCallErrorCode; message: string } | null = null;
    const stopAndAsk =
      kind === "ask"
        ? "Fråga inte vidare – avsluta det du gör och be din ägare om hjälp."
        : "Lämna inte över vidare – avsluta det du gör och be din ägare om hjälp.";
    if (target.bot.id === asker.bot.id) {
      refusal = { code: "ask_self", message: `Du kan inte ${kind === "ask" ? "fråga dig själv" : "lämna över till dig själv"}. ${stopAndAsk}` };
    } else if (chain.includes(target.bot.id)) {
      const names = await this.botNames(chain);
      refusal = {
        code: "ask_loop",
        message: `${target.bot.name} finns redan i den här kedjan (${chain.map((id) => names.get(id) ?? "?").join(" → ")}), så ${what} skulle gå runt. ${stopAndAsk}`,
      };
    } else if (depth > MAX_ASK_DEPTH) {
      refusal = {
        code: "ask_too_deep",
        message: `Kedjan av frågor och överlämningar är redan ${MAX_ASK_DEPTH} led lång, vilket är taket. ${stopAndAsk}`,
      };
    } else {
      refusal = await this.blockedTarget(db, target);
    }
    if (!refusal && crossOwner) {
      const access = await this.colleagueAccess(db, asker, target, kind === "ask" ? "frågor" : "överlämningar");
      if (access.refusal) refusal = access.refusal;
      else if (access.card) status = "awaiting_permission";
    }
    if (refusal) status = "refused";
    return { status, refusal, depth, crossOwner };
  }

  /** S-03 for a colleague's bot: refused by its owner's ask policy, a card each time, or allowed outright. */
  private async colleagueAccess(
    db: DbOrTx,
    asker: Party,
    target: Party,
    what: string,
  ): Promise<{ refusal: { code: ToolCallErrorCode; message: string } | null; card: boolean }> {
    const entry = await askEntryFor(db, target.bot.id, asker.bot);
    const policy = target.bot.askPolicy;
    if (policy === "none") {
      return {
        refusal: { code: "ask_not_accepted", message: `${target.bot.name} (${target.owner.name}s bot) tar inte emot ${what} från kollegors bots.` },
        card: false,
      };
    }
    if (policy === "listed" && !entry) {
      return {
        refusal: {
          code: "ask_not_listed",
          message: `${target.bot.name} tar bara emot ${what} från bots som ${target.owner.name} har lagt till, och ${asker.bot.name} finns inte med. Be din ägare kontakta ${target.owner.name}.`,
        },
        card: false,
      };
    }
    return { refusal: null, card: entry?.rule !== "allow" };
  }

  /**
   * Tasks ("ärenden"): may this bot make `recipient` responsible for, or the checker of, a task? Same rules as
   * ask_bot and hand_off (S-03): own bots always; a colleague's bot only when its owner lets this bot (or its
   * owner) in without a card ("Tillåt"), since a task starts work at once. The recipient must be able to work.
   */
  async taskParty(askerBotId: string, recipient: string): Promise<{ kind: "ok"; party: Party } | { kind: "refused"; code: ToolCallErrorCode; message: string }> {
    const { db } = this.app;
    const asker = await this.party(db, askerBotId);
    if (!asker) return { kind: "refused", code: "ask_failed", message: "Boten finns inte." };
    const resolved = await this.resolveRecipient(recipient, asker.bot.ownerId);
    if (resolved.kind !== "ok") return resolved;
    const target = resolved.party;
    const b = target.bot;
    if (b.archived) return { kind: "refused", code: "ask_bot_archived", message: `${b.name} är arkiverad och tar inte emot ärenden.` };
    if (target.owner.deactivatedAt) return { kind: "refused", code: "ask_bot_owner_inactive", message: `Ägaren till ${b.name} är avstängd.` };
    if (!b.modelId) return { kind: "refused", code: "ask_bot_no_model", message: `${b.name} har ingen modell vald och kan inte arbeta.` };
    if (b.ownerId !== asker.bot.ownerId) {
      const access = await this.colleagueAccess(db, asker, target, "ärenden");
      if (access.refusal) return { kind: "refused", ...access.refusal };
      if (access.card) {
        return {
          kind: "refused",
          code: "ask_not_listed",
          message:
            `Ärenden till ${b.name} (${target.owner.name}s bot) kräver att ${target.owner.name} har gett ${asker.bot.name} (eller din ägare) "Tillåt" i vem som får fråga ${b.name}. ` +
            "Använd ask_bot eller hand_off i stället, så får ägaren ett kort.",
        };
      }
    }
    return { kind: "ok", party: target };
  }

  // ------------------------------------------------------------------ hand-over (S-07)

  /**
   * hand_off: the sender does not wait. Own bots (or a colleague's bot that allows it): the task
   * is delivered to the recipient's own thread at once. Otherwise a permission card goes to the
   * recipient's owner first, as for questions.
   */
  async startHandoff(input: HandoffInput): Promise<HandoffStart> {
    const { db, config } = this.app;
    const asker = await this.party(db, input.askerBotId);
    if (!asker) return { kind: "refused", code: "ask_failed", message: "Den överlämnande boten finns inte.", exchangeId: null };
    let files;
    try {
      files = await checkHandoffFiles(config.dataDir, asker.owner.id, input.files);
    } catch (err) {
      if (err instanceof HandoffFileError) {
        return { kind: "refused", code: "handoff_bad_file", message: `${err.message} Inget lämnades över.`, exchangeId: null };
      }
      throw err;
    }
    const resolved = await this.resolveRecipient(input.recipient, asker.bot.ownerId);
    if (resolved.kind !== "ok") return { ...resolved, exchangeId: null };
    const target = resolved.party;
    const tooBig = await handoffRoomProblem(
      config.dataDir,
      target.owner.id,
      config.workspace.maxTotalBytes,
      files.reduce((n, f) => n + f.size, 0),
    );
    if (tooBig) return { kind: "refused", code: "workspace_full", message: `${tooBig} Inget lämnades över.`, exchangeId: null };
    const chain = [...(input.askerExchange?.chain ?? []), asker.bot.id];
    const { status, refusal, depth, crossOwner } = await this.admit(db, asker, target, chain, "handoff");

    const id = randomUUID();
    if (!refusal) await stageHandoffFiles(config.dataDir, id, files);
    const now = new Date();
    const [row] = await db
      .insert(exchanges)
      .values({
        id,
        kind: "handoff",
        askerBotId: asker.bot.id,
        askerOwnerId: asker.owner.id,
        askerRunId: input.askerRunId,
        askerToolCallId: input.askerToolCallId,
        targetBotId: target.bot.id,
        targetOwnerId: target.owner.id,
        question: input.summary,
        context: null,
        remaining: input.remaining,
        files: files.map((f) => `${handoffFolder(id)}/${f.name}`),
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
    await this.logCreated(ex, asker, target);
    if (refusal) {
      await this.logFinished(ex);
      await this.publish(ex);
      return { kind: "refused", code: refusal.code, message: refusal.message, exchangeId: ex.id };
    }
    await this.publish(ex);
    const fileNote = files.length ? ` ${files.length} fil${files.length === 1 ? "" : "er"} följer med.` : "";
    if (status === "awaiting_permission") {
      return {
        kind: "started",
        exchangeId: ex.id,
        message:
          `Överlämningen till ${target.bot.name} (${target.owner.name}s bot) väntar på att ${target.owner.name} godkänner den.${fileNote} ` +
          "Du behöver inte vänta: kvittensen visas i tråden. Fortsätt inte själv med uppgiften.",
      };
    }
    await this.deliverHandoff(ex);
    return {
      kind: "started",
      exchangeId: ex.id,
      message:
        `Uppgiften är överlämnad till ${target.bot.name}${crossOwner ? ` (${target.owner.name}s bot)` : ""}.${fileNote} ` +
        "Kvittensen visas i tråden. Fortsätt inte själv med uppgiften.",
    };
  }

  /**
   * Puts an admitted hand-over in the recipient's own thread as a row of its own (kind
   * "handoff") and queues a run for it; it starts at once if the thread is free.
   */
  private async deliverHandoff(ex: ExchangeRow): Promise<void> {
    const { db, config } = this.app;
    const target = await this.party(db, ex.targetBotId);
    if (!target) {
      await discardHandoffFiles(config.dataDir, ex.id);
      await this.close(ex, "failed", { code: "ask_failed", message: "Boten som skulle ta emot överlämningen finns inte längre." });
      return;
    }
    // Time may have passed (a permission card): the recipient must still be able to work.
    const blocked = await this.blockedTarget(db, target);
    if (blocked && (target.bot.archived || !target.bot.modelId || target.owner.deactivatedAt)) {
      await discardHandoffFiles(config.dataDir, ex.id);
      await this.close(ex, "refused", blocked);
      return;
    }
    const asker = await this.party(db, ex.askerBotId);
    const filesProblem = await deliverHandoffFiles(config.dataDir, ex.id, target.owner.id, config.workspace.maxTotalBytes);
    const threadId = await privateThreadId(db, target.bot.id);
    const sender = asker ? `${asker.bot.name} (${asker.owner.name}s bot)` : "En annan bot";
    const text = [
      `Överlämning från ${sender}`,
      `Sammanfattning: ${ex.question}`,
      ...(ex.remaining ? [`Återstår: ${ex.remaining}`] : []),
      ...(ex.files.length && !filesProblem ? [`Filer: ${ex.files.join(", ")}`] : []),
      ...(filesProblem ? [`Filerna (${ex.files.join(", ")}) kunde inte lämnas över: ${filesProblem}`] : []),
    ].join("\n");
    const delivered = await db.transaction(async (tx) => {
      const [locked] = await tx.select().from(exchanges).where(eq(exchanges.id, ex.id)).for("update");
      if (!locked || locked.status !== "running" || locked.threadId) return null;
      const message = await insertMessageRow(tx, {
        threadId,
        senderType: "bot",
        senderBotId: ex.askerBotId,
        text,
        kind: "handoff",
        exchangeId: ex.id,
      });
      await tx.insert(runQueue).values({
        botId: target.bot.id,
        threadId,
        trigger: "handoff",
        messageId: message.id,
        exchangeId: ex.id,
      });
      const [updated] = await tx.update(exchanges).set({ threadId, updatedAt: new Date() }).where(eq(exchanges.id, ex.id)).returning();
      return { message, updated: updated! };
    });
    if (!delivered) return;
    publishMessageCreated(this.app, target.bot, delivered.message);
    await this.publish(delivered.updated);
    await this.app.engine.drain(threadId);
  }

  /** A queued hand-over that can never start (the recipient was archived or lost its model). */
  async cancelUndelivered(exchangeId: string, reason: "archived" | "no_model" | string): Promise<void> {
    const ex = await this.find(exchangeId);
    if (!ex || ex.status !== "running") return;
    const [target] = await this.app.db.select({ name: bots.name }).from(bots).where(eq(bots.id, ex.targetBotId));
    const name = target?.name ?? "Boten";
    await this.close(
      ex,
      "refused",
      reason === "no_model"
        ? { code: "ask_bot_no_model", message: `${name} har ingen modell vald och kan inte ta överlämningen.` }
        : reason === "owner_inactive"
          ? { code: "ask_bot_owner_inactive", message: `Ägaren till ${name} stängdes av innan överlämningen hann starta.` }
          : reason === "transferred"
            ? { code: "ask_bot_transferred", message: transferredMessage(name) }
            : { code: "ask_bot_archived", message: `${name} arkiverades innan överlämningen hann starta.` },
    );
  }

  /** handoff_accept: the recipient takes the task. */
  async acceptHandoff(exchangeId: string, runId: string): Promise<ExchangeRow | null> {
    const now = new Date();
    const [row] = await this.app.db
      .update(exchanges)
      .set({ status: "accepted", updatedAt: now })
      .where(and(eq(exchanges.id, exchangeId), eq(exchanges.kind, "handoff"), eq(exchanges.targetRunId, runId), eq(exchanges.status, "running")))
      .returning();
    if (!row) return null;
    await this.logAnswered(row, "accepted");
    await this.publish(row);
    return row;
  }

  /** handoff_decline: the recipient will not take it; the reason goes back to the sender's owner. */
  async declineHandoff(exchangeId: string, runId: string, reason: string): Promise<ExchangeRow | null> {
    const ex = await this.find(exchangeId);
    if (!ex || ex.kind !== "handoff" || ex.targetRunId !== runId || !["running", "accepted"].includes(ex.status)) return null;
    const [target] = await this.app.db.select({ name: bots.name }).from(bots).where(eq(bots.id, ex.targetBotId));
    const row = await this.close(
      ex,
      "declined",
      { code: "handoff_declined", message: `${target?.name ?? "Boten"} avböjde överlämningen.` },
      { declineReason: reason },
    );
    if (row) await this.logAnswered(row, "declined");
    return row;
  }

  private async logAnswered(ex: ExchangeRow, answer: "accepted" | "declined"): Promise<void> {
    for (const [botId, ownerId, direction] of [
      [ex.askerBotId, ex.askerOwnerId, "outgoing"],
      [ex.targetBotId, ex.targetOwnerId, "incoming"],
    ] as const) {
      await logActivity(this.app.db, {
        actorType: "bot",
        actorId: ex.targetBotId,
        type: "exchange.handoff_answered",
        objectType: "exchange",
        objectId: ex.id,
        botId,
        ownerId,
        payload: { exchangeId: ex.id, kind: "handoff", answer, direction, askerBotId: ex.askerBotId, targetBotId: ex.targetBotId },
      });
    }
  }

  private async logCreated(ex: ExchangeRow, asker: Party, target: Party): Promise<void> {
    for (const side of [asker, target]) {
      await logActivity(this.app.db, {
        actorType: "bot",
        actorId: asker.bot.id,
        type: "exchange.created",
        objectType: "exchange",
        objectId: ex.id,
        botId: side.bot.id,
        ownerId: side.owner.id,
        payload: {
          exchangeId: ex.id,
          kind: ex.kind,
          askerBotId: asker.bot.id,
          targetBotId: target.bot.id,
          direction: side === asker ? "outgoing" : "incoming",
          status: ex.status,
          depth: ex.depth,
          crossOwner: ex.crossOwner,
          ...(ex.files.length ? { files: ex.files.length } : {}),
          ...(ex.errorCode ? { errorCode: ex.errorCode } : {}),
        },
      });
    }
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
    this.app.realtime.hideExchange(created.threadId, created.targetRunId, created.id);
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
        kind: ex.kind,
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
          await this.finish(
            ex,
            "failed",
            { code: "ask_failed", message: !ex.crossOwner && run.error === RELAY_EDIT_FAILURE
              ? RELAY_EDIT_FAILURE : `${name} kunde inte svara: uppdraget misslyckades.` },
            { costUsd: run.costUsd },
          );
        } else if (run.stopKind === "owner_deactivated") {
          await this.finish(ex, "stopped", { code: "ask_bot_owner_inactive", message: OWNER_INACTIVE_MESSAGE }, { costUsd: run.costUsd });
        } else if (run.stopKind === "transferred") {
          await this.finish(ex, "stopped", { code: "ask_bot_transferred", message: transferredMessage(name) }, { costUsd: run.costUsd });
        } else {
          await this.finish(
            ex,
            "stopped",
            { code: "ask_failed", message: `${name}s uppdrag stoppades innan det hann svara.` },
            { costUsd: run.costUsd },
          );
        }
      }
    }
    if (run.trigger === "handoff" && run.exchangeId) await this.handoffRunEnded(run, end.status);
    await this.cancelForAsker(run.id);
  }

  /** A hand-over's run ended: done (also when it never said accept or decline), failed or stopped. */
  private async handoffRunEnded(run: RunRow, status: "completed" | "failed" | "stopped"): Promise<void> {
    const ex = await this.find(run.exchangeId!);
    if (!ex) return;
    if (ex.status !== "running" && ex.status !== "accepted") {
      // Declined earlier in the run: keep the status, book the run's full cost.
      const [row] = await this.app.db
        .update(exchanges)
        .set({ costUsd: run.costUsd, updatedAt: new Date() })
        .where(eq(exchanges.id, ex.id))
        .returning();
      if (row) await this.publish(row);
      return;
    }
    const [target] = await this.app.db.select({ name: bots.name }).from(bots).where(eq(bots.id, ex.targetBotId));
    const name = target?.name ?? "Boten";
    if (status === "completed") await this.close(ex, "completed", null, { costUsd: run.costUsd });
    else if (run.stopKind === "owner_deactivated") {
      await this.close(ex, "stopped", { code: "ask_bot_owner_inactive", message: OWNER_INACTIVE_MESSAGE }, { costUsd: run.costUsd });
    } else if (run.stopKind === "transferred") {
      await this.close(ex, "stopped", { code: "ask_bot_transferred", message: transferredMessage(name) }, { costUsd: run.costUsd });
    } else if (status === "failed") {
      await this.close(ex, "failed", { code: "ask_failed", message:
        !ex.crossOwner && run.error === RELAY_EDIT_FAILURE ? RELAY_EDIT_FAILURE :
          run.error?.startsWith(BLOCKED_NEWS) ? run.error : `${name}s uppdrag med överlämningen misslyckades.` }, { costUsd: run.costUsd });
    } else {
      await this.close(ex, "stopped", { code: "ask_failed", message: `${name}s uppdrag med överlämningen stoppades.` }, { costUsd: run.costUsd });
    }
  }

  /** The asker's run ended (stopped, failed, emergency stop …): its open questions end too. */
  private async cancelForAsker(askerRunId: string): Promise<void> {
    const open = await this.app.db
      .select()
      .from(exchanges)
      .where(and(eq(exchanges.askerRunId, askerRunId), eq(exchanges.kind, "ask"), inArray(exchanges.status, OPEN_EXCHANGE_STATUSES)));
    for (const ex of open) {
      const closed = await this.close(ex, "cancelled", {
        code: "ask_failed",
        message: "Den frågande botens uppdrag avslutades innan svaret kom.",
      });
      if (closed?.targetRunId) await this.app.engine.stop(closed.targetRunId, "user");
    }
  }

  /**
   * M7: the person was deactivated. Questions and hand-overs waiting for their permission close at once
   * (status "cancelled", code ask_bot_owner_inactive) instead of waiting for the deadline, and the asking bot
   * continues with that result. Their bots' running answers are stopped by the engine (runEnded above).
   */
  async closeForInactiveOwner(userId: string): Promise<number> {
    const open = await this.app.db
      .select()
      .from(exchanges)
      .where(and(eq(exchanges.targetOwnerId, userId), eq(exchanges.status, "awaiting_permission")));
    let n = 0;
    for (const ex of open) {
      const closed = await this.close(ex, "cancelled", { code: "ask_bot_owner_inactive", message: OWNER_INACTIVE_MESSAGE });
      if (!closed) continue;
      n++;
      if (closed.kind === "handoff") await discardHandoffFiles(this.app.config.dataDir, closed.id);
      this.wakeAsker(closed);
    }
    return n;
  }

  /**
   * M8 step A: a bot moves to a new owner: every open question and hand-over it takes part in (asking or asked,
   * waiting for permission or running) closes as cancelled, truthfully, and its asker continues with that result.
   * What it was asked under the old owner is never carried out with the new owner's tools. Returns how many.
   */
  async closeForTransferredBot(botId: string): Promise<number> {
    const open = await this.app.db
      .select()
      .from(exchanges)
      .where(and(or(eq(exchanges.targetBotId, botId), eq(exchanges.askerBotId, botId)), inArray(exchanges.status, OPEN_EXCHANGE_STATUSES)));
    let n = 0;
    for (const ex of open) {
      const [moved] = await this.app.db.select({ name: bots.name }).from(bots).where(eq(bots.id, botId));
      const closed = await this.close(ex, "cancelled", { code: "ask_bot_transferred", message: transferredMessage(moved?.name ?? "Boten") });
      if (!closed) continue;
      n++;
      if (closed.kind === "handoff") await discardHandoffFiles(this.app.config.dataDir, closed.id);
      if (closed.targetRunId) await this.app.engine.stop(closed.targetRunId, "user");
      this.wakeAsker(closed);
    }
    return n;
  }

  /** M8 step A: after a move, the bot's side of its finished questions and hand-overs belongs to its new owner. */
  async reassignOwner(tx: DbOrTx, botId: string, toUserId: string): Promise<void> {
    await tx.update(exchanges).set({ askerOwnerId: toUserId }).where(eq(exchanges.askerBotId, botId));
    await tx.update(exchanges).set({ targetOwnerId: toUserId }).where(eq(exchanges.targetBotId, botId));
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
      .where(
        and(
          // A delivered hand-over waits in the recipient's queue as long as needed; only its permission card expires.
          or(eq(exchanges.kind, "ask"), eq(exchanges.status, "awaiting_permission")),
          inArray(exchanges.status, OPEN_EXCHANGE_STATUSES),
          lt(exchanges.expiresAt, new Date()),
        ),
      );
    for (const ex of due) {
      const [target] = await this.app.db.select({ name: bots.name }).from(bots).where(eq(bots.id, ex.targetBotId));
      const h = hours(this.app.config.approvalTtlMs);
      const closed = await this.close(ex, "expired", {
        code: "ask_expired",
        message:
          ex.kind === "handoff"
            ? `Ägaren till ${target?.name ?? "boten"} tog inte ställning till överlämningen inom ${h} timmar.`
            : ex.status === "awaiting_permission"
              ? `Inget svar kom: ägaren till ${target?.name ?? "boten"} tog inte ställning till frågan inom ${h} timmar.`
              : `Inget svar kom från ${target?.name ?? "boten"} inom ${h} timmar.`,
      });
      if (!closed) continue;
      if (closed.kind === "handoff") await discardHandoffFiles(this.app.config.dataDir, closed.id);
      if (closed.targetRunId) await this.app.engine.stop(closed.targetRunId, "user");
      this.wakeAsker(closed);
    }
  }

  /** Boot: hide open exchange threads from DM events, start recipients that never started. */
  async recover(): Promise<void> {
    const all = await this.app.db.select().from(exchanges).where(inArray(exchanges.status, OPEN_EXCHANGE_STATUSES));
    // A hand-over admitted but not yet in the recipient's thread (the hub stopped in between).
    for (const ex of all) if (ex.kind === "handoff" && ex.status === "running" && !ex.threadId) await this.deliverHandoff(ex);
    const open = all.filter((ex) => ex.kind === "ask");
    for (const ex of open) this.app.realtime.hideExchange(ex.threadId, ex.targetRunId, ex.id);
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
    const handoff = ex.kind === "handoff";
    if (ex.status !== "awaiting_permission") throw conflict(handoff ? "Överlämningen är redan avgjord." : "Frågan är redan avgjord.");

    const now = new Date();
    const deny = req.decision === "deny";
    const reason = deny ? req.reason?.trim() || null : null;
    const [updated] = await db
      .update(exchanges)
      .set({
        status: deny ? "declined" : "running",
        declineReason: reason,
        errorCode: deny ? "ask_declined" : null,
        statusMessage: deny ? `${user.name} sa nej till ${handoff ? "överlämningen" : "frågan"}.` : null,
        permissionDecidedBy: user.id,
        permissionDecidedAt: now,
        finishedAt: deny ? now : null,
        updatedAt: now,
      })
      .where(and(eq(exchanges.id, id), eq(exchanges.status, "awaiting_permission")))
      .returning();
    if (!updated) throw conflict(handoff ? "Överlämningen är redan avgjord." : "Frågan är redan avgjord.");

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
        payload: { exchangeId: id, kind: updated.kind, decision: req.decision },
      });
    }
    await this.publish(updated);
    if (handoff) {
      if (deny) {
        await this.logFinished(updated);
        await discardHandoffFiles(this.app.config.dataDir, updated.id);
      } else {
        await this.deliverHandoff(updated);
      }
    } else if (deny) {
      await this.logFinished(updated);
      await this.mirrorToTarget(updated);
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
      ex.kind === "handoff"
        ? // The recipient's own thread: only the hand-over row and what its run wrote.
          db
            .select()
            .from(messages)
            .where(or(eq(messages.exchangeId, ex.id), ex.targetRunId ? eq(messages.runId, ex.targetRunId) : undefined))
            .orderBy(asc(messages.createdAt), asc(messages.id))
        : ex.threadId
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
        toolCalls: callRows.map((c) => toToolCall(c)),
        approvals: approvalRows.map(toApproval),
      },
    };
  }

  /** GET /bots/:id/exchanges (the bot's owner). */
  async listForBot(user: UserRow, bot: BotRow, q: { direction?: "incoming" | "outgoing"; kind?: "ask" | "handoff"; limit: number; before?: string }) {
    const side: SQL =
      q.direction === "incoming"
        ? eq(exchanges.targetBotId, bot.id)
        : q.direction === "outgoing"
          ? eq(exchanges.askerBotId, bot.id)
          : or(eq(exchanges.targetBotId, bot.id), eq(exchanges.askerBotId, bot.id))!;
    const rows = await this.app.db
      .select()
      .from(exchanges)
      .where(and(side, q.kind ? eq(exchanges.kind, q.kind) : undefined, q.before ? lt(exchanges.createdAt, new Date(q.before)) : undefined))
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
    const live = liveRunIds.length ? await db.select({ id: runs.id, costUsd: runs.costUsd }).from(runs).where(inArray(runs.id, liveRunIds)) : [];
    const liveCost = new Map(live.map((r) => [r.id, r.costUsd]));
    const edits = await publishedEdits(db, rows);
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
        remaining: r.remaining,
        files: r.files,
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
        handoffDelivery: r.kind !== "handoff" || !r.threadId ? null : r.targetRunId ? "started" : "queued",
        publishedEdit: full && r.targetRunId ? edits.get(r.targetRunId) : undefined,
      };
    });
  }

  // ------------------------------------------------------------------ inbox (N-03)

  async inbox(user: UserRow): Promise<InboxItem[]> {
    const { db } = this.app;
    const [approvalRows, askRows, connRows, decisions] = await Promise.all([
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
      // The card in the owner's chat is authoritative. Bell notifications can be
      // read, disabled or retained long after the case was decided.
      db
        .select({
          botId: reportCases.botId,
          messageId: messages.id,
          createdAt: messages.createdAt,
          text: messages.text,
          decision: messages.reportDecision,
        })
        .from(reportCases)
        .innerJoin(bots, and(eq(bots.id, reportCases.botId), eq(bots.ownerId, user.id), eq(bots.archived, false)))
        .innerJoin(runs, and(eq(runs.id, reportCases.runId), eq(runs.botId, bots.id), eq(runs.routineId, reportCases.routineId)))
        .innerJoin(messages, and(
          eq(messages.id, reportCases.messageId), eq(messages.runId, runs.id), eq(messages.threadId, runs.threadId),
          eq(messages.senderBotId, bots.id), eq(messages.senderType, "bot"),
          eq(messages.status, "complete"), eq(messages.superseded, false),
        ))
        .where(and(
          eq(reportCases.ownerId, user.id),
          inArray(reportCases.phase, ["waiting", "social_waiting", "photo_waiting"]),
          isNotNull(messages.reportDecision),
        ))
        .orderBy(asc(messages.createdAt), asc(messages.id)),
    ]);
    // Who asked (cards in an exchange) and which group (cards in a group chat).
    const exIds = [...new Set(approvalRows.map((a) => a.exchangeId).filter((id): id is string => !!id))];
    const groupIds = [...new Set(approvalRows.map((a) => a.groupId).filter((id): id is string => !!id))];
    const [exRows, groupRows] = await Promise.all([
      exIds.length ? db.select().from(exchanges).where(inArray(exchanges.id, exIds)) : Promise.resolve([]),
      groupIds.length ? db.select({ id: groups.id, name: groups.name }).from(groups).where(inArray(groups.id, groupIds)) : Promise.resolve([]),
    ]);
    const nameIds = [...new Set(exRows.flatMap((e) => [e.askerBotId, e.askerOwnerId]))];
    const [botNames, userNames] = nameIds.length
      ? await Promise.all([
          db.select({ id: bots.id, name: bots.name }).from(bots).where(inArray(bots.id, nameIds)),
          db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, nameIds)),
        ])
      : [[], []];
    const names = new Map([...botNames, ...userNames].map((r) => [r.id, r.name]));
    const askers = new Map(
      exRows.map((e) => [
        e.id,
        {
          botId: e.askerBotId,
          botName: names.get(e.askerBotId) ?? "okänd bot",
          ownerId: e.askerOwnerId,
          ownerName: names.get(e.askerOwnerId) ?? "okänd",
        },
      ]),
    );
    const groupById = new Map(groupRows.map((g) => [g.id, g]));
    const items: InboxItem[] = approvalRows.map((a) => ({
      kind: "approval",
      approval: toApproval(a),
      asker: (a.exchangeId && askers.get(a.exchangeId)) || null,
      group: (a.groupId && groupById.get(a.groupId)) || null,
      substituteFor: null,
    }));
    for (const { createdAt, decision, ...card } of decisions) {
      if (decision && !decision.selected) items.push({ kind: "report_decision", ...card, createdAt: iso(createdAt), decision });
    }
    // M8 step A (G-04): colleagues' cards you may decide as their substitute, marked with whose they are.
    items.push(...(await this.app.substitutes.inboxItems(user)));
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
    items.push(...(await this.app.routines.inboxItems(user)));
    items.push(...(await this.app.connectorTriggers.inboxItems(user)));
    items.push(...(await this.app.suggestions.inboxItems(user)));
    items.push(...(await this.app.browserLogins.inboxItems(user)));
    items.push(...(await this.app.improvements.inboxItems(user)));
    items.push(...(await this.app.slack.inboxItems(user)));
    for (const post of await this.app.board.reviewInbox(user)) items.push({ kind: "task_review", post });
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
      // M7: a deactivated person's bots take no questions, so they are not in the directory.
      .where(and(eq(bots.archived, false), isNull(users.deactivatedAt)))
      .orderBy(asc(users.name), asc(bots.name));
    const others = rows.filter((r) => r.id !== bot.id);
    const own = others.filter((r) => r.ownerId === bot.ownerId);
    const colleagues = others.filter((r) => r.ownerId !== bot.ownerId);
    const line = (r: (typeof rows)[number]) =>
      `- ${directoryName(r)} – ägare ${safeName(r.ownerName)}${r.area ? ` – område: ${clip(r.area.replace(/\s+/g, " "), 140)}` : ""} [id: ${r.id}]`;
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

  /**
   * S-08 (milestone 8 step B): bots whose area covers a DM task much better than this bot's own (at most two),
   * from the same public directory (not archived, owner active). Deterministic; no model call.
   */
  async areaHints(bot: BotRow, task: string): Promise<AreaHint[]> {
    if (!bot.area?.trim() || !task.trim()) return [];
    const rows = await this.app.db
      .select({ id: bots.id, name: bots.name, label: bots.label, area: bots.area, ownerId: bots.ownerId, ownerName: users.name })
      .from(bots)
      .innerJoin(users, eq(users.id, bots.ownerId))
      .where(and(eq(bots.archived, false), isNull(users.deactivatedAt)));
    return areaHints(bot, task, rows);
  }

  // ------------------------------------------------------------------ helpers

  private async resolveRecipient(raw: string, askerOwnerId: string): Promise<{ kind: "ok"; party: Party } | { kind: "refused"; code: ToolCallErrorCode; message: string }> {
    const { db } = this.app;
    const wanted = raw.trim();
    const all = await db.select({ bot: bots, owner: users }).from(bots).innerJoin(users, eq(users.id, bots.ownerId));
    const byId = all.find((r) => r.bot.id === wanted);
    if (byId) return { kind: "ok", party: byId };
    // The directory prints "Name (label)" while the tool also accepts "Name (owner)".
    // Preserve explicit owners. A shorthand alone must never route work to a different owner.
    const qualified = wanted.match(/^(.*?)\s*\(([^()]+)\)$/u);
    const name = (qualified?.[1] ?? wanted).toLocaleLowerCase("sv");
    const suffix = qualified?.[2]?.trim().toLocaleLowerCase("sv");
    let hits = all.filter(({ bot, owner }) =>
      (bot.name.toLocaleLowerCase("sv") === name && (!suffix || owner.name.toLocaleLowerCase("sv") === suffix)) ||
      (bot.ownerId === askerOwnerId && !bot.archived && !owner.deactivatedAt && ownRecipient(bot, wanted)));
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
    // M7: a deactivated person's bots take no new work.
    if (target.owner.deactivatedAt) {
      return { code: "ask_bot_owner_inactive", message: `Ägaren till ${b.name} är avstängd, så boten tar inte emot frågor.` };
    }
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
    extra: { answer?: string; costUsd?: number; declineReason?: string } = {},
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
        ...(extra.declineReason !== undefined ? { declineReason: extra.declineReason } : {}),
        errorCode: refusal?.code ?? null,
        statusMessage: status === "completed" && ex.kind === "handoff" && !ex.crossOwner
          ? ex.statusMessage : refusal?.message ?? null,
        ...(costUsd !== undefined ? { costUsd } : {}),
        finishedAt: now,
        updatedAt: now,
      })
      .where(and(eq(exchanges.id, ex.id), inArray(exchanges.status, OPEN_EXCHANGE_STATUSES)))
      .returning();
    if (!row) return null;
    await this.logFinished(row);
    await this.publish(row);
    await this.mirrorToTarget(row);
    return row;
  }

  /**
   * An ended question (answered, declined by the owner, failed) gets a row of its own in the asked bot's
   * thread with its owner (kind "bot_question"): the owner sees it there, and the bot's next run in that
   * thread has it in its history as a short line (data, like a hand-over). The recipient's owner sees the
   * whole question anyway (GET /exchanges/:id), so nothing of the asker's owner's thread is shown.
   */
  private async mirrorToTarget(ex: ExchangeRow): Promise<void> {
    if (ex.kind !== "ask" || !MIRRORED_STATUSES.includes(ex.status)) return;
    try {
      const { db } = this.app;
      const [target, asker] = await Promise.all([this.party(db, ex.targetBotId), this.party(db, ex.askerBotId)]);
      if (!target) return;
      const askerName = !asker
        ? "En annan bot"
        : asker.owner.id === target.owner.id
          ? safeName(asker.bot.name)
          : `${safeName(asker.bot.name)} (${safeName(asker.owner.name)}s bot)`;
      const row = await insertMessageRow(db, {
        threadId: await privateThreadId(db, target.bot.id),
        senderType: "bot",
        senderBotId: ex.askerBotId,
        text: mirrorLine(ex, askerName),
        kind: "bot_question",
        exchangeId: ex.id,
      });
      publishMessageCreated(this.app, target.bot, row);
    } catch (err) {
      console.error("bot_question row failed", err);
    }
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
    // The sender of a hand-over never waits, so it is never woken (no loops).
    if (ex.kind === "ask" && ex.askerRunId) this.app.engine.resume(ex.askerRunId, ex.askerBotId);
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
          kind: ex.kind,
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

  /** exchange.updated to both owners, each with their own view; the recipient's status follows. */
  async publish(ex: ExchangeRow): Promise<void> {
    // A permission card for the recipient's owner opened or closed: "Behöver dig" follows it.
    await setBotStatus(this.app, ex.targetBotId, "working");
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

/** Ended questions that get a row in the asked bot's own thread (and are found by search_conversations). */
export const MIRRORED_STATUSES: ExchangeStatus[] = ["answered", "declined", "failed"];
export const RELAY_EDIT_FAILURE = "Facebookändringen kunde inte bekräftas i Relay.";

const flat = (s: string) => s.replace(/\s+/g, " ").trim();

/** The bot_question row's text: the short line the asked bot's history shows. */
export function mirrorLine(ex: Pick<ExchangeRow, "question" | "answer" | "status">, askerName: string): string {
  const asked = `${askerName} frågade dig: ${clip(flat(ex.question), 300)}`;
  if (ex.status === "answered") return `${asked}\nDu svarade: ${clip(flat(ex.answer ?? ""), 500)}`;
  if (ex.status === "declined") return `${asked}\nDin ägare sa nej till att du svarar.`;
  return `${asked}\nDu kunde inte svara: uppdraget misslyckades.`;
}

/** M7: what the asking bot is told when the recipient's owner was deactivated. */
export const OWNER_INACTIVE_MESSAGE = "Ägaren är avstängd och kan inte svara.";

/** M8 step A: why an exchange closed when a bot in it moved to a new owner. */
export function transferredMessage(botName: string): string {
  return `${botName} fick en ny ägare, så frågan eller överlämningen avslutades. Det som redan gjorts ångras inte.`;
}
