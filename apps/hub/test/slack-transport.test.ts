import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SlackConfig } from "../src/config.js";
import { type FakeSlack, startFakeSlack } from "../src/slack/fake/server.js";
import { type SlackEnvelope, SocketModeTransport } from "../src/slack/transport.js";

async function until(fn: () => boolean, ms = 5000, what = "condition"): Promise<void> {
  const deadline = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** Socket Mode's idle watchdog: a connection that goes silent (half-open) is replaced. */
describe("Slack Socket Mode: idle watchdog", () => {
  let fake: FakeSlack;
  beforeAll(async () => {
    fake = await startFakeSlack();
  });
  afterAll(async () => {
    await fake.close();
  });

  function transport(idleTimeoutMs: number) {
    const app = fake.state.createApp({ name: "Vakten" });
    const config: SlackConfig = {
      apiBase: fake.apiBase,
      reconnectBaseMs: 50,
      reconnectMaxMs: 200,
      idleTimeoutMs,
      requestTtlMs: 3_600_000,
      maxRetries: 0,
      maxRetryAfterMs: 50,
    };
    const envelopes: SlackEnvelope[] = [];
    const statuses: string[] = [];
    const tr = new SocketModeTransport(config, app.appToken, {
      onEnvelope: (e) => envelopes.push(e),
      onStatus: (s) => statuses.push(s),
    });
    const event = (id: string) =>
      fake.state.send(app.appId, { type: "events_api", envelope_id: id, payload: { event: { type: "message", text: id } } });
    return { app, tr, envelopes, statuses, event };
  }

  it("a silent connection is closed and replaced; events reach the new one", async () => {
    const { app, tr, envelopes, statuses, event } = transport(500);
    tr.start();
    try {
      await until(() => statuses.includes("connected"), 5000, "connected");
      const connectsBefore = fake.state.calls.filter((c) => c.method === "apps.connections.open").length;
      // The TCP connection dies without a close: whatever Slack sends is lost.
      fake.state.mute(app.appId);
      event("borta");
      await until(() => fake.state.calls.filter((c) => c.method === "apps.connections.open").length > connectsBefore, 5000, "reconnect");
      await until(() => statuses.filter((s) => s === "connected").length >= 2, 5000, "connected again");
      expect(fake.state.connectedCount(app.appId)).toBe(1);
      // The swap is quiet: no "connecting" between the two "connected".
      expect(statuses.slice(statuses.indexOf("connected"))).not.toContain("connecting");
      event("framme");
      await until(() => envelopes.some((e) => e.envelopeId === "framme"), 5000, "event on the new connection");
      expect(envelopes.some((e) => e.envelopeId === "borta")).toBe(false);
      expect(fake.state.acks.has("framme")).toBe(true);
    } finally {
      await tr.stop();
    }
  });

  it("a connection that keeps hearing from Slack is left alone", async () => {
    const { tr, statuses, envelopes, event } = transport(400);
    tr.start();
    try {
      await until(() => statuses.includes("connected"), 5000, "connected");
      const connectsBefore = fake.state.calls.filter((c) => c.method === "apps.connections.open").length;
      for (let i = 0; i < 10; i++) {
        event(`e${i}`);
        await new Promise((r) => setTimeout(r, 120));
      }
      expect(envelopes).toHaveLength(10);
      expect(fake.state.calls.filter((c) => c.method === "apps.connections.open").length).toBe(connectsBefore);
      expect(statuses.filter((s) => s === "connected")).toHaveLength(1);
    } finally {
      await tr.stop();
    }
  });
});
