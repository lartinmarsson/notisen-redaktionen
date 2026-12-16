import { copyFile, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import type { AdminBot, BotNameConflict, MessageFile, TransferBotsRequest, TransferBotsResponse, TransferredBot } from "@redaktionen/shared";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { AppContext } from "../context.js";
import {
  approvals,
  boardTriggers,
  botAskEntries,
  botConnectors,
  bots,
  browserSiteRules,
  improvementProposals,
  memoryNotes,
  messages,
  reflections,
  routines,
  runTranscripts,
  skills,
  suggestionRules,
  suggestions,
  threadParticipants,
  threadReads,
  toolRules,
  toolWishes,
  users,
  vaultAccess,
  webhooks,
} from "../db/schema.js";
import { checkRoom } from "../files/quota.js";
import { rootOf } from "../files/workspace.js";
import { resolveInWorkspace } from "../gateway/tools/workspace.js";
import { AppError, badRequest, conflict, notFound } from "../lib/errors.js";
import { logActivity } from "../services/activity.js";
import { activeBotCount, isUniqueViolation, privateThreadId, publishBot, setBotStatus } from "../services/bots.js";
import { postSystemMessage } from "../services/messages.js";
import { type BotRow, toApproval, type UserRow } from "../services/serialize.js";
import { getSettings } from "../services/settings.js";
import { adminBot, adminBotsWhere } from "./admin-bots.js";

/** Where a moved bot's attachments land in the new owner's workspace. */
export const TRANSFER_DIR = "flyttat";

const NAME_MAX = 30;

/** A free name for `name` among `taken` (lower case): "Name 2", "Name 3" … within the 30-character limit. */
export function suggestBotName(name: string, taken: Set<string>): string {
  for (let n = 2; ; n++) {
    const suffix = ` ${n}`;
    const candidate = `${name.slice(0, NAME_MAX - suffix.length).trimEnd()}${suffix}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

function folderName(name: string, botId: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .toLowerCase();
  return `${slug || "bot"}-${botId.slice(0, 8)}`;
}

/**
 * U-08 (milestone 8 step A): an admin moves a person's bots to another active person, or archives them — when the
 * person is deactivated or at any other time.
 *
 * What moves with the bot (it is the same bot): its thread and history, memory with scope "bot", skills, routines,
 * webhooks (their secrets too: senders keep working), board and connector triggers, reflections and improvement
 * proposals, its suggestion rules, tool rules and connector access entries, settings and model. From then on it acts
 * with the NEW owner's tools and connections (S-05) and its cards go to the new owner (S-12): a connector works only
 * where the new owner has connected their own account; shared-auth connectors work as before.
 *
 * What does not move:
 * - the old owner's memory with scope "user" (it is about them, not the bot): it stays theirs, untouched, and the
 *   bot can no longer read it (a bot reads its owner's user notes, now the new owner's);
 * - the old owner's per-person secrets: vault access entries for the bot are deleted (the logins stay the old
 *   owner's), the browser profile and its sessions are the person's and stay; screenshots stay the old owner's;
 * - Fri surfning (bots.freeBrowsing): turned off, since it was the old owner's call on their own data;
 * - for the same reason, everything that let the bot act without asking: tool rules allow, allow_within and
 *   ask_once_per_run go back to the default, connector write rules back to "ask", and its browser site rules
 *   ("Tillåt alltid på sajten") are deleted. Block rules and turned-off tools stay: they only restrict;
 * - open suggestions (built from the old owner's accounts): dismissed; the old owner's group chats: the bot leaves;
 *   its own substitute (G-04, chosen by the old owner): removed;
 * - the activity log (G-09): entries keep the owner they were written for.
 *
 * What closes, truthfully: running and parked tasks (stop kind "transferred"), queued work, open questions and
 * hand-overs in both directions, pending approval cards, colleagues' Slack questions waiting for the old owner, and
 * permission grants tied to the old owner (the bot's ask list and other bots' entries naming it).
 */
export class TransferService {
  /** One move per bot at a time (the hub is one process). */
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(private readonly app: AppContext) {}

  private async person(id: string): Promise<UserRow> {
    const [u] = await this.app.db.select().from(users).where(eq(users.id, id));
    if (!u) throw notFound("Personen");
    return u;
  }

  /** The person's bots chosen by `botIds` or `all`; a bot that is not theirs is 404. */
  private async selection(fromUserId: string, sel: { botIds?: string[]; all?: true }): Promise<BotRow[]> {
    const { db } = this.app;
    if (sel.all)
      return db
        .select()
        .from(bots)
        .where(eq(bots.ownerId, fromUserId))
        .orderBy(sql`lower(${bots.name})`);
    const ids = [...new Set(sel.botIds ?? [])];
    const rows = await db
      .select()
      .from(bots)
      .where(and(inArray(bots.id, ids), eq(bots.ownerId, fromUserId)));
    if (rows.length !== ids.length) throw notFound("Boten");
    return rows;
  }

  // ------------------------------------------------------------------ moving

  /** POST /admin/users/:id/bots/transfer. */
  async transfer(admin: UserRow, fromUserId: string, req: TransferBotsRequest): Promise<TransferBotsResponse> {
    const { db } = this.app;
    const from = await this.person(fromUserId);
    if (req.toUserId === from.id) throw badRequest("Boten tillhör redan den personen.");
    const to = await this.person(req.toUserId);
    if (to.deactivatedAt) throw new AppError(409, "transfer_target_inactive", `${to.name} är avstängd och kan inte ta emot bots.`);
    const chosen = await this.selection(from.id, req);
    if (chosen.length === 0) throw badRequest(`${from.name} har inga bots att flytta.`);
    const chosenIds = new Set(chosen.map((b) => b.id));
    for (const id of Object.keys(req.renames ?? {})) {
      if (!chosenIds.has(id)) throw badRequest("Ett nytt namn gäller en bot som inte flyttas.");
    }

    // Names: unique per owner (case-insensitive), among the receiver's bots and the ones moving.
    const theirs = await db.select({ name: bots.name }).from(bots).where(eq(bots.ownerId, to.id));
    const taken = new Set(theirs.map((b) => b.name.toLowerCase()));
    const finalName = new Map(chosen.map((b) => [b.id, (req.renames?.[b.id] ?? b.name).trim()]));
    const conflicts: BotNameConflict[] = [];
    const used = new Set<string>();
    for (const b of chosen) {
      const name = finalName.get(b.id)!;
      if (taken.has(name.toLowerCase()) || used.has(name.toLowerCase())) {
        const all = new Set([
          ...taken,
          ...used,
          ...[...finalName.values()].map((n) => n.toLowerCase()),
          ...conflicts.map((c) => c.suggestedName.toLowerCase()),
        ]);
        conflicts.push({ botId: b.id, name, suggestedName: suggestBotName(name, all) });
      }
      used.add(name.toLowerCase());
    }
    if (conflicts.length) {
      throw new AppError(
        409,
        "bot_name_taken",
        conflicts.length === 1
          ? `${to.name} har redan en bot som heter "${conflicts[0]!.name}". Välj ett annat namn, till exempel "${conflicts[0]!.suggestedName}".`
          : `${to.name} har redan bots med ${conflicts.length} av namnen. Välj andra namn.`,
        undefined,
        conflicts,
      );
    }

    // B-18: the receiver's cap counts active (non-archived) bots; an admin may go over it explicitly.
    const { botCapPerUser } = await getSettings(db);
    const adding = chosen.filter((b) => !b.archived).length;
    const active = await activeBotCount(db, to.id);
    if (!req.overrideCap && adding > 0 && active + adding > botCapPerUser) {
      throw new AppError(
        409,
        "bot_limit_reached",
        `${to.name} har ${active} aktiva bots och taket är ${botCapPerUser}. Flytten skulle ge ${active + adding}. Arkivera bots först, eller tillåt att taket överskrids.`,
      );
    }

    const transferred: TransferredBot[] = [];
    for (const b of chosen) {
      transferred.push(await this.locked(b.id, () => this.moveOne(admin, from, to, b.id, finalName.get(b.id)!, !!req.overrideCap)));
    }
    this.app.realtime.toAll({ type: "colleagues.changed" });
    return { transferred, bots: await adminBotsWhere(db, inArray(bots.id, [...chosenIds])) };
  }

  private async locked<T>(botId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(botId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const settled = next.catch(() => undefined);
    this.locks.set(botId, settled);
    try {
      return await next;
    } finally {
      if (this.locks.get(botId) === settled) this.locks.delete(botId);
    }
  }

  private async moveOne(admin: UserRow, from: UserRow, to: UserRow, botId: string, name: string, overrideCap: boolean): Promise<TransferredBot> {
    const { db, engine } = this.app;
    const [bot] = await db.select().from(bots).where(eq(bots.id, botId));
    if (!bot || bot.ownerId !== from.id) throw conflict("Boten har redan flyttats eller raderats.");
    const wasPaused = bot.paused;
    const threadId = await privateThreadId(db, bot.id);

    // 1. Nothing new starts while it moves; what runs or waits under the old owner closes.
    await db.update(bots).set({ paused: true, updatedAt: new Date() }).where(eq(bots.id, bot.id));
    let closed: Record<string, number>;
    let moved: BotRow;
    try {
      await engine.stopBotRuns(bot.id, "transferred");
      const queuedCancelled = await engine.cancelQueuedForBot(bot.id, "transferred");
      const exchangesClosed = await this.app.exchanges.closeForTransferredBot(bot.id);
      const approvalsClosed = await this.closeApprovals(bot);
      const slackRequestsClosed = await this.app.slack.closeRequestsForBot(bot.id);
      const suggestionsDismissed = await this.dismissSuggestions(bot);
      closed = { queuedCancelled, exchangesClosed, approvalsClosed, slackRequestsClosed, suggestionsDismissed };

      // 2. The move itself: one commit.
      moved = await db.transaction(async (tx) => {
        const [locked] = await tx.select().from(bots).where(eq(bots.id, bot.id)).for("update");
        if (!locked || locked.ownerId !== from.id) throw conflict("Boten har redan flyttats eller raderats.");
        const [row] = await tx
          .update(bots)
          // Fri surfning and the level risk the owner's own data: the new owner sets them if they want them.
          .set({ ownerId: to.id, name, isPrimary: false, paused: wasPaused, freeBrowsing: false, autonomy: "ask",
            sectionId: null, smartMemory: false,
            scanWatch: null, scanCheck: null, ...(locked.scanWatch ? { scanEnabled: false, scanNextAt: null } : {}), updatedAt: new Date() })
          .where(eq(bots.id, bot.id))
          .returning();
        const own = { ownerId: to.id };
        await tx.update(routines).set({ ...own, slackWatchId: null, slackWatchTokenEnc: null, slackWatchLastAt: null, newsMandate: null })
          .where(eq(routines.botId, bot.id));
        await tx.update(webhooks).set(own).where(eq(webhooks.botId, bot.id));
        await tx.update(boardTriggers).set(own).where(eq(boardTriggers.botId, bot.id));
        await tx.update(skills).set(own).where(eq(skills.botId, bot.id));
        await tx.update(reflections).set(own).where(eq(reflections.botId, bot.id));
        await tx.update(improvementProposals).set(own).where(eq(improvementProposals.botId, bot.id));
        await tx.update(toolWishes).set(own).where(eq(toolWishes.botId, bot.id));
        await tx.update(suggestionRules).set(own).where(eq(suggestionRules.botId, bot.id));
        // Memory: the bot's own notes move; the old owner's "user" notes stay theirs (not touched).
        await tx
          .update(memoryNotes)
          .set(own)
          .where(and(eq(memoryNotes.botId, bot.id), eq(memoryNotes.ownerId, from.id), eq(memoryNotes.scope, "bot"),
            isNull(memoryNotes.archivedAt), isNull(memoryNotes.trashedAt), isNull(memoryNotes.replacedById),
            or(isNull(memoryNotes.expiresAt), sql`${memoryNotes.expiresAt} > now()`)));
        // Keep private history off the new owner's bot, including a later cascade delete.
        await tx.update(memoryNotes).set({ botId: null })
          .where(and(eq(memoryNotes.ownerId, from.id), eq(memoryNotes.scope, "bot"), eq(memoryNotes.botId, bot.id)));
        // Its DM: the new owner is the person in it; the history counts as read up to the move.
        await tx
          .update(threadParticipants)
          .set({ userId: to.id })
          .where(and(eq(threadParticipants.threadId, threadId), eq(threadParticipants.userId, from.id)));
        await tx.delete(threadReads).where(and(eq(threadReads.threadId, threadId), eq(threadReads.userId, from.id)));
        await tx
          .insert(threadReads)
          .values({ threadId, userId: to.id, lastReadAt: sql`now()` })
          .onConflictDoUpdate({ target: [threadReads.threadId, threadReads.userId], set: { lastReadAt: sql`now()` } });
        // Permission grants tied to the old owner: the bot's ask list and other bots' entries naming it.
        const grants = await tx
          .delete(botAskEntries)
          .where(or(eq(botAskEntries.botId, bot.id), eq(botAskEntries.subjectBotId, bot.id)))
          .returning({ id: botAskEntries.id });
        // "Act without asking" was the old owner's call on their own accounts: the new owner decides it again.
        const rulesReset = await tx
          .update(toolRules)
          .set({ rule: null, limits: null, updatedAt: sql`now()` })
          .where(and(eq(toolRules.botId, bot.id), inArray(toolRules.rule, ["allow", "allow_within", "ask_once_per_run"])))
          .returning({ tool: toolRules.tool });
        const writeRulesReset = await tx
          .update(botConnectors)
          .set({ writeRule: "ask", updatedAt: new Date() })
          .where(and(eq(botConnectors.botId, bot.id), eq(botConnectors.writeRule, "allow")))
          .returning({ connectorId: botConnectors.connectorId });
        const siteRules = await tx.delete(browserSiteRules).where(eq(browserSiteRules.botId, bot.id)).returning({ id: browserSiteRules.id });
        // The old owner's logins are theirs: the bot loses access to them.
        const vault = await tx.delete(vaultAccess).where(eq(vaultAccess.botId, bot.id)).returning({ loginId: vaultAccess.loginId });
        // Speed: replayed transcripts hold what the old owner's tools fetched word for word: never replayed for the new one.
        await tx.delete(runTranscripts).where(eq(runTranscripts.botId, bot.id));
        await this.app.exchanges.reassignOwner(tx, bot.id, to.id);
        closed = {
          ...closed,
          askEntriesRemoved: grants.length,
          vaultAccessRemoved: vault.length,
          toolRulesReset: rulesReset.length,
          connectorWriteRulesReset: writeRulesReset.length,
          siteRulesRemoved: siteRules.length,
        };
        return row!;
      });
    } catch (err) {
      // Nothing moved: the bot is as it was (apart from what was already closed).
      await db
        .update(bots)
        .set({ paused: wasPaused })
        .where(and(eq(bots.id, bot.id), eq(bots.ownerId, from.id)));
      if (isUniqueViolation(err)) {
        const taken = new Set((await db.select({ name: bots.name }).from(bots).where(eq(bots.ownerId, to.id))).map((b) => b.name.toLowerCase()));
        const suggestedName = suggestBotName(name, taken);
        throw new AppError(409, "bot_name_taken", `${to.name} har redan en bot som heter "${name}".`, undefined, [
          { botId: bot.id, name, suggestedName },
        ]);
      }
      throw err;
    }

    // 3. After the commit: what lives outside the bot's row.
    await this.app.slack.transferBot(bot.id, to.id);
    const groupsLeft = await this.app.groups.dropTransferredBot(bot.id, from.id);
    const connectorTriggersMoved = await this.app.connectorTriggers.moveBot(bot.id, to.id);
    const files = await this.copyFiles(moved, threadId, from.id, to.id);
    await this.app.substitutes.endForBot(bot.id);

    const line = `Boten flyttades från ${from.name} till ${to.name} av ${admin.name}.`;
    await postSystemMessage(this.app, moved, threadId, line);
    await this.app.notifications.notify({
      userId: to.id,
      kind: "bot_transferred",
      title: `${admin.name} har flyttat ${moved.name} till dig`,
      body:
        `${moved.name} tillhörde ${from.name}. Boten har kvar sin historik, sitt eget minne, sina skills, rutiner och triggers, ` +
        "och använder nu dina kopplingar. Koppla de appar den behöver under Appar. Regler som lät den göra saker utan att fråga är återställda, så den frågar dig först.",
      link: { type: "bot", id: moved.id },
    });
    await logActivity(db, {
      actorType: "user",
      actorId: admin.id,
      type: "bot.transferred",
      objectType: "bot",
      objectId: moved.id,
      botId: moved.id,
      ownerId: to.id,
      payload: {
        fromUserId: from.id,
        toUserId: to.id,
        renamed: name !== bot.name,
        overrideCap,
        filesCopied: files.copied,
        filesSkipped: files.skipped,
        groupsLeft: groupsLeft.length,
        connectorTriggersMoved,
        ...closed,
      },
    });

    // 4. Who needs to know: everyone (the old owner drops it), the new owner (the full bot), admins (their list).
    this.app.realtime.toAll({ type: "bot.transferred", botId: moved.id, fromUserId: from.id, toUserId: to.id });
    await setBotStatus(this.app, moved.id, "idle");
    await publishBot(this.app, moved.id);
    await this.publishAdmin(moved.id);
    this.app.realtime.scheduleInbox(from.id);
    this.app.realtime.scheduleInbox(to.id);
    return {
      botId: moved.id,
      name: moved.name,
      previousName: name !== bot.name ? bot.name : null,
      fromUserId: from.id,
      toUserId: to.id,
      filesCopied: files.copied,
      filesSkipped: files.skipped,
    };
  }

  /** Cards still waiting for the old owner (stopping the runs closes theirs; this catches any other). */
  private async closeApprovals(bot: BotRow): Promise<number> {
    const rows = await this.app.db
      .update(approvals)
      .set({ status: "cancelled", resolutionNote: "Stängdes utan beslut eftersom boten fick en ny ägare.", decidedAt: new Date() })
      .where(and(eq(approvals.botId, bot.id), eq(approvals.status, "pending")))
      .returning();
    for (const a of rows) {
      this.app.realtime.toUser(a.ownerId, { type: "approval.resolved", botId: a.botId, approval: toApproval(a) });
      await logActivity(this.app.db, {
        actorType: "system",
        type: "approval.closed",
        objectType: "approval",
        objectId: a.id,
        botId: a.botId,
        ownerId: a.ownerId,
        payload: { tool: a.tool, runId: a.runId, reason: "bot_transferred" },
      });
      await this.app.engine.stop(a.runId, "transferred");
    }
    return rows.length;
  }

  /** Open and snoozed suggestions were built from the old owner's accounts: dismissed, not handed on. */
  private async dismissSuggestions(bot: BotRow): Promise<number> {
    const now = new Date();
    const rows = await this.app.db
      .update(suggestions)
      .set({ status: "dismissed", decidedAt: now, snoozedUntil: null, updatedAt: now })
      .where(and(eq(suggestions.botId, bot.id), inArray(suggestions.status, ["open", "snoozed"])))
      .returning({ id: suggestions.id });
    for (const r of rows) {
      await logActivity(this.app.db, {
        actorType: "system",
        type: "suggestion.dismissed",
        objectType: "suggestion",
        objectId: r.id,
        botId: bot.id,
        ownerId: bot.ownerId,
        payload: { reason: "bot_transferred" },
      });
      await this.app.suggestions.publishById(r.id);
    }
    return rows.length;
  }

  /**
   * Attachments in the bot's DM live in the old owner's workspace. They are copied into the new owner's, under
   * /workspace/flyttat/<bot>/, and the messages point there. A file that is gone, or does not fit in the new
   * owner's workspace (WORKSPACE_MAX_TOTAL_BYTES), is skipped and keeps its old path (it no longer opens).
   */
  private async copyFiles(bot: BotRow, threadId: string, fromId: string, toId: string): Promise<{ copied: number; skipped: number }> {
    const { db, config } = this.app;
    const rows = await db
      .select({ id: messages.id, files: messages.files })
      .from(messages)
      .where(and(eq(messages.threadId, threadId), sql`jsonb_array_length(${messages.files}) > 0`));
    if (rows.length === 0) return { copied: 0, skipped: 0 };
    const fromRoot = await rootOf(config.dataDir, fromId);
    const toRoot = await rootOf(config.dataDir, toId);
    const folder = folderName(bot.name, bot.id);
    const mapped = new Map<string, string | null>();
    let copied = 0;
    let skipped = 0;
    for (const row of rows) {
      let changed = false;
      const files: MessageFile[] = [];
      for (const f of row.files) {
        if (!mapped.has(f.path)) {
          const target = await this.copyOne(f.path, fromRoot, toRoot, toId, folder, config.workspace.maxTotalBytes);
          mapped.set(f.path, target);
          if (target) copied++;
          else skipped++;
        }
        const target = mapped.get(f.path);
        if (target) {
          files.push({ ...f, path: target });
          changed = true;
        } else files.push(f);
      }
      if (changed) await db.update(messages).set({ files }).where(eq(messages.id, row.id));
    }
    return { copied, skipped };
  }

  private async copyOne(display: string, fromRoot: string, toRoot: string, toId: string, folder: string, limit: number): Promise<string | null> {
    try {
      const src = await resolveInWorkspace(fromRoot, display);
      const s = await stat(src);
      if (!s.isFile()) return null;
      const rel = path.relative(fromRoot, src);
      if (!(await checkRoom(this.app.config.dataDir, toId, limit, s.size)).ok) return null;
      const dest = path.join(toRoot, TRANSFER_DIR, folder, rel);
      await mkdir(path.dirname(dest), { recursive: true });
      await copyFile(src, dest);
      return `/workspace/${[TRANSFER_DIR, folder, ...rel.split(path.sep)].join("/")}`;
    } catch {
      return null;
    }
  }

  // ------------------------------------------------------------------ archiving (admin)

  /**
   * POST /admin/users/:id/bots/archive|unarchive and /admin/bots/:id/archive|unarchive. Archiving stops the bot's
   * work (like the owner's own archive); unarchiving counts against the owner's cap unless `overrideCap`.
   */
  async setArchived(admin: UserRow, list: BotRow[], archived: boolean, overrideCap = false): Promise<AdminBot[]> {
    const { db } = this.app;
    const changing = list.filter((b) => b.archived !== archived);
    if (!archived && !overrideCap && changing.length) {
      const { botCapPerUser } = await getSettings(db);
      const byOwner = new Map<string, number>();
      for (const b of changing) byOwner.set(b.ownerId, (byOwner.get(b.ownerId) ?? 0) + 1);
      for (const [ownerId, n] of byOwner) {
        const active = await activeBotCount(db, ownerId);
        if (active + n > botCapPerUser) {
          const [owner] = await db.select({ name: users.name }).from(users).where(eq(users.id, ownerId));
          throw new AppError(
            409,
            "bot_limit_reached",
            `${owner?.name ?? "Ägaren"} har ${active} aktiva bots och taket är ${botCapPerUser}. Arkivera andra bots först, eller tillåt att taket överskrids.`,
          );
        }
      }
    }
    for (const b of changing) {
      if (archived) await this.app.engine.stopBotRuns(b.id, "user");
      await db
        .update(bots)
        .set({ archived, ...(archived ? { isPrimary: false } : {}), updatedAt: new Date() })
        .where(eq(bots.id, b.id));
      await logActivity(db, {
        actorType: "user",
        actorId: admin.id,
        type: archived ? "bot.archived" : "bot.unarchived",
        objectType: "bot",
        objectId: b.id,
        botId: b.id,
        ownerId: b.ownerId,
        payload: { byAdmin: true, ...(overrideCap && !archived ? { overrideCap: true } : {}) },
      });
      await setBotStatus(this.app, b.id, "working");
      await this.publishAdmin(b.id);
    }
    if (changing.length) this.app.realtime.toAll({ type: "colleagues.changed" });
    return adminBotsWhere(
      db,
      inArray(
        bots.id,
        list.map((b) => b.id),
      ),
    );
  }

  async selectionFor(fromUserId: string, sel: { botIds?: string[]; all?: true }): Promise<BotRow[]> {
    await this.person(fromUserId);
    return this.selection(fromUserId, sel);
  }

  /** admin_bot.updated to every active admin. */
  async publishAdmin(botId: string): Promise<void> {
    const bot = await adminBot(this.app.db, botId);
    if (!bot) return;
    const admins = await this.app.db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.role, "admin"), isNull(users.deactivatedAt)));
    for (const a of admins) this.app.realtime.toUser(a.id, { type: "admin_bot.updated", bot });
  }
}
