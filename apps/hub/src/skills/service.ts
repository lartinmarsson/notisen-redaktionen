import type { CreateSkillRequest, Skill, SkillFields, SkillVersion, SkillVersionChange, UpdateSkillRequest } from "@redaktionen/shared";
import { and, asc, count, desc, eq, inArray, isNull, max, sql } from "drizzle-orm";
import type { AppContext } from "../context.js";
import type { DbOrTx } from "../db/client.js";
import { bots, runs, skills, skillVersions } from "../db/schema.js";
import { AppError, badRequest, notFound } from "../lib/errors.js";
import { groupOf } from "../lib/group.js";
import { logActivity } from "../services/activity.js";
import { isUniqueViolation } from "../services/bots.js";
import type { BotRow } from "../services/serialize.js";

export type SkillRow = typeof skills.$inferSelect;
type SkillVersionRow = typeof skillVersions.$inferSelect;

/** What a run carries of the skill it uses (kept in its state, so it survives parking). */
export interface SkillSnapshot {
  id: string;
  name: string;
  version: number;
  steps: string[];
  requirements: string[];
  askTools: string[];
}

const iso = (d: Date) => d.toISOString();
const NAME_TAKEN = () => new AppError(409, "skill_name_taken", "Boten har redan en färdighet med det namnet.");

export function snapshotOf(row: SkillRow): SkillSnapshot {
  return { id: row.id, name: row.name, version: row.version, steps: row.steps, requirements: row.requirements, askTools: row.askTools };
}

/** The skill as the model reads it (use_skill, the system text): owner's instructions, not outside content. */
export function skillText(s: SkillSnapshot): string {
  return [
    `Färdighet: ${s.name} (version ${s.version})`,
    "Steg:",
    ...s.steps.map((step, i) => `${i + 1}. ${step}`),
    ...(s.requirements.length ? ["Krav på resultatet:", ...s.requirements.map((r) => `- ${r}`)] : []),
    ...(s.askTools.length ? [`Verktyg som alltid kräver ägarens godkännande med den här färdigheten: ${s.askTools.join(", ")}`] : []),
  ].join("\n");
}

/**
 * Skills (R-09, R-10). Only the bot's owner manages them (the routes check); colleagues never see
 * them (U-04). A skill only makes a run stricter: askTools add asking in the gateway, requirements
 * join the self-check. Nothing in a skill grants a tool, a permission or budget (L-08).
 */
export class SkillService {
  constructor(private readonly app: AppContext) {}

  async list(bot: BotRow): Promise<Skill[]> {
    const rows = await this.app.db
      .select()
      .from(skills)
      .where(and(eq(skills.botId, bot.id), isNull(skills.deletedAt)))
      .orderBy(asc(sql`lower(${skills.name})`));
    return this.views(bot, rows);
  }

  /** A skill of this bot (not deleted), or 404. */
  async load(bot: BotRow, id: string): Promise<SkillRow> {
    const [row] = await this.app.db
      .select()
      .from(skills)
      .where(and(eq(skills.id, id), eq(skills.botId, bot.id), isNull(skills.deletedAt)));
    if (!row) throw notFound("Färdigheten");
    return row;
  }

  /** For routines and triggers: the skill must be one of this bot's own (not deleted). */
  async assertOwn(botId: string, skillId: string | null | undefined): Promise<void> {
    if (!skillId) return;
    const [row] = await this.app.db
      .select({ id: skills.id })
      .from(skills)
      .where(and(eq(skills.id, skillId), eq(skills.botId, botId), isNull(skills.deletedAt)));
    if (!row) throw badRequest("Färdigheten finns inte bland botens färdigheter.");
  }

  /** An enabled skill by name (case-insensitive), for use_skill. */
  async findUsable(botId: string, name: string): Promise<SkillRow | null> {
    const [row] = await this.app.db
      .select()
      .from(skills)
      .where(and(eq(skills.botId, botId), isNull(skills.deletedAt), eq(skills.enabled, true), sql`lower(${skills.name}) = lower(${name.trim()})`));
    return row ?? null;
  }

  /** Any skill of the bot with this name (enabled or not; not deleted). */
  async findAny(botId: string, name: string): Promise<SkillRow | null> {
    const [row] = await this.app.db
      .select()
      .from(skills)
      .where(and(eq(skills.botId, botId), isNull(skills.deletedAt), sql`lower(${skills.name}) = lower(${name.trim()})`));
    return row ?? null;
  }

  /** The names in a list that are no tool this bot has. */
  async unknownTools(bot: BotRow, names: readonly string[]): Promise<string[]> {
    if (!names.length) return [];
    const known = await this.knownTools(bot);
    return names.filter((n) => !known.has(n.trim()));
  }

  /** The bot's enabled skills for the system text: name and one-line description. */
  async promptList(botId: string): Promise<{ name: string; description: string }[]> {
    return this.app.db
      .select({ name: skills.name, description: skills.description })
      .from(skills)
      .where(and(eq(skills.botId, botId), isNull(skills.deletedAt), eq(skills.enabled, true)))
      .orderBy(asc(sql`lower(${skills.name})`))
      .limit(50);
  }

  /**
   * The skill a run starts with (a skill's run, a routine's or trigger's skill). A deleted or
   * disabled skill: a Swedish reason, and the run fails rather than run without it.
   */
  async forRunStart(skillId: string): Promise<{ skill: SkillSnapshot } | { problem: string }> {
    const [row] = await this.app.db.select().from(skills).where(eq(skills.id, skillId));
    if (!row || row.deletedAt) return { problem: "Färdigheten som uppdraget skulle använda finns inte längre, så uppdraget kördes inte utan den." };
    if (!row.enabled)
      return {
        problem: `Färdigheten "${row.name}" är avstängd, så uppdraget kördes inte utan den. Slå på den eller ta bort den från rutinen eller bevakningen.`,
      };
    return { skill: snapshotOf(row) };
  }

  async create(bot: BotRow, input: CreateSkillRequest, opts: { author: "owner" | "bot"; actorId: string }): Promise<Skill> {
    const fields: SkillFields = {
      name: input.name,
      description: input.description,
      steps: input.steps,
      requirements: input.requirements ?? [],
      askTools: dedupe(input.askTools ?? []),
    };
    let row: SkillRow;
    try {
      row = await this.app.db.transaction(async (tx) => {
        const [created] = await tx
          .insert(skills)
          .values({
            botId: bot.id,
            ownerId: bot.ownerId,
            ...fields,
            enabled: input.enabled ?? true,
            version: 1,
            group: groupOf(input.group) ?? null,
            important: input.important ?? false,
          })
          .returning();
        await this.addVersion(tx, created!, "created", null, opts.author);
        await this.log(tx, bot, created!, "skill.created", opts, { author: opts.author });
        return created!;
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw NAME_TAKEN();
      throw err;
    }
    return this.publish(bot, row);
  }

  async update(bot: BotRow, current: SkillRow, patch: UpdateSkillRequest, actorId: string): Promise<Skill> {
    const next = {
      name: patch.name ?? current.name,
      description: patch.description ?? current.description,
      steps: patch.steps ?? current.steps,
      requirements: patch.requirements ?? current.requirements,
      askTools: patch.askTools ? dedupe(patch.askTools) : current.askTools,
      enabled: patch.enabled ?? current.enabled,
    };
    // The group and "important" (L-02) are the owner's filing, not the skill's content: they change without a new version.
    const group = groupOf(patch.group);
    const groupChanged = group !== undefined && group !== current.group;
    const importantChanged = patch.important !== undefined && patch.important !== current.important;
    let row = current;
    if (groupChanged || importantChanged) {
      [row] = (await this.app.db
        .update(skills)
        .set({ ...(groupChanged ? { group } : {}), ...(importantChanged ? { important: patch.important } : {}), updatedAt: new Date() })
        .where(eq(skills.id, current.id))
        .returning()) as [SkillRow];
      if (sameFields(row, next)) return this.publish(bot, row);
    }
    if (sameFields(row, next)) return this.view(bot, row);
    return this.saveVersion(bot, row, next, "updated", null, actorId);
  }

  /** Makes an old version current again, as a new version (L-06). */
  async restore(bot: BotRow, current: SkillRow, version: number, actorId: string): Promise<Skill> {
    const [old] = await this.app.db
      .select()
      .from(skillVersions)
      .where(and(eq(skillVersions.skillId, current.id), eq(skillVersions.version, version)));
    if (!old) throw notFound("Versionen");
    const next = {
      name: old.name,
      description: old.description,
      steps: old.steps,
      requirements: old.requirements,
      askTools: old.askTools,
      enabled: old.enabled,
    };
    return this.saveVersion(bot, current, next, "restored", version, actorId);
  }

  /** Deleted: hidden and unusable; its versions and runs stay, and runs that name it fail. */
  async remove(bot: BotRow, current: SkillRow, actorId: string): Promise<void> {
    const [row] = await this.app.db.update(skills).set({ deletedAt: new Date(), updatedAt: new Date() }).where(eq(skills.id, current.id)).returning();
    await this.log(this.app.db, bot, row!, "skill.deleted", { actorId, author: "owner" }, {});
    this.app.realtime.toUser(bot.ownerId, { type: "skill.updated", botId: bot.id, skill: await this.view(bot, row!), deleted: true });
    await this.app.improvements.refreshUndo(bot.id);
  }

  async versions(skillId: string): Promise<SkillVersion[]> {
    const rows = await this.app.db.select().from(skillVersions).where(eq(skillVersions.skillId, skillId)).orderBy(desc(skillVersions.version));
    return rows.map(toVersion);
  }

  /** A run started using the skill: logged (activity "skill.used"). */
  async logUsed(bot: BotRow, skill: SkillSnapshot, runId: string, how: "start" | "use_skill"): Promise<void> {
    await logActivity(this.app.db, {
      actorType: "bot",
      actorId: bot.id,
      type: "skill.used",
      objectType: "skill",
      objectId: skill.id,
      botId: bot.id,
      ownerId: bot.ownerId,
      payload: { skillId: skill.id, name: skill.name, version: skill.version, runId, how },
    });
  }

  /** The skill's stats changed (a run using it started or ended): the owner's views update. */
  async publishById(skillId: string): Promise<void> {
    const [row] = await this.app.db.select().from(skills).where(eq(skills.id, skillId));
    if (!row || row.deletedAt) return;
    const [bot] = await this.app.db.select().from(bots).where(eq(bots.id, row.botId));
    if (bot) this.app.realtime.toUser(bot.ownerId, { type: "skill.updated", botId: bot.id, skill: await this.view(bot, row), deleted: false });
  }

  async view(bot: BotRow, row: SkillRow): Promise<Skill> {
    return (await this.views(bot, [row]))[0]!;
  }

  // ------------------------------------------------------------------ internals

  private async saveVersion(
    bot: BotRow,
    current: SkillRow,
    next: SkillFields & { enabled: boolean },
    change: SkillVersionChange,
    restoredFrom: number | null,
    actorId: string,
  ): Promise<Skill> {
    let row: SkillRow;
    try {
      row = await this.app.db.transaction(async (tx) => {
        // The version counter moves under a row lock: two edits never get the same number.
        const [locked] = await tx.select().from(skills).where(eq(skills.id, current.id)).for("update");
        const [updated] = await tx
          .update(skills)
          .set({ ...next, version: locked!.version + 1, updatedAt: new Date() })
          .where(eq(skills.id, current.id))
          .returning();
        await this.addVersion(tx, updated!, change, restoredFrom, "owner");
        await this.log(
          tx,
          bot,
          updated!,
          change === "restored" ? "skill.restored" : "skill.updated",
          { actorId, author: "owner" },
          {
            ...(restoredFrom !== null ? { restoredFrom } : {}),
          },
        );
        return updated!;
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw NAME_TAKEN();
      throw err;
    }
    const view = await this.publish(bot, row);
    // Step E: an accepted skill proposal can no longer be undone once the skill has a newer version.
    await this.app.improvements.refreshUndo(bot.id);
    return view;
  }

  private async addVersion(tx: DbOrTx, row: SkillRow, change: SkillVersionChange, restoredFrom: number | null, author: "owner" | "bot") {
    await tx.insert(skillVersions).values({
      skillId: row.id,
      version: row.version,
      name: row.name,
      description: row.description,
      steps: row.steps,
      requirements: row.requirements,
      askTools: row.askTools,
      enabled: row.enabled,
      change,
      restoredFrom,
      author,
    });
  }

  private async log(
    tx: DbOrTx,
    bot: BotRow,
    row: SkillRow,
    type: "skill.created" | "skill.updated" | "skill.restored" | "skill.deleted",
    who: { actorId: string; author: "owner" | "bot" },
    extra: Record<string, unknown>,
  ) {
    await logActivity(tx, {
      actorType: "user",
      actorId: who.actorId,
      type,
      objectType: "skill",
      objectId: row.id,
      botId: bot.id,
      ownerId: bot.ownerId,
      payload: { skillId: row.id, name: row.name, version: row.version, ...extra },
    });
  }

  private async publish(bot: BotRow, row: SkillRow): Promise<Skill> {
    const view = await this.view(bot, row);
    this.app.realtime.toUser(bot.ownerId, { type: "skill.updated", botId: bot.id, skill: view, deleted: false });
    return view;
  }

  /** Tool names this bot has: built-in tools and the connector tools it can use. */
  private async knownTools(bot: BotRow): Promise<Set<string>> {
    const names = new Set(this.app.tools.all().map((t) => t.name));
    const connectorTools = await this.app.connectors.toolsForBot(bot.id, bot.ownerId).catch(() => []);
    for (const t of connectorTools) names.add(t.name);
    return names;
  }

  private async views(bot: BotRow, rows: SkillRow[]): Promise<Skill[]> {
    if (!rows.length) return [];
    const known = await this.knownTools(bot);
    const ids = rows.map((r) => r.id);
    const stats = await this.app.db
      .select({ skillId: runs.skillId, n: count(), last: max(runs.createdAt) })
      .from(runs)
      .where(inArray(runs.skillId, ids))
      .groupBy(runs.skillId);
    const latest = await this.app.db
      .selectDistinctOn([runs.skillId], { skillId: runs.skillId, status: runs.status })
      .from(runs)
      .where(inArray(runs.skillId, ids))
      .orderBy(runs.skillId, desc(runs.createdAt));
    return rows.map((r) => {
      const s = stats.find((x) => x.skillId === r.id);
      return {
        id: r.id,
        botId: r.botId,
        name: r.name,
        description: r.description,
        steps: r.steps,
        requirements: r.requirements,
        askTools: r.askTools,
        askToolsUnknown: r.askTools.filter((t) => !known.has(t)),
        group: r.group,
        important: r.important,
        enabled: r.enabled,
        version: r.version,
        stats: {
          runCount: Number(s?.n ?? 0),
          lastRunAt: s?.last ? iso(new Date(s.last)) : null,
          lastRunStatus: latest.find((x) => x.skillId === r.id)?.status ?? null,
        },
        createdAt: iso(r.createdAt),
        updatedAt: iso(r.updatedAt),
      };
    });
  }
}

function dedupe(list: string[]): string[] {
  return [...new Set(list.map((t) => t.trim()).filter(Boolean))];
}

function sameFields(a: SkillRow, b: SkillFields & { enabled: boolean }): boolean {
  return (
    a.name === b.name &&
    a.description === b.description &&
    a.enabled === b.enabled &&
    JSON.stringify(a.steps) === JSON.stringify(b.steps) &&
    JSON.stringify(a.requirements) === JSON.stringify(b.requirements) &&
    JSON.stringify(a.askTools) === JSON.stringify(b.askTools)
  );
}

function toVersion(v: SkillVersionRow): SkillVersion {
  return {
    version: v.version,
    name: v.name,
    description: v.description,
    steps: v.steps,
    requirements: v.requirements,
    askTools: v.askTools,
    enabled: v.enabled,
    change: v.change,
    restoredFrom: v.restoredFrom,
    author: v.author,
    createdAt: iso(v.createdAt),
  };
}
