import { isClaudeChatModel, isCliProxy, type CreateModelRequest, type Model, type ModelPurpose, type UpdateModelRequest } from "@redaktionen/shared";
import { asc, eq } from "drizzle-orm";
import type { AppContext } from "../context.js";
import type { DbOrTx } from "../db/client.js";
import { models, providers } from "../db/schema.js";
import { encryptSecret } from "../lib/crypto.js";
import { AppError, notFound } from "../lib/errors.js";
import { ProviderError } from "../providers/types.js";
import { type ProviderRow, toModel } from "./serialize.js";

/**
 * The hub's guess when a model is added without a purpose: names that say the model makes pictures
 * ("gpt-image-2", "dall-e-3", "imagen-4", "flux-…") are image models, everything else answers in threads.
 */
export function guessPurpose(name: string): ModelPurpose {
  const own = (name.split("/").pop() ?? name).toLowerCase();
  return /(^|[-_.])image([-_.]|$)|^dall-e|^imagen|^flux|^stable-diffusion/.test(own) ? "image" : "chat";
}

/** purpose: only models for that use (GET /models lists the ones a bot can answer with). */
export async function listModels(db: DbOrTx, opts: { onlyUsable: boolean; purpose?: ModelPurpose }): Promise<Model[]> {
  const rows = await db
    .select({ model: models, provider: providers })
    .from(models)
    .innerJoin(providers, eq(providers.id, models.providerId))
    .orderBy(asc(providers.name), asc(models.displayName));
  return rows
    .filter((r) => !opts.onlyUsable || (r.model.enabled && r.provider.enabled))
    .filter((r) => !opts.purpose || r.model.purpose === opts.purpose)
    .map((r) => toModel(r.model, r.provider.name));
}

export async function loadProvider(db: DbOrTx, id: string): Promise<ProviderRow> {
  const [row] = await db.select().from(providers).where(eq(providers.id, id));
  if (!row) throw notFound("Leverantören");
  return row;
}

export function encryptKey(ctx: AppContext, apiKey: string | null | undefined): string | null | undefined {
  if (apiKey === undefined) return undefined;
  return apiKey === null ? null : encryptSecret(apiKey, ctx.config.secretsKey);
}

export async function createModel(db: DbOrTx, input: CreateModelRequest): Promise<Model> {
  const provider = await loadProvider(db, input.providerId);
  const [row] = await db
    .insert(models)
    .values({
      providerId: provider.id,
      name: input.name,
      displayName: input.displayName ?? input.name,
      inputPricePerMTok: input.inputPricePerMTok ?? 0,
      outputPricePerMTok: input.outputPricePerMTok ?? 0,
      enabled: input.enabled ?? true,
      purpose: input.purpose ?? guessPurpose(input.name),
      supportsImages: input.supportsImages ?? false,
      ...(input.vendor !== undefined ? { vendor: input.vendor, vendorSet: true } : {}),
      promptCaching: input.promptCaching ?? false,
      cachedInputPricePerMTok: input.cachedInputPricePerMTok ?? null,
      reasoningEffort: input.reasoningEffort ?? null,
    })
    .onConflictDoUpdate({
      target: [models.providerId, models.name],
      set: {
        // Never an empty SET (a model added again with only its name): the name is written back unchanged.
        name: input.name,
        ...(input.displayName ? { displayName: input.displayName } : {}),
        ...(input.inputPricePerMTok !== undefined ? { inputPricePerMTok: input.inputPricePerMTok } : {}),
        ...(input.outputPricePerMTok !== undefined ? { outputPricePerMTok: input.outputPricePerMTok } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...(input.purpose !== undefined ? { purpose: input.purpose } : {}),
        ...(input.supportsImages !== undefined ? { supportsImages: input.supportsImages } : {}),
        ...(input.vendor !== undefined ? { vendor: input.vendor, vendorSet: true } : {}),
        ...(input.promptCaching !== undefined ? { promptCaching: input.promptCaching } : {}),
        ...(input.cachedInputPricePerMTok !== undefined ? { cachedInputPricePerMTok: input.cachedInputPricePerMTok } : {}),
        ...(input.reasoningEffort !== undefined ? { reasoningEffort: input.reasoningEffort } : {}),
      },
    })
    .returning();
  return toModel(row!, provider.name);
}

export async function updateModel(db: DbOrTx, id: string, patch: UpdateModelRequest): Promise<Model> {
  const { vendor, ...rest } = patch;
  const set = {
    ...rest,
    ...(vendor === "auto" ? { vendor: null, vendorSet: false } : vendor !== undefined ? { vendor, vendorSet: true } : {}),
  };
  const [row] = Object.keys(set).length
    ? await db.update(models).set(set).where(eq(models.id, id)).returning()
    : await db.select().from(models).where(eq(models.id, id));
  if (!row) throw notFound("Modellen");
  const provider = await loadProvider(db, row.providerId);
  return toModel(row, provider.name);
}

/** Calls the provider's GET /models and adds the models we do not have yet (prices 0). */
export async function syncModels(ctx: AppContext, providerId: string, family?: "claude") {
  const provider = await loadProvider(ctx.db, providerId);
  if (provider.kind !== "openai-compatible") {
    throw new AppError(400, "bad_request", "Den inbyggda demoleverantören har inga modeller att hämta.");
  }
  if (family === "claude") {
    if (!isCliProxy(provider.name)) throw new AppError(400, "bad_request", "Hämta Claude är tillgängligt för CLIProxy.");
    if (!provider.enabled) throw new AppError(400, "bad_request", "Aktivera leverantören innan du hämtar Claude.");
  }
  let names: string[];
  try {
    names = await ctx.providers.openAICompatible(provider).listModels();
  } catch (err) {
    if (family && err instanceof ProviderError) {
      // The upstream error body may echo the caller's credentials.
      throw new AppError(502, "provider_error", err.kind === "auth"
        ? "CLIProxy nekade åtkomst. Kontrollera leverantörens API-nyckel."
        : "Kunde inte hämta modeller från CLIProxy. Försök igen om en stund.");
    }
    if (err instanceof ProviderError) throw new AppError(502, "provider_error", err.message);
    throw err;
  }
  const offered = new Set(family ? names.filter(isClaudeChatModel) : names);
  if (family && !offered.size) return { added: 0, existing: 0, models: [] };
  // A concurrent sync may already have registered a model.
  // Count actual inserts, never change an existing model's prices, purpose or enabled flag.
  const entries = [...offered].map(name => ({ providerId, name, displayName: name, purpose: guessPurpose(name) }));
  let added = 0;
  for (let i = 0; i < entries.length; i += 500) {
    const inserted = await ctx.db.insert(models).values(entries.slice(i, i + 500)).onConflictDoNothing().returning({ id: models.id });
    added += inserted.length;
  }
  const rows = await ctx.db.select().from(models).where(eq(models.providerId, providerId)).orderBy(asc(models.displayName));
  const synced = rows.filter(m => !family || offered.has(m.name)).map(m => toModel(m, provider.name));
  return { added, existing: offered.size - added, models: synced };
}
