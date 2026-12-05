import { sql } from "drizzle-orm";
import { createDatabase } from "../../src/db/client.js";
import { runMigrations } from "../../src/db/migrate.js";
import { TEST_DATABASE_URL } from "./env.js";

/** Wipes the test database and migrates it from scratch once per test run. */
export default async function setup(): Promise<void> {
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
