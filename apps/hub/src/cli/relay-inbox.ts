import { z } from "zod";
import { configFromEnv, loadDotEnv } from "../config.js";
import { createDatabase } from "../db/client.js";
import { connectRelayInbox, RelaySetupError } from "../automation/relay-subscription.js";

// Server operator entrypoint. No secrets in arguments or output.
const [mode, botId, ownerName, botName] = process.argv.slice(2);
if ((mode !== "check" && mode !== "register") || !botId || !z.uuid().safeParse(botId).success || !ownerName || !botName) {
  throw new Error("relay-inbox check|register <bot-id> <ägarens namn> <botens namn>");
}
loadDotEnv();
const config = configFromEnv();
const database = createDatabase(config.databaseUrl);
try {
  console.log(await connectRelayInbox(database.db, config, { botId, ownerName, botName, register: mode === "register" }));
} catch (error) {
  console.error(error instanceof RelaySetupError ? error.message :
    error instanceof z.ZodError ? "Relay svarade med oväntat format på " + error.issues.map(i => i.path.join(".")).slice(0, 3).join(", ") :
    "Registreringen kunde inte verifieras. Kontrollera anslutningen och kör check före nytt försök.");
  process.exitCode = 1;
} finally {
  await database.close();
}
