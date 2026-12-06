import type { InstructionChangeKind, InstructionVersion } from "@redaktionen/shared";
import { desc, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "../db/client.js";
import { botInstructionVersions, bots, users } from "../db/schema.js";
import { notFound } from "../lib/errors.js";
import type { BotRow } from "../services/serialize.js";

/**
 * The bot's instruction has a version history like skills (L-06): every change – by the owner, a
 * restore, an accepted improvement proposal or its undo – adds a version with who made it. Bots
 * created before versions existed get their current instruction as a baseline version ("system")
 * the first time it changes or the history is read.
 */

const norm = (t: string | null | undefined) => (t?.trim() ? t.trim() : null);

/** The latest version number (0 when there is none yet). */
export async function currentInstructionVersion(db: DbOrTx, botId: string): Promise<number> {
  const [row] = await db
    .select({ v: sql<number>`coalesce(max(${botInstructionVersions.version}), 0)::int` })
    .from(botInstructionVersions)
    .where(eq(botInstructionVersions.botId, botId));
  return row?.v ?? 0;
}

/** The instruction as it is now becomes version 1 when the bot has no versions yet. Returns the latest version. */
export async function ensureInstructionBaseline(db: DbOrTx, bot: Pick<BotRow, "id" | "instructions">): Promise<number> {
  const v = await currentInstructionVersion(db, bot.id);
  if (v > 0) return v;
  await db
    .insert(botInstructionVersions)
    .values({ botId: bot.id, version: 1, instructions: norm(bot.instructions), change: "created", authorType: "system" })
    .onConflictDoNothing();
  return currentInstructionVersion(db, bot.id);
}

/**
 * Sets the instruction and records the version, in the caller's transaction. The bot row is locked
 * first, so two changes never get the same number. Returns the new version (or the current one when
 * the text did not change).
 */
export async function setInstructions(
  tx: DbOrTx,
  botId: string,
  instructions: string | null,
  opts: { change: InstructionChangeKind; authorId: string | null; restoredFrom?: number | null; proposalId?: string | null },
): Promise<{ version: number; changed: boolean; bot: BotRow }> {
  const [locked] = await tx.select().from(bots).where(eq(bots.id, botId)).for("update");
  if (!locked) throw notFound("Boten");
  const before = await ensureInstructionBaseline(tx, locked);
  const next = norm(instructions);
  if (next === norm(locked.instructions) && opts.change === "updated") return { version: before, changed: false, bot: locked };
  const [bot] = await tx.update(bots).set({ instructions: next, updatedAt: new Date() }).where(eq(bots.id, botId)).returning();
  await tx.insert(botInstructionVersions).values({
    botId,
    version: before + 1,
    instructions: next,
    change: opts.change,
    restoredFrom: opts.restoredFrom ?? null,
    proposalId: opts.proposalId ?? null,
    authorType: opts.authorId ? "user" : "system",
    authorId: opts.authorId,
  });
  return { version: before + 1, changed: true, bot: bot! };
}

/** A new bot's first version (created with the bot). */
export async function recordCreatedInstructions(tx: DbOrTx, bot: Pick<BotRow, "id" | "instructions">, authorId: string | null): Promise<void> {
  await tx.insert(botInstructionVersions).values({
    botId: bot.id,
    version: 1,
    instructions: norm(bot.instructions),
    change: "created",
    authorType: authorId ? "user" : "system",
    authorId,
  });
}

export async function instructionVersion(db: DbOrTx, botId: string, version: number) {
  const [row] = await db
    .select()
    .from(botInstructionVersions)
    .where(sql`${botInstructionVersions.botId} = ${botId} and ${botInstructionVersions.version} = ${version}`);
  return row ?? null;
}

export async function instructionVersions(db: DbOrTx, bot: BotRow): Promise<InstructionVersion[]> {
  await ensureInstructionBaseline(db, bot);
  const rows = await db
    .select({ v: botInstructionVersions, authorName: users.name })
    .from(botInstructionVersions)
    .leftJoin(users, eq(users.id, botInstructionVersions.authorId))
    .where(eq(botInstructionVersions.botId, bot.id))
    .orderBy(desc(botInstructionVersions.version));
  return rows.map(({ v, authorName }) => ({
    version: v.version,
    instructions: v.instructions,
    change: v.change,
    restoredFrom: v.restoredFrom,
    proposalId: v.proposalId,
    authorType: v.authorType,
    authorName: authorName ?? null,
    createdAt: v.createdAt.toISOString(),
  }));
}
