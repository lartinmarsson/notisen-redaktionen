import { configFromEnv, loadDotEnv } from "../config.js";
import { createDatabase } from "./client.js";
import { seed } from "./seed.js";

loadDotEnv();
const config = configFromEnv();
const database = createDatabase(config.databaseUrl);
try {
  await seed(database.db, config, (m) => console.log(m));
  console.log("Seed klar.");
} finally {
  await database.close();
}
