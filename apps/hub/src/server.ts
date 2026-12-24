import { buildApp } from "./app.js";
import { configFromEnv, loadDotEnv } from "./config.js";
import { watchBlockedLoop, watchHubDelays } from "./lib/hub-delays.js";

loadDotEnv();
const config = configFromEnv();
const { app, database } = await buildApp({ config, logger: true });
const stopWatching = watchHubDelays(database.pool, sample => app.log.warn(sample, "Hubben är fördröjd"));
const stopProbe = watchBlockedLoop(database.pool, () => app.log.warn("Separat övervakning av svarstid är inte tillgänglig"));
app.addHook("onClose", async () => { stopWatching(); await stopProbe(); });

/** Hard limit for a shutdown; app.close() is bounded step by step, this is the last resort. */
const SHUTDOWN_DEADLINE_MS = 10_000;
let closing = false;
const shutdown = async (signal: string) => {
  if (closing) {
    // A second signal: do not wait any longer.
    process.exit(1);
  }
  closing = true;
  app.log.info(`${signal}: stänger hubben`);
  const deadline = setTimeout(() => {
    app.log.error(`Hubben stängdes inte inom ${SHUTDOWN_DEADLINE_MS / 1000} s; avslutar processen.`);
    process.exit(1);
  }, SHUTDOWN_DEADLINE_MS);
  deadline.unref();
  try {
    await app.close();
  } catch (err) {
    app.log.error(err);
  }
  process.exit(0);
};
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

await app.listen({ host: config.host, port: config.port });
