import { sql } from "drizzle-orm";
import { createDatabase } from "../../src/db/client.js";
import { runMigrations } from "../../src/db/migrate.js";
import { TEST_DATABASE_URL } from "./env.js";

/** Wipes the test database and migrates it from scratch once per test run. */
export default async function setup(): Promise<void> {
  if (process.env.MEMORY_SIM_ROUNDS || process.env.STRINGER_POLICY_ROUNDS) {
    const url = new URL(TEST_DATABASE_URL);
    if (!process.env.TEST_DATABASE_URL || !["127.0.0.1", "localhost"].includes(url.hostname) ||
        !/^\/[a-zA-Z0-9_]*memory[a-zA-Z0-9_]*_test$/.test(url.pathname) || url.search) {
      throw new Error("Simulation requires an explicit disposable local *memory*_test database.");
    }
  }
  const database = createDatabase(TEST_DATABASE_URL);
  try {
    await database.db.execute(sql`drop schema if exists public cascade`);
    await database.db.execute(sql`drop schema if exists drizzle cascade`);
    await database.db.execute(sql`create schema public`);
    await runMigrations(database.db);
  } finally {
    await database.close();
  }
}
