import { configFromEnv, loadDotEnv } from "../config.js";
import { createDatabase } from "./client.js";
import { migrationsFolder, runMigrations } from "./migrate.js";

loadDotEnv();
const config = configFromEnv();
const database = createDatabase(config.databaseUrl);
try {
  // M7: under an advisory lock, so two deploys (or a deploy and a developer) never migrate at once.
  await runMigrations(database.db, { folder: config.migrationsDir ?? migrationsFolder, lockPool: database.pool });
  console.log("Migreringar klara.");
} finally {
  await database.close();
}
