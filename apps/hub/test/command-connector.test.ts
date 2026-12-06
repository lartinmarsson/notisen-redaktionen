import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ChatMessage } from "../src/providers/types.js";
import { enable, review, toolCall } from "./support/connectors.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), "support", "fake-stdio-server.mjs");

let t: TestHub;
let martin: Client;
let fredrik: Client;

beforeAll(async () => {
  t = await startHub();
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
});
afterAll(() => t.close());
beforeEach(() => t.script.reset());

const lastToolResult = (msgs: ChatMessage[]) =>
  [...msgs].reverse().find((m): m is Extract<ChatMessage, { role: "tool" }> => m.role === "tool")!.content;

describe("command (stdio) connectors", () => {
  it("runs a local server per person with that person's key in the environment", async () => {
    const res = await martin.post("/admin/connectors", {
      name: `Lokal ${Date.now()}`,
      kind: "command",
      auth: { mode: "user_secret", secretLabel: "Nyckel" },
      command: { command: process.execPath, args: [SERVER], env: { STATIC_VALUE: "delad-hemlighet" }, userSecretEnv: "FAKE_KEY" },
    });
    expect(res.status).toBe(201);
    const connector = res.body.connector;
    expect(connector.command).toMatchObject({ command: process.execPath, envNames: ["STATIC_VALUE"], userSecretEnv: "FAKE_KEY" });
    expect(JSON.stringify(connector)).not.toContain("delad-hemlighet");

    const mBot = await martin.createBot(t);
    await enable(martin, mBot.id, connector.id, "read", "martins-nyckel");
    expect((await martin.post(`/admin/connectors/${connector.id}/sync`)).status).toBe(200);
    await review(martin, connector.id, "whoami", { toolClass: "read", categories: [] });
    const fBot = await fredrik.createBot(t);
    await enable(fredrik, fBot.id, connector.id, "read", "fredriks-nyckel");

    t.script.push(toolCall(`${connector.slug}__whoami`), { text: "Ok." });
    await martin.waitForRun((await martin.send(mBot.id, "Vem?")).runId!);
    const m = lastToolResult(t.script.requests.at(-1)!);
    t.script.push(toolCall(`${connector.slug}__whoami`), { text: "Ok." });
    await fredrik.waitForRun((await fredrik.send(fBot.id, "Vem?")).runId!);
    const f = lastToolResult(t.script.requests.at(-1)!);
    expect(m).toContain("nyckel=martins-nyckel statisk=delad-hemlighet");
    expect(f).toContain("nyckel=fredriks-nyckel statisk=delad-hemlighet");
    expect(/pid=(\d+)/.exec(m)![1]).not.toBe(/pid=(\d+)/.exec(f)![1]);

    // Disconnecting closes that person's process.
    expect(t.hub.ctx.connectors.pool.has(connector.id, fredrik.user.id)).toBe(true);
    await fredrik.del(`/connectors/${connector.id}/connection`);
    expect(t.hub.ctx.connectors.pool.has(connector.id, fredrik.user.id)).toBe(false);
  });

  it("only supports no sign-in or a personal key, and is refused when the hub has commands turned off", async () => {
    const bad = await martin.post("/admin/connectors", {
      name: `Fel ${Date.now()}`,
      kind: "command",
      auth: { mode: "oauth" },
      command: { command: process.execPath, args: [SERVER] },
    });
    expect(bad.status).toBe(400);
    t.hub.ctx.config.connectors.commandsEnabled = false;
    const off = await martin.post("/admin/connectors", {
      name: `Av ${Date.now()}`,
      kind: "command",
      auth: { mode: "none" },
      command: { command: process.execPath, args: [SERVER] },
    });
    expect(off.status).toBe(403);
    expect(off.body.error.message).toContain("CONNECTOR_COMMANDS_ENABLED");
    t.hub.ctx.config.connectors.commandsEnabled = true;
  });
});
