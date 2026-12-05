import { buildApp } from "./app.js";
import { configFromEnv, loadDotEnv } from "./config.js";

loadDotEnv();
const config = configFromEnv();
const { app } = await buildApp({ config, logger: true });

const shutdown = async (signal: string) => {
  app.log.info(`${signal}: stänger hubben`);
  await app.close();
  process.exit(0);
};
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

await app.listen({ host: config.host, port: config.port });
