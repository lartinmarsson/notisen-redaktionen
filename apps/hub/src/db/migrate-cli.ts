import { configFromEnv, loadDotEnv } from "../config.js";
import { createDatabase } from "./client.js";
import { runMigrations } from "./migrate.js";

loadDotEnv();
const config = configFromEnv();
const database = createDatabase(config.databaseUrl);
try {
  await runMigrations(database.db);
  console.log("Migreringar klara.");
} finally {
  await database.close();
}
