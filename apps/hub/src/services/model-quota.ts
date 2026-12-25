import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import path from "node:path";
import { eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { DbOrTx } from "../db/client.js";
import { settings } from "../db/schema.js";
import type { BotRow } from "./serialize.js";

const maxBytes = 32 * 1024;
const maxAgeMs = 2 * 60 * 60 * 1000;
const utc = z.iso.datetime({ offset: true }).refine(value => value.endsWith("Z") || value.endsWith("+00:00"));
const window = z.strictObject({
  remaining: z.number().min(0).max(100),
  resetAt: utc.nullable(),
}).nullable();
const snapshot = z.strictObject({
  measuredAt: utc,
  accounts: z.array(z.strictObject({
    provider: z.enum(["codex", "claude"]),
    slot: z.int().positive(),
    fiveHour: window,
    week: window,
  })),
}).refine(({ accounts }) => {
  const slots = { codex: new Set<number>(), claude: new Set<number>() };
  for (const { provider, slot } of accounts) {
    if (slots[provider].has(slot)) return false;
    slots[provider].add(slot);
  }
  return accounts.every(({ provider, slot }) => slot <= slots[provider].size);
});

export type ModelQuota = z.infer<typeof snapshot>;

// Keep the opt-in separate from provider and bot settings. A transferred bot
// must not inherit its former owner's quota decision.
type QuotaBot = Pick<BotRow, "id" | "ownerId">;
const routingKey = (bot: QuotaBot) => "quotaRouting:" + bot.id;

export async function quotaRoutingIds(db: DbOrTx, bots: QuotaBot[]): Promise<string[]> {
  if (!bots.length) return [];
  const rows = await db.select({ key: settings.key, value: settings.value }).from(settings)
    .where(inArray(settings.key, bots.map(routingKey)));
  const owners = new Map(rows.map(row => [row.key, row.value]));
  return bots.filter(bot => owners.get(routingKey(bot)) === bot.ownerId).map(bot => bot.id);
}

export async function quotaRoutingEnabled(db: DbOrTx, bot: QuotaBot): Promise<boolean> {
  return (await quotaRoutingIds(db, [bot])).length > 0;
}

export async function setQuotaRouting(db: DbOrTx, bot: QuotaBot, enabled: boolean): Promise<void> {
  const key = routingKey(bot);
  if (!enabled) {
    await db.delete(settings).where(eq(settings.key, key));
    return;
  }
  await db.insert(settings).values({ key, value: bot.ownerId })
    .onConflictDoUpdate({ target: settings.key, set: { value: bot.ownerId, updatedAt: sql`now()` } });
}

/** Optional, anonymized local snapshot. Fail closed without logging file contents or interrupting cooldowns. */
export async function readModelQuota(dataDir: string, now?: number): Promise<z.infer<typeof snapshot> | undefined> {
  try {
    const file = path.join(dataDir, "cli-proxy-quota.json");
    if (!(await lstat(path.resolve(dataDir))).isDirectory()) return;
    const entry = await lstat(file);
    if (!entry.isFile() || !entry.size || entry.size > maxBytes) return;
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      // Check the opened file too. Never perform an unbounded read if the producer replaces or grows it.
      const stat = await handle.stat();
      if (!stat.isFile() || stat.dev !== entry.dev || stat.ino !== entry.ino || stat.size !== entry.size) return;
      const bytes = Buffer.alloc(stat.size);
      for (let offset = 0; offset < bytes.length;) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) return;
        offset += bytesRead;
      }
      const after = await handle.stat();
      if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) return;
      const result = snapshot.safeParse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
      if (!result.success) return;
      const age = (now ?? Date.now()) - Date.parse(result.data.measuredAt);
      if (age >= 0 && age <= maxAgeMs) return result.data;
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}
