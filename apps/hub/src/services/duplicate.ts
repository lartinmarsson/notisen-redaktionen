import { randomBytes } from "node:crypto";
import type { DuplicateBotRequest, DuplicateBotResponse } from "@redaktionen/shared";
import { and, eq, isNull } from "drizzle-orm";
import type { AppContext } from "../context.js";
import {
  boardTriggers,
  botConnectors,
  bots,
  connectorTriggers,
  routines,
  skills,
  skillVersions,
  suggestionRules,
  threadParticipants,
  threads,
  toolRules,
  users,
  webhooks,
} from "../db/schema.js";
import { recordCreatedInstructions } from "../improvement/instructions.js";
import { encryptSecret } from "../lib/crypto.js";
import { AppError } from "../lib/errors.js";
import { suggestBotName } from "../team/transfer.js";
import { logActivity } from "./activity.js";
import { activeBotCount, freeAvatarColor, isUniqueViolation, loadOwnedBot, privateThreadId, publishBot, toBotView } from "./bots.js";
import { postSystemMessage } from "./messages.js";
import type { BotRow, UserRow } from "./serialize.js";
import { getSettings } from "./settings.js";

const NAME_MAX = 30;

/** "<name> (kopia)", shortened to fit, numbered when taken. */
export function copyName(name: string, taken: Set<string>): string {
  const suffix = " (kopia)";
  const base = `${name.slice(0, NAME_MAX - suffix.length).trimEnd()}${suffix}`;
  return taken.has(base.toLowerCase()) ? suggestBotName(base, taken) : base;
}

/**
 * B-14 (milestone 8 step B): the owner copies one of their bots. The copy is a new bot with the same set-up and
 * nothing of the original's work: no memory, history, files, runs, Slack connection, vault access, browser site
 * rules, ask entries, groups or substitute. Routines and every trigger start paused, so nothing fires twice; a
 * webhook gets a new address (its id) and a new secret that is never shown (rotate it to get one); a connector
 * trigger records what is already there on its first poll after it is resumed (a fresh baseline).
 */
export async function duplicateBot(ctx: AppContext, user: UserRow, botId: string, input: DuplicateBotRequest): Promise<DuplicateBotResponse> {
  const { db } = ctx;
  const source = await loadOwnedBot(db, botId, user);

  const settings = await getSettings(db);
  const active = await activeBotCount(db, user.id);
  if (active >= settings.botCapPerUser) {
    throw new AppError(
      409,
      "bot_limit_reached",
      `Du har redan ${active} aktiva bots, vilket är taket (${settings.botCapPerUser}). Arkivera eller radera en bot, eller be en admin höja taket.`,
    );
  }
  const mine = await db.select({ name: bots.name }).from(bots).where(eq(bots.ownerId, user.id));
  const taken = new Set(mine.map((b) => b.name.toLowerCase()));
  const name = input.name?.trim() || copyName(source.name, taken);
  const nameTaken = () => {
    const suggestedName = suggestBotName(name, taken);
    return new AppError(
      409,
      "bot_name_taken",
      `Du har redan en bot som heter "${name}". Välj ett annat namn, till exempel "${suggestedName}".`,
      undefined,
      [{ botId: source.id, name, suggestedName }],
    );
  };
  if (taken.has(name.toLowerCase())) throw nameTaken();

  let result: { bot: BotRow; copied: DuplicateBotResponse["copied"] };
  try {
    result = await db.transaction(async (tx) => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, user.id)).for("update");
      const color = await freeAvatarColor(tx, user.id);
      const {
        id: _id,
        name: _name,
        avatar,
        status: _status,
        errorMessage: _error,
        paused: _paused,
        archived: _archived,
        isPrimary: _primary,
        scanAnchorAt: _sa,
        scanNextAt: _sn,
        scanLastAt: _sl,
        scanBoardSince: _sb,
        scanCheck: _sc,
        scanWatch: _sw,
        proactivePausedUntil: _pp,
        budgetNotifiedOn: _bn,
        budgetWarnedOn: _bw,
        reflectionNextAt: _rn,
        reflectionLastAt: _rl,
        createdAt: _c,
        updatedAt: _u,
        ...setup
      } = source;
      const [bot] = await tx
        .insert(bots)
        .values({
          ...setup,
          name,
          avatar: { ...avatar, color },
          // Proactive work, like routines, waits until the owner turns it on for the copy.
          scanEnabled: false,
          reflectionEnabled: false,
          // Fri surfning and the level are the owner's call for one bot's work; a copy starts without them.
          freeBrowsing: false,
          autonomy: "ask",
        })
        .returning();
      const copy = bot!;
      await recordCreatedInstructions(tx, copy, user.id);
      const [thread] = await tx.insert(threads).values({ type: "private" }).returning();
      await tx.insert(threadParticipants).values([
        { threadId: thread!.id, userId: user.id },
        { threadId: thread!.id, botId: copy.id },
      ]);

      const rules = await tx.select().from(toolRules).where(eq(toolRules.botId, source.id));
      if (rules.length) await tx.insert(toolRules).values(rules.map(({ updatedAt: _t, ...r }) => ({ ...r, botId: copy.id })));
      const access = await tx.select().from(botConnectors).where(eq(botConnectors.botId, source.id));
      if (access.length) await tx.insert(botConnectors).values(access.map(({ updatedAt: _t, ...r }) => ({ ...r, botId: copy.id })));

      // Skills that are not deleted, each as version 1 of a new skill; routines and triggers point at the copies.
      const skillMap = new Map<string, string>();
      const ownSkills = await tx
        .select()
        .from(skills)
        .where(and(eq(skills.botId, source.id), isNull(skills.deletedAt)));
      for (const s of ownSkills) {
        const [n] = await tx
          .insert(skills)
          .values({
            botId: copy.id,
            ownerId: user.id,
            name: s.name,
            description: s.description,
            steps: s.steps,
            requirements: s.requirements,
            askTools: s.askTools,
            enabled: s.enabled,
            version: 1,
            group: s.group,
            important: s.important,
          })
          .returning();
        await tx.insert(skillVersions).values({
          skillId: n!.id,
          version: 1,
          name: s.name,
          description: s.description,
          steps: s.steps,
          requirements: s.requirements,
          askTools: s.askTools,
          enabled: s.enabled,
          change: "created",
          author: "owner",
        });
        skillMap.set(s.id, n!.id);
      }
      const skillOf = (id: string | null) => (id ? (skillMap.get(id) ?? null) : null);
      const now = new Date();

      const rs = await tx.select().from(routines).where(eq(routines.botId, source.id));
      for (const r of rs) {
        await tx.insert(routines).values({
          botId: copy.id,
          ownerId: user.id,
          name: r.name,
          task: r.task,
          sourceText: r.sourceText,
          schedule: r.schedule,
          anchorAt: now,
          tier: r.tier,
          modelId: r.modelId,
          // The Slack connection is not copied: a Slack delivery becomes the thread.
          delivery: r.delivery === "slack" ? "thread" : r.delivery,
          status: "paused",
          pausedReason: "owner",
          nextRunAt: null,
          proposedByBot: r.proposedByBot,
          skillId: skillOf(r.skillId),
          group: r.group,
          important: r.important,
          slackChannelId: null,
        });
      }
      const hooks = await tx.select().from(webhooks).where(eq(webhooks.botId, source.id));
      for (const h of hooks) {
        const secret = `whsec_${randomBytes(32).toString("base64url")}`;
        await tx.insert(webhooks).values({
          botId: copy.id,
          ownerId: user.id,
          name: h.name,
          task: h.task,
          secretEnc: encryptSecret(secret, ctx.config.secretsKey),
          secretCreatedAt: now,
          paused: true,
          maxPerHour: h.maxPerHour,
          skillId: skillOf(h.skillId),
          group: h.group,
          slackChannelId: null,
        });
      }
      const boards = await tx.select().from(boardTriggers).where(eq(boardTriggers.botId, source.id));
      for (const b of boards) {
        await tx.insert(boardTriggers).values({
          botId: copy.id,
          ownerId: user.id,
          name: b.name,
          task: b.task,
          filter: b.filter,
          paused: true,
          skillId: skillOf(b.skillId),
          group: b.group,
          slackChannelId: null,
        });
      }
      const watches = await tx.select().from(connectorTriggers).where(eq(connectorTriggers.botId, source.id));
      for (const c of watches) {
        await tx.insert(connectorTriggers).values({
          botId: copy.id,
          ownerId: user.id,
          connectorId: c.connectorId,
          kind: c.kind,
          name: c.name,
          task: c.task,
          filter: c.filter,
          mode: c.mode,
          intervalMinutes: c.intervalMinutes,
          paused: true,
          pausedReason: "owner",
          pausedAt: now,
          baselineNeeded: true,
          nextPollAt: null,
          skillId: skillOf(c.skillId),
          group: c.group,
          slackChannelId: null,
        });
      }
      const sRules = await tx.select().from(suggestionRules).where(eq(suggestionRules.botId, source.id));
      for (const r of sRules) await tx.insert(suggestionRules).values({ botId: copy.id, ownerId: user.id, text: r.text, suggestionId: null });

      const copied = {
        skills: ownSkills.length,
        routines: rs.length,
        webhooks: hooks.length,
        boardTriggers: boards.length,
        connectorTriggers: watches.length,
        toolRules: rules.length,
        connectors: access.length,
        suggestionRules: sRules.length,
      };
      await logActivity(tx, {
        actorType: "user",
        actorId: user.id,
        type: "bot.duplicated",
        objectType: "bot",
        objectId: copy.id,
        botId: copy.id,
        ownerId: user.id,
        payload: { sourceBotId: source.id, ...copied },
      });
      return { bot: copy, copied };
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw nameTaken();
    throw err;
  }

  const threadId = await privateThreadId(db, result.bot.id);
  await postSystemMessage(ctx, result.bot, threadId, `Skapad som kopia av ${source.name}. Rutiner och triggers är pausade tills du slår på dem.`);
  await publishBot(ctx, result.bot.id);
  ctx.realtime.toAll({ type: "colleagues.changed" });
  return { bot: await toBotView(db, result.bot), sourceBotId: source.id, copied: result.copied };
}
