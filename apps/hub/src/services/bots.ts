import type { Avatar, Bot, BotStatus, CreateBotRequest, ModelPurpose, UpdateBotRequest } from "@redaktionen/shared";
import { ACCESSORY_COLORS, watchRoles } from "@redaktionen/shared";
import { and, count, eq, inArray, ne, sql } from "drizzle-orm";
import { connectorsNeedingAuth } from "../connectors/queries.js";
import type { AppContext } from "../context.js";
import type { DbOrTx } from "../db/client.js";
import { bots, botSections, events, messages, models, providers, runQueue, runs, threadParticipants, threadReads, threads, users } from "../db/schema.js";
import { AppError, conflict, forbidden, notFound } from "../lib/errors.js";
import { recordCreatedInstructions, setInstructions } from "../improvement/instructions.js";
import { logActivity } from "./activity.js";
import { type BotRow, toBot, toBotPublic, type UserRow } from "./serialize.js";
import { getSettings } from "./settings.js";

export const DEFAULT_BOT_NAME = "Redaktören";

const PALETTE = ["#2563eb", "#16a34a", "#db2777", "#ea580c", "#7c3aed", "#0891b2", "#ca8a04", "#dc2626"];

export function defaultAvatar(name: string, color?: string): Avatar {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0;
  return {
    kind: "initial",
    initial: name.trim().charAt(0).toUpperCase() || "?",
    color: color ?? PALETTE[hash % PALETTE.length]!,
  };
}

/**
 * The colour for a new bot of `ownerId` when none was chosen: the first palette colour none of the
 * owner's other active bots uses, else the least used one (the first of those in palette order).
 * Called in the creating transaction after the owner's row is locked, so two bots created at once
 * do not both take the same free colour.
 */
export async function freeAvatarColor(db: DbOrTx, ownerId: string): Promise<string> {
  const rows = await db
    .select({ avatar: bots.avatar })
    .from(bots)
    .where(and(eq(bots.ownerId, ownerId), eq(bots.archived, false)));
  const used = new Map<string, number>();
  for (const r of rows) {
    const c = (r.avatar as Avatar | null)?.color?.toLowerCase();
    if (c) used.set(c, (used.get(c) ?? 0) + 1);
  }
  let best = PALETTE[0]!;
  let bestN = Infinity;
  for (const c of PALETTE) {
    const n = used.get(c) ?? 0;
    if (n < bestN) {
      best = c;
      bestN = n;
    }
  }
  return best;
}

/** Runs plus tool-free front-page reviews on today's Stockholm calendar day. */
export async function spentTodayUsd(db: DbOrTx, botId: string): Promise<number> {
  const [row] = await db
    .select({ total: sql<string>`coalesce(sum(${runs.costUsd}), 0)` })
    .from(runs)
    .where(
      and(
        eq(runs.botId, botId),
        sql`${runs.createdAt} >= (date_trunc('day', now() at time zone 'Europe/Stockholm') at time zone 'Europe/Stockholm')`,
      ),
    );
  const [reviews] = await db.select({
    total:sql<string>`coalesce(sum((${events.payload}->>'costUsd')::numeric), 0)`,
  }).from(events).where(and(eq(events.botId,botId),eq(events.type,"notisen.desk.review"),
    sql`${events.createdAt} >= (date_trunc('day', now() at time zone 'Europe/Stockholm') at time zone 'Europe/Stockholm')`));
  return Number(row?.total ?? 0) + Number(reviews?.total ?? 0);
}

export async function privateThreadId(db: DbOrTx, botId: string): Promise<string> {
  const [row] = await db
    .select({ id: threads.id })
    .from(threadParticipants)
    .innerJoin(threads, eq(threads.id, threadParticipants.threadId))
    .where(and(eq(threadParticipants.botId, botId), eq(threads.type, "private")))
    .limit(1);
  if (!row) throw new AppError(500, "internal_error", "Botens tråd saknas.");
  return row.id;
}

/** Bot and system messages after the user's read marker (all of them if never read). */
export async function unreadCount(db: DbOrTx, threadId: string, userId: string): Promise<number> {
  return (await threadCounts(db, threadId, userId, false)).n;
}

async function threadCounts(db: DbOrTx, threadId: string, userId: string, privateChat: boolean) {
  const [row] = await db
    .select({
      n: count(),
      // Only count committed owner DMs. A decision already has its own reserved
      // run id and status. A null run id on a message alone can also mean blocked.
      queued: privateChat ? sql<number>`(select count(*)::int from ${runQueue} q
        where q.thread_id = ${threadId} and q.status = 'waiting' and q.trigger = 'message' and q.run_id is null)`
        : sql<number>`0`,
    })
    .from(messages)
    .where(
      and(
        eq(messages.threadId, threadId),
        inArray(messages.senderType, ["bot", "system"]),
        ne(messages.kind, "ack"),
        sql`${messages.createdAt} > coalesce((select ${threadReads.lastReadAt} from ${threadReads}
          where ${threadReads.threadId} = ${threadId} and ${threadReads.userId} = ${userId}), '-infinity')`,
      ),
    );
  return row ?? { n: 0, queued: 0 };
}

/** Marks everything in the thread up to now as read by the user. */
export async function markThreadRead(db: DbOrTx, threadId: string, userId: string): Promise<void> {
  await db
    .insert(threadReads)
    .values({ threadId, userId, lastReadAt: sql`now()` })
    .onConflictDoUpdate({
      target: [threadReads.threadId, threadReads.userId],
      set: { lastReadAt: sql`greatest(${threadReads.lastReadAt}, now())` },
    });
}

/** The owner's view of a bot (unreadCount is the owner's). */
export async function toBotView(db: DbOrTx, bot: BotRow): Promise<Bot> {
  const threadId = await privateThreadId(db, bot.id);
  const [spent, counts, needingAuth] = await Promise.all([
    spentTodayUsd(db, bot.id),
    threadCounts(db, threadId, bot.ownerId, true),
    connectorsNeedingAuth(db, bot.id, bot.ownerId),
  ]);
  return {
    ...toBot(bot, { threadId, spentTodayUsd: spent, unreadCount: counts.n, connectorsNeedingAuth: needingAuth }),
    queuedMessages: counts.queued,
  };
}

export async function findBot(db: DbOrTx, botId: string): Promise<BotRow | undefined> {
  const [bot] = await db.select().from(bots).where(eq(bots.id, botId));
  return bot;
}

export async function loadBot(db: DbOrTx, botId: string): Promise<BotRow> {
  const bot = await findBot(db, botId);
  if (!bot) throw notFound("Boten");
  return bot;
}

/** Loads a bot the user owns. Colleagues get 403: the bot exists but its contents are private. */
export async function loadOwnedBot(db: DbOrTx, botId: string, user: UserRow): Promise<BotRow> {
  const bot = await loadBot(db, botId);
  if (bot.ownerId !== user.id) throw forbidden("Bara botens ägare kan se eller ändra det här.");
  return bot;
}

/** Sends the full bot to its owner and the public profile to everyone else. */
export async function publishBot(ctx: AppContext, botId: string): Promise<void> {
  const [row] = await ctx.db
    .select({ bot: bots, ownerName: users.name })
    .from(bots)
    .innerJoin(users, eq(users.id, bots.ownerId))
    .where(eq(bots.id, botId));
  if (!row) return;
  ctx.realtime.toUser(row.bot.ownerId, { type: "bot.updated", bot: await toBotView(ctx.db, row.bot) });
  ctx.realtime.toAllExcept(row.bot.ownerId, {
    type: "bot.public_updated",
    bot: toBotPublic(row.bot, row.ownerName),
  });
}

/**
 * Recomputes the bot's status from everything it has open, in every thread (DM, exchanges,
 * groups), and publishes it:
 * - `waiting` if an approval card or a colleague's question/hand-over waits for its owner;
 * - otherwise `working` if a task of it is active (queued, running, parked) or waits in the run
 *   queue (unless the bot is paused or archived);
 * - otherwise the outcome the caller reports: `error` (a task failed, with `errorMessage`),
 *   `idle` (a task completed or stopped: clears an earlier error); for `working` / `waiting`
 *   hints an earlier error is kept.
 * One bot at a time (advisory lock), so concurrent ends in different threads cannot leave a
 * stale status behind. `status` is only a hint for the fallback; the open work decides.
 */
export async function setBotStatus(ctx: AppContext, botId: string, status: BotStatus, errorMessage: string | null = null): Promise<void> {
  await ctx.db.transaction((tx) => recomputeBotStatus(tx, botId, status, errorMessage));
  await publishBot(ctx, botId);
}

/**
 * setBotStatus inside the caller's transaction (no event: the caller publishes after commit).
 * Used where the status must change in the same commit as what caused it (a run ending).
 */
export async function recomputeBotStatus(tx: DbOrTx, botId: string, status: BotStatus, errorMessage: string | null = null): Promise<void> {
  const fallback = status === "error" ? "error" : status === "idle" ? "idle" : "keep";
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`bot-status:${botId}`}, 0))`);
  // A new statement after the lock: it sees every change committed before it (and the caller's own).
  await tx.execute(sql`
      update bots b set
        status = s.status,
        error_message = case when s.status = 'error' then coalesce(${errorMessage}, b.error_message) else null end,
        updated_at = case when b.status is distinct from s.status then now() else b.updated_at end
      from (
        select case
          when exists (select 1 from approvals a where a.bot_id = ${botId} and a.status = 'pending')
            or exists (select 1 from exchanges e where e.target_bot_id = ${botId} and e.status = 'awaiting_permission')
            then 'waiting'
          when exists (select 1 from runs r where r.bot_id = ${botId} and r.status in ('queued', 'running', 'waiting_approval'))
            or (exists (select 1 from run_queue q where q.bot_id = ${botId} and q.status = 'waiting')
                and not bb.paused and not bb.archived)
            then 'working'
          when ${fallback} = 'error' then 'error'
          when ${fallback} = 'idle' then 'idle'
          when bb.status = 'error' then 'error'
          else 'idle'
        end as status
        from bots bb where bb.id = ${botId}
      ) s
      where b.id = ${botId}`);
}

/** The bot cap counts non-archived bots. */
export async function activeBotCount(db: DbOrTx, ownerId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(bots)
    .where(and(eq(bots.ownerId, ownerId), eq(bots.archived, false)));
  return row?.n ?? 0;
}

/** Validates that a model exists, is usable (enabled, on an enabled provider) and is for this use. */
export async function assertUsableModel(db: DbOrTx, modelId: string, purpose: ModelPurpose = "chat"): Promise<void> {
  const [row] = await db
    .select({ enabled: models.enabled, providerEnabled: providers.enabled, purpose: models.purpose })
    .from(models)
    .innerJoin(providers, eq(providers.id, models.providerId))
    .where(eq(models.id, modelId));
  if (!row) throw new AppError(400, "bad_request", "Modellen finns inte.");
  if (!row.enabled || !row.providerEnabled) {
    throw new AppError(400, "bad_request", "Modellen är inte aktiverad.");
  }
  if (row.purpose !== purpose) {
    throw new AppError(
      400,
      "bad_request",
      purpose === "image" ? "Modellen är ingen bildmodell." : "Modellen är en bildmodell och kan inte svara i trådar.",
    );
  }
}

/** Why a bot may not start a task now. */
/** owner_inactive (M7): the bot's owner is deactivated – the bot takes no new work. */
export type BlockReason = "emergency" | "paused" | "archived" | "owner_inactive" | "no_model" | "budget";

/** M7: is the person deactivated? */
export async function ownerInactive(db: DbOrTx, userId: string): Promise<boolean> {
  const [row] = await db.select({ deactivatedAt: users.deactivatedAt }).from(users).where(eq(users.id, userId));
  return !row || row.deactivatedAt !== null;
}

export async function botBlockReason(db: DbOrTx, bot: BotRow): Promise<BlockReason | null> {
  const settings = await getSettings(db);
  if (settings.emergencyStop) return "emergency";
  if (bot.archived) return "archived";
  if (await ownerInactive(db, bot.ownerId)) return "owner_inactive";
  if (bot.paused) return "paused";
  if (!bot.modelId) return "no_model";
  if (bot.dailyBudgetUsd !== null && (await spentTodayUsd(db, bot.id)) >= bot.dailyBudgetUsd) return "budget";
  return null;
}

/**
 * Tier models, fallbacks and locks (B-04, B-07, B-08): every model given must be usable, and a
 * bot is locked to a tier or a model, not both.
 */
export async function assertTierSettings(
  db: DbOrTx,
  input: {
    lightModelId?: string | null;
    heavyModelId?: string | null;
    lightFallbackModelId?: string | null;
    standardFallbackModelId?: string | null;
    heavyFallbackModelId?: string | null;
    lockedTier?: string | null;
    lockedModelId?: string | null;
  },
): Promise<void> {
  if (input.lockedTier && input.lockedModelId) {
    throw new AppError(400, "bad_request", "Lås boten till en nivå eller en modell, inte båda.");
  }
  for (const id of [
    input.lightModelId,
    input.heavyModelId,
    input.lightFallbackModelId,
    input.standardFallbackModelId,
    input.heavyFallbackModelId,
    input.lockedModelId,
  ]) {
    if (id) await assertUsableModel(db, id);
  }
}

/** The model for new bots: the admin's default, else the demo model, else any enabled model. */
export async function defaultModelId(db: DbOrTx): Promise<string | null> {
  const s = await getSettings(db);
  if (s.defaultModelId) return s.defaultModelId;
  const rows = await db
    .select({ id: models.id, kind: providers.kind })
    .from(models)
    .innerJoin(providers, eq(providers.id, models.providerId))
    .where(and(eq(models.enabled, true), eq(providers.enabled, true), eq(models.purpose, "chat")))
    .orderBy(models.createdAt);
  return (rows.find((r) => r.kind === "mock") ?? rows[0])?.id ?? null;
}

export function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === "23505" || e?.cause?.code === "23505";
}

export async function createBot(
  ctx: AppContext,
  owner: UserRow,
  input: CreateBotRequest,
  actor: { type: "user" | "system"; id: string | null } = { type: "user", id: owner.id },
): Promise<BotRow> {
  const settings = await getSettings(ctx.db);
  const n = await activeBotCount(ctx.db, owner.id);
  if (n >= settings.botCapPerUser) {
    throw new AppError(
      409,
      "bot_limit_reached",
      `Du har redan ${n} aktiva bots, vilket är taket (${settings.botCapPerUser}). Arkivera eller radera en bot, eller be en admin höja taket.`,
    );
  }
  const modelId = input.modelId ?? (await defaultModelId(ctx.db));
  if (modelId) await assertUsableModel(ctx.db, modelId);
  await assertTierSettings(ctx.db, input);
  const name = input.name.trim();

  try {
    const bot = await ctx.db.transaction(async (tx) => {
      let avatar: Avatar;
      if (input.avatar?.color) avatar = input.avatar as Avatar;
      else if (input.avatar?.kind === "shape" && input.avatar.accessory) {
        avatar = { ...input.avatar, color: ACCESSORY_COLORS[input.avatar.accessory] };
      } else {
        await tx.select({ id: users.id }).from(users).where(eq(users.id, owner.id)).for("update");
        const color = await freeAvatarColor(tx, owner.id);
        avatar = input.avatar ? ({ ...input.avatar, color } as Avatar) : defaultAvatar(name, color);
      }
      if (input.isPrimary) {
        await tx.update(bots).set({ isPrimary: false }).where(eq(bots.ownerId, owner.id));
      }
      const [bot] = await tx
        .insert(bots)
        .values({
          ownerId: owner.id,
          name,
          label: input.label ?? null,
          area: input.area ?? null,
          instructions: input.instructions ?? null,
          scanWatch: input.competencies?.length
            ? { ...watchRoles(input.competencies), sources: [], changesOnly: false }
            : null,
          avatar,
          modelId,
          isPrimary: input.isPrimary ?? false,
          pinned: input.pinned ?? false,
          hidden: input.hidden ?? false,
          notifications: input.notifications ?? true,
          dailyBudgetUsd: input.dailyBudgetUsd ?? null,
          lightModelId: input.lightModelId ?? null,
          heavyModelId: input.heavyModelId ?? null,
          lightFallbackModelId: input.lightFallbackModelId ?? null,
          standardFallbackModelId: input.standardFallbackModelId ?? null,
          heavyFallbackModelId: input.heavyFallbackModelId ?? null,
          useDefaultFallback: input.useDefaultFallback ?? null,
          smartMemory: input.smartMemory ?? null,
          lockedTier: input.lockedTier ?? null,
          lockedModelId: input.lockedModelId ?? null,
          selfCheck: input.selfCheck ?? "scheduled",
          toolLoading: input.toolLoading ?? "auto",
        })
        .returning();
      await recordCreatedInstructions(tx, bot!, actor.type === "user" ? actor.id : null);
      const [thread] = await tx.insert(threads).values({ type: "private" }).returning();
      await tx.insert(threadParticipants).values([
        { threadId: thread!.id, userId: owner.id },
        { threadId: thread!.id, botId: bot!.id },
      ]);
      await logActivity(tx, {
        actorType: actor.type,
        actorId: actor.id,
        type: "bot.created",
        objectType: "bot",
        objectId: bot!.id,
        botId: bot!.id,
        ownerId: owner.id,
        payload: { name, modelId },
      });
      return bot!;
    });
    if (!input.startWithoutApps && !input.competencies?.length) await ctx.connectors.turnOnConnectedFor(bot);
    await publishBot(ctx, bot.id);
    return bot;
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict(`Du har redan en bot som heter "${name}".`);
    throw err;
  }
}

/**
 * The owner changes a bot: PATCH /bots/:id, and update_bot once the owner has said yes on its card (`viaBotId` is
 * then the main bot that asked; the change is still the owner's).
 */
export async function updateBot(
  ctx: AppContext,
  user: UserRow,
  bot: BotRow,
  input: UpdateBotRequest,
  viaBotId: string | null = null,
): Promise<BotRow> {
  const { db } = ctx;
  if (input.modelId && input.modelId !== bot.modelId) await assertUsableModel(db, input.modelId);
  await assertTierSettings(db, input);
  if (input.sectionId) {
    // Only the owner's own sections.
    const [section] = await db
      .select({ id: botSections.id })
      .from(botSections)
      .where(and(eq(botSections.id, input.sectionId), eq(botSections.ownerId, bot.ownerId)));
    if (!section) throw notFound("Sektionen");
  }
  // One lock at a time: setting one clears the other.
  if (input.lockedTier) input.lockedModelId = null;
  if (input.lockedModelId) input.lockedTier = null;
  let updated: BotRow;
  try {
    updated = await db.transaction(async (tx) => {
      if (input.isPrimary) await tx.update(bots).set({ isPrimary: false }).where(eq(bots.ownerId, bot.ownerId));
      // L-06: every change of the instruction is a version (who, when; can be restored).
      const { instructions, ...rest } = input;
      if (instructions !== undefined) await setInstructions(tx, bot.id, instructions, { change: "updated", authorId: user.id });
      const [row] = await tx
        .update(bots)
        .set({ ...rest, ...(input.name ? { name: input.name.trim() } : {}), updatedAt: new Date() })
        .where(and(eq(bots.id, bot.id), eq(bots.ownerId, bot.ownerId)))
        .returning();
      if (!row) throw notFound("Boten");
      return row!;
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict(`Du har redan en bot som heter "${input.name}".`);
    throw err;
  }
  const log = (type: "bot.model_changed" | "bot.updated", payload: Record<string, unknown>) =>
    logActivity(db, {
      actorType: "user",
      actorId: user.id,
      type,
      objectType: "bot",
      objectId: bot.id,
      botId: bot.id,
      ownerId: bot.ownerId,
      payload: viaBotId ? { ...payload, viaBotId } : payload,
    });
  // Changing the model only changes which model future runs use; memory and history stay.
  if (input.modelId && input.modelId !== bot.modelId) await log("bot.model_changed", { from: bot.modelId, to: input.modelId });
  await log("bot.updated", { fields: Object.keys(input) });
  await publishBot(ctx, bot.id);
  // Step E: an accepted instruction proposal can no longer be undone once the instruction changed.
  if (input.instructions !== undefined) await ctx.improvements.refreshUndo(bot.id);
  return updated;
}

/** On a user's first login: create the primary bot "Redaktören". */
export async function ensureDefaultBot(ctx: AppContext, user: UserRow): Promise<void> {
  if (user.lastLoginAt) return;
  const [{ n } = { n: 0 }] = await ctx.db.select({ n: count() }).from(bots).where(eq(bots.ownerId, user.id));
  if (n > 0) return;
  await createBot(
    ctx,
    user,
    {
      name: DEFAULT_BOT_NAME,
      label: "Huvudbot",
      area: `${user.name}s allmänna assistent på redaktionen.`,
      isPrimary: true,
      pinned: true,
    },
    { type: "system", id: null },
  );
}
