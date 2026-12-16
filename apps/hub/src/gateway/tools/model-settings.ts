import { ModelTierSchema, sharedProxyFallback, type UpdateBotRequest } from "@redaktionen/shared";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { approvals, bots, messages, runs, threads, users } from "../../db/schema.js";
import { AppError } from "../../lib/errors.js";
import { updateBot } from "../../services/bots.js";
import { listModels } from "../../services/providers.js";
import { getSettings } from "../../services/settings.js";
import { defineTool, type ToolContext, ToolError, ToolRefusal } from "../types.js";

const privateOnly = "Modellval görs i botens privata chatt med ägaren.";
const choice = z.union([z.uuid(), z.literal("standard")]);
const schema = z.strictObject({
  standard: z.uuid().optional(),
  light: choice.optional(),
  heavy: choice.optional(),
  fallback: z.union([z.uuid(), z.literal("none"), z.literal("shared")]).optional()
    .describe("Alla nivåer. shared följer administratörens reserv, none stänger av reserv."),
  lightFallback: choice.optional().describe("Separat reserv för Lätt. standard följer Standards reserv."),
  heavyFallback: choice.optional().describe("Separat reserv för Tung. standard följer Standards reserv."),
  lock: z.union([z.uuid(), ModelTierSchema, z.literal("auto")]).optional()
    .describe("auto tar bort låsningen."),
});
type Changes = z.infer<typeof schema>;
const tiers = { light: "Lätt", standard: "Standard", heavy: "Tung", auto: "Automatiskt" };

// Check the origin again on approval. The model never supplies the target bot, owner or provider.
async function ownerChat(ctx: ToolContext) {
  if (!ctx.humanSourceMessageId || ctx.exchange) return;
  const [chat] = await ctx.app.db.select({ bot: bots, user: users }).from(runs)
    .innerJoin(bots, eq(bots.id, runs.botId)).innerJoin(users, eq(users.id, bots.ownerId))
    .innerJoin(threads, eq(threads.id, runs.threadId)).innerJoin(messages, eq(messages.threadId, threads.id))
    .where(and(eq(runs.id, ctx.runId), eq(runs.trigger, "message"), eq(threads.type, "private"),
      eq(threads.id, ctx.threadId), eq(bots.id, ctx.botId), eq(bots.archived, false), eq(users.id, ctx.ownerId),
      eq(messages.id, ctx.humanSourceMessageId), eq(messages.runId, ctx.runId), eq(messages.senderType, "user"),
      eq(messages.senderUserId, ctx.ownerId), eq(messages.kind, "chat")));
  return chat;
}

async function catalogue(ctx: ToolContext) {
  const usable = await listModels(ctx.app.db, { onlyUsable: true, purpose: "chat" });
  const names = new Map(usable.map(m => [m.id, `${m.displayName} (${m.providerName})`]));
  const label = (id: string | null) => id ? names.get(id) ?? "Otillgänglig" : "Ingen";
  const shared = async (standard: string | null, light: string | null, heavy: string | null) => {
    const settings = await getSettings(ctx.app.db);
    const model = (id: string | null) => usable.find(m => m.id === id);
    const forTier = (id: string | null) =>
      label(sharedProxyFallback(model(id ?? standard), model(settings.defaultFallbackModelId), model(settings.defaultModelId))?.id ?? null);
    const main = forTier(standard);
    return ["Gemensam för Standard (" + main + ")",
      ...(light && forTier(light) !== main ? ["Lätt (" + forTier(light) + ")"] : []),
      ...(heavy && forTier(heavy) !== main ? ["Tung (" + forTier(heavy) + ")"] : []),
    ].join(", ");
  };
  return { names, label, shared };
}

export const listModelsTool = defineTool({
  name: "list_models",
  onlyInModelSettings: true,
  description: "Visa dina nivåer, reserv, lås och tillgängliga chattmodeller med id. Läs före configure_models.",
  schema: z.strictObject({}), toolClass: "read", categories: [], ownerPrivate: true, notForOtherOwners: true,
  statusLine: () => "Kontrollerar modellval …",
  summarize: () => "Visa mina AI-modeller",
  async execute(_, ctx) {
    const chat = await ownerChat(ctx);
    if (!chat) throw new ToolRefusal(privateOnly);
    const { bot } = chat;
    const { names, label, shared } = await catalogue(ctx);
    const reserve = bot.standardFallbackModelId ? label(bot.standardFallbackModelId) : bot.useDefaultFallback === false ? "Av" :
      await shared(bot.modelId, bot.lightFallbackModelId ? null : bot.lightModelId, bot.heavyFallbackModelId ? null : bot.heavyModelId);
    return [
      `Standard: ${label(bot.modelId)}. Lätt: ${label(bot.lightModelId ?? bot.modelId)}. Tung: ${label(bot.heavyModelId ?? bot.modelId)}.`,
      `Lås: ${bot.lockedModelId ? label(bot.lockedModelId) : tiers[bot.lockedTier ?? "auto"]}.`,
      ...(bot.lockedModelId ? ["Byte till reserv är pausat medan du är låst till en viss modell."] : []),
      `Reserv: ${reserve}.`,
      ...(bot.lightFallbackModelId ? ["Egen reserv Lätt: " + label(bot.lightFallbackModelId)] : []),
      ...(bot.heavyFallbackModelId ? ["Egen reserv Tung: " + label(bot.heavyFallbackModelId)] : []),
      ...Array.from(names, ([id, name]) => id + " " + name),
    ].join("\n");
  },
});

async function proposal(args: Changes, ctx: ToolContext) {
  const chat = await ownerChat(ctx);
  if (!chat) return privateOnly;
  const { names, label, shared } = await catalogue(ctx);
  const { bot } = chat;
  const patch: UpdateBotRequest = {};
  const lines: string[] = [];
  for (const id of Object.values(args)) {
    if (id && z.uuid().safeParse(id).success && !names.has(id)) return "Välj en tillgänglig chattmodell från list_models.";
  }
  if (args.standard) {
    patch.modelId = args.standard;
    lines.push(`Standard: ${label(bot.modelId)} → ${label(args.standard)}`);
  }
  for (const key of ["light", "heavy"] as const) {
    const id = args[key];
    if (!id) continue;
    const field = key === "light" ? "lightModelId" : "heavyModelId";
    patch[field] = id === "standard" ? null : id;
    lines.push(`${tiers[key]}: ${label(bot[field] ?? bot.modelId)} → ${id === "standard" ? "Följ Standard" : label(id)}`);
  }
  if (args.fallback) {
    const id = args.fallback;
    patch.useDefaultFallback = id === "shared";
    patch.standardFallbackModelId = id === "none" || id === "shared" ? null : id;
    patch.lightFallbackModelId = patch.heavyFallbackModelId = null;
    const name = id === "shared" ? await shared(patch.modelId ?? bot.modelId,
      args.lightFallback && args.lightFallback !== "standard" ? null : patch.lightModelId === undefined ? bot.lightModelId : patch.lightModelId,
      args.heavyFallback && args.heavyFallback !== "standard" ? null : patch.heavyModelId === undefined ? bot.heavyModelId : patch.heavyModelId,
    ) : id === "none" ? "Av" : label(id);
    lines.push("Gemensamt reservval för boten: " + name);
    if (bot.lightFallbackModelId && !args.lightFallback) lines.push("Separat reserv för Lätt tas bort.");
    if (bot.heavyFallbackModelId && !args.heavyFallback) lines.push("Separat reserv för Tung tas bort.");
    if (id === (patch.modelId ?? bot.modelId)) lines.push("Samma modell som Standard ger ingen extra reserv där.");
  }
  for (const tier of ["light", "heavy"] as const) {
    const id = tier === "light" ? args.lightFallback : args.heavyFallback;
    if (!id) continue;
    const key = tier === "light" ? "lightFallbackModelId" : "heavyFallbackModelId";
    patch[key] = id === "standard" ? null : id;
    const previous = bot[key] ? label(bot[key]) : "Följ Standard";
    lines.push(`Reserv för ${tiers[tier]}: ${previous} → ${id === "standard" ? "Följ Standard" : label(id)}`);
  }
  if (args.lock) {
    const tier = ModelTierSchema.safeParse(args.lock);
    patch.lockedTier = tier.success ? tier.data : null;
    patch.lockedModelId = tier.success || args.lock === "auto" ? null : args.lock;
    lines.push("Modellval: " + (patch.lockedModelId ? label(patch.lockedModelId) : tiers[patch.lockedTier ?? "auto"]));
  } else if (bot.lockedModelId || bot.lockedTier) {
    if (lines.length) lines.push("Nuvarande lås kvarstår: " + (bot.lockedModelId ? label(bot.lockedModelId) : tiers[bot.lockedTier!]));
  }
  if (!lines.length) return "Välj minst en modellinställning att ändra.";
  if (args.lock ? patch.lockedModelId : bot.lockedModelId) lines.push("Byte till reserv är pausat så länge en viss modell är låst.");
  return { ...chat, patch, summary: [`Nya modellval för ${bot.name} från nästa uppdrag`, ...lines].join("\n") };
}

export const configureModelsTool = defineTool({
  name: "configure_models",
  onlyInModelSettings: true,
  description: "Föreslå dina modellval på ägarens begäran. Använd id från list_models. Bara angivna fält ändras efter godkännande.",
  schema, toolClass: "write", categories: [], ownerPrivate: true, notForOtherOwners: true, alwaysAsk: true,
  taintNote: "Uppdraget har läst externt innehåll. Kontrollera att modellvalen stämmer med det du bad om.",
  statusLine: () => "Förbereder modellval …",
  summarize: () => "Ändra mina AI-modeller",
  async precheck(args, ctx) {
    const p = await proposal(args, ctx);
    return typeof p === "string" ? p : null;
  },
  async describeForApproval(args, ctx) {
    const p = await proposal(args, ctx);
    return typeof p === "string" ? p : p.summary;
  },
  async execute(args, ctx) {
    if (!ctx.approval) throw new ToolRefusal("Modellvalet behöver godkännas.");
    const p = await proposal(args, ctx);
    if (typeof p === "string") throw new ToolRefusal(p);
    const [approved] = await ctx.app.db.select({ summary: approvals.summary }).from(approvals)
      .where(and(eq(approvals.id, ctx.approval.id), eq(approvals.ownerId, ctx.ownerId),
        eq(approvals.runId, ctx.runId), eq(approvals.decidedBy, ctx.ownerId)));
    if (!approved?.summary.endsWith(p.summary)) throw new ToolRefusal("Modellvalen har ändrats. Visa ett nytt förslag för ägaren.");
    try {
      await updateBot(ctx.app, p.user, p.bot, p.patch, ctx.botId);
      return "Sparat. " + p.summary;
    } catch (e) {
      if (e instanceof AppError) throw new ToolError(e.message);
      throw e;
    }
  },
});
