import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { configFromEnv, isLoopbackHost } from "../src/config.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

const baseEnv = {
  DATABASE_URL: "postgres://x@127.0.0.1/x",
  SECRETS_KEY: randomBytes(32).toString("base64"),
  AUTH_MODE: "dev",
};

describe("dev login is never reachable from the network by accident", () => {
  it.each(["127.0.0.1", "127.1.2.3", "::1", "[::1]", "localhost"])("starts on loopback HOST=%s", (host) => {
    expect(isLoopbackHost(host)).toBe(true);
    expect(configFromEnv({ ...baseEnv, HOST: host }).host).toBe(host);
  });

  it.each(["0.0.0.0", "::", "192.168.1.10", "hub.example.com"])("refuses HOST=%s with a Swedish explanation", (host) => {
    expect(() => configFromEnv({ ...baseEnv, HOST: host })).toThrow(
      /AUTH_MODE=dev låter vem som helst logga in som vem som helst.*DEV_AUTH_ALLOW_REMOTE=true/s,
    );
  });

  it("starts on a network address only with DEV_AUTH_ALLOW_REMOTE=true", () => {
    const config = configFromEnv({ ...baseEnv, HOST: "0.0.0.0", DEV_AUTH_ALLOW_REMOTE: "true" });
    expect(config.host).toBe("0.0.0.0");
    expect(config.devAuthAllowRemote).toBe(true);
  });
});

describe("WebSocket origin check", () => {
  let t: TestHub;
  let martin: Client;
  beforeAll(async () => {
    t = await startHub();
    martin = await t.login("Martin");
  });
  afterAll(() => t.close());

  const connect = (headers: Record<string, string>) =>
    new Promise<{ opened: boolean; status?: number; first?: string }>((resolve) => {
      const ws = new WebSocket(`${t.baseUrl.replace("http", "ws")}/ws`, { headers });
      ws.on("message", (d) => {
        resolve({ opened: true, first: String(d) });
        ws.close();
      });
      ws.on("unexpected-response", (_req, res) => resolve({ opened: false, status: res.statusCode }));
      ws.on("error", () => resolve({ opened: false }));
    });

  it("accepts the web app's origin and clients without Origin", async () => {
    const withOrigin = await connect({ cookie: martin.cookie, origin: "http://localhost:3000" });
    expect(withOrigin.opened).toBe(true);
    expect(JSON.parse(withOrigin.first!).type).toBe("hello");
    const noOrigin = await connect({ cookie: martin.cookie });
    expect(noOrigin.opened).toBe(true);
  });

  it("rejects a handshake from another origin before upgrading", async () => {
    const res = await connect({ cookie: martin.cookie, origin: "http://evil.example" });
    expect(res).toMatchObject({ opened: false, status: 403 });
  });
});
