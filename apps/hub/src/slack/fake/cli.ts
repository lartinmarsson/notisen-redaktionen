import { startFakeSlack } from "./server.js";

/**
 * Starts the fake Slack (M6 step B): `pnpm --filter hub fake-slack`. FAKE_SLACK_PORT (default 4010) and
 * FAKE_SLACK_HOST (default 127.0.0.1). Point the hub at it with SLACK_API_BASE=http://127.0.0.1:4010/api.
 */
const port = Number(process.env.FAKE_SLACK_PORT ?? 4010);
const host = process.env.FAKE_SLACK_HOST ?? "127.0.0.1";
const fake = await startFakeSlack({ port, host });
console.log(`Fejk-Slack lyssnar på ${fake.url} (SLACK_API_BASE=${fake.apiBase}, styrning under ${fake.url}/_fake/)`);
const stop = () => {
  void fake.close().then(() => process.exit(0));
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
