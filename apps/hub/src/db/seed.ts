import { existsSync, readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Config } from "../config.js";
import { encryptSecret } from "../lib/crypto.js";
import type { Db } from "./client.js";
import { models, providers, settings, users } from "./schema.js";

export const SEED_USERS = [
  { name: "Martin", email: "martin@redaktionen.local", role: "admin" as const },
  { name: "Fredrik", email: "fredrik@redaktionen.local", role: "member" as const },
  { name: "Kristoffer", email: "kristoffer@redaktionen.local", role: "member" as const },
];

export const DEMO_PROVIDER_NAME = "Demo";
export const DEMO_MODEL_NAME = "demo";
export const DEMO_MODEL_DISPLAY = "Demo (utan nyckel)";
/** M6 (L-02): a second demo provider, so the independent review (another provider) can be tried without keys. */
export const DEMO_REVIEW_PROVIDER_NAME = "Demo-granskare";
export const DEMO_REVIEW_MODEL_NAME = "demo-granskare";
export const DEMO_REVIEW_MODEL_DISPLAY = "Demogranskare (utan nyckel)";

/** Format of the git-ignored providers.local.json (see providers.example.json). */
const ProvidersFileSchema = z.object({
  providers: z.array(
    z.object({
      name: z.string().min(1),
      baseUrl: z.url(),
      apiKey: z.string().min(1).nullable().optional(),
      enabled: z.boolean().default(true),
      models: z
        .array(
          z.object({
            name: z.string().min(1),
            displayName: z.string().optional(),
            inputPricePerMTok: z.number().min(0).default(0),
            outputPricePerMTok: z.number().min(0).default(0),
            enabled: z.boolean().default(true),
          }),
        )
        .default([]),
    }),
  ),
});

async function upsertModel(
  db: Db,
  providerId: string,
  m: { name: string; displayName?: string; inputPricePerMTok: number; outputPricePerMTok: number; enabled: boolean },
) {
  await db
    .insert(models)
    .values({ providerId, ...m, displayName: m.displayName ?? m.name })
    .onConflictDoUpdate({
      target: [models.providerId, models.name],
      set: {
        displayName: m.displayName ?? m.name,
        inputPricePerMTok: m.inputPricePerMTok,
        outputPricePerMTok: m.outputPricePerMTok,
        enabled: m.enabled,
      },
    });
}

/** Idempotent: users, the built-in demo model (dev), and providers from providers.local.json. */
export async function seed(db: Db, config: Config, log: (msg: string) => void = () => {}): Promise<void> {
  for (const u of SEED_USERS) {
    await db.insert(users).values(u).onConflictDoNothing({ target: users.email });
  }
  log(`Användare: ${SEED_USERS.map((u) => u.name).join(", ")}`);

  if (config.authMode === "dev") {
    const [demo] = await db
      .insert(providers)
      .values({ name: DEMO_PROVIDER_NAME, kind: "mock" })
      .onConflictDoUpdate({ target: providers.name, set: { kind: "mock" } })
      .returning();
    await upsertModel(db, demo!.id, {
      name: DEMO_MODEL_NAME,
      displayName: DEMO_MODEL_DISPLAY,
      inputPricePerMTok: 0,
      outputPricePerMTok: 0,
      enabled: true,
    });
    log(`Modell: ${DEMO_MODEL_DISPLAY}`);
    const [reviewer] = await db
      .insert(providers)
      .values({ name: DEMO_REVIEW_PROVIDER_NAME, kind: "mock" })
      .onConflictDoUpdate({ target: providers.name, set: { kind: "mock" } })
      .returning();
    await upsertModel(db, reviewer!.id, {
      name: DEMO_REVIEW_MODEL_NAME,
      displayName: DEMO_REVIEW_MODEL_DISPLAY,
      inputPricePerMTok: 0,
      outputPricePerMTok: 0,
      enabled: true,
    });
    const [reviewModel] = await db.select({ id: models.id }).from(models).where(eq(models.providerId, reviewer!.id));
    // The demo reviewer is the default review model until an admin chooses (an explicit choice, also "none", stays).
    if (reviewModel) await db.insert(settings).values({ key: "defaultReviewModelId", value: reviewModel.id }).onConflictDoNothing();
    log(`Granskningsmodell: ${DEMO_REVIEW_MODEL_DISPLAY}`);
  }

  if (existsSync(config.providersFile)) {
    const file = ProvidersFileSchema.parse(JSON.parse(readFileSync(config.providersFile, "utf8")));
    for (const p of file.providers) {
      const apiKeyEncrypted = p.apiKey ? encryptSecret(p.apiKey, config.secretsKey) : null;
      const [row] = await db
        .insert(providers)
        .values({ name: p.name, kind: "openai-compatible", baseUrl: p.baseUrl, apiKeyEncrypted, enabled: p.enabled })
        .onConflictDoUpdate({
          target: providers.name,
          set: { baseUrl: p.baseUrl, apiKeyEncrypted, enabled: p.enabled, updatedAt: new Date() },
        })
        .returning();
      for (const m of p.models) await upsertModel(db, row!.id, m);
      log(`Leverantör: ${p.name} (${p.models.length} modeller)`);
    }
  } else {
    log(`Ingen ${config.providersFile} – hoppar över egna leverantörer.`);
  }
}

export async function findUserByEmail(db: Db, email: string) {
  const [u] = await db.select().from(users).where(eq(users.email, email));
  return u;
}
