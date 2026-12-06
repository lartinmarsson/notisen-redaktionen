import path from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type pg from "pg";
import type { Db } from "./client.js";

export const migrationsFolder = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../drizzle",
);

/** M7: one migration runner at a time, whatever starts it (pg_advisory_lock; the key is arbitrary but fixed). */
const MIGRATION_LOCK_KEY = 72_610_471;

export async function runMigrations(db: Db, opts: { folder?: string; lockPool?: pg.Pool } = {}): Promise<void> {
  const folder = opts.folder ?? migrationsFolder;
  if (!opts.lockPool) {
    await migrate(db, { migrationsFolder: folder });
    return;
  }
  // The lock is held on one connection for the whole run; a second runner waits here and then finds
  // nothing left to do.
  const client = await opts.lockPool.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
    try {
      await migrate(db, { migrationsFolder: folder });
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]);
    }
  } finally {
    client.release();
  }
}
