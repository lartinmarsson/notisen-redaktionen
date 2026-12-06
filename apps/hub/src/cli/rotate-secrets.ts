import { configFromEnv, loadDotEnv } from "../config.js";
import { createDatabase } from "../db/client.js";
import { RotationError, rotateSecrets } from "../db/rotate-secrets.js";

/**
 * M7: `pnpm --filter hub secrets:rotate` (in the image: `node dist/rotate-secrets.js`).
 * SECRETS_KEY is the current key, NEW_SECRETS_KEY the new one. Stop the hub first, run this, then
 * replace SECRETS_KEY with the new key and start the hub. See docs/drift.md.
 */
loadDotEnv();
const config = configFromEnv();
const raw = process.env.NEW_SECRETS_KEY ?? "";
const newKey = Buffer.from(raw, "base64");
if (!raw || newKey.length !== 32) {
  console.error("NEW_SECRETS_KEY saknas eller är inte 32 byte i base64. Skapa en med: openssl rand -base64 32");
  process.exit(1);
}
const database = createDatabase(config.databaseUrl);
try {
  const out = await rotateSecrets(database.db, config.secretsKey, newKey);
  const total = Object.values(out.rotated).reduce((a, b) => a + b, 0);
  for (const [table, n] of Object.entries(out.rotated)) if (n) console.log(`${table}: ${n}`);
  console.log(`Klart: ${total} hemligheter krypterades om med den nya nyckeln (${out.alreadyNew} använde den redan).`);
  console.log("Byt nu SECRETS_KEY till den nya nyckeln och starta hubben.");
} catch (err) {
  console.error(err instanceof RotationError ? `Inget ändrades: ${err.message}` : err);
  process.exitCode = 1;
} finally {
  await database.close();
}
