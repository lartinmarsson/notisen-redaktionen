import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  InvalidClientError,
  InvalidGrantError,
  ServerError,
  TemporarilyUnavailableError,
  TooManyRequestsError,
  UnauthorizedClientError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isRefreshRejected, OAuthClientRejectedError, OAuthSetupError, withTimeout } from "../src/connectors/oauth.js";

describe("which refresh failures force a new sign-in", () => {
  it("only invalid_grant, invalid_client, unauthorized_client and the web-API rejections", () => {
    expect(isRefreshRejected(new InvalidGrantError("revoked"))).toBe(true);
    expect(isRefreshRejected(new InvalidClientError("bad client"))).toBe(true);
    expect(isRefreshRejected(new UnauthorizedClientError("no"))).toBe(true);
    expect(isRefreshRejected(new OAuthSetupError("Tjänsten nekade inloggningen", "invalid_refresh_token"))).toBe(true);
    expect(isRefreshRejected(new OAuthClientRejectedError("Tjänsten godtog inte appen", "bad_client_secret"))).toBe(true);
  });

  it("outages, rate limits, timeouts and network failures are transient", () => {
    expect(isRefreshRejected(new ServerError("HTTP 503: <html>"))).toBe(false);
    expect(isRefreshRejected(new TemporarilyUnavailableError("later"))).toBe(false);
    expect(isRefreshRejected(new TooManyRequestsError("slow down"))).toBe(false);
    // A failed DNS lookup for a published address, or failed discovery, comes as a setup error without a code.
    expect(isRefreshRejected(new OAuthSetupError("Kunde inte slå upp inloggningsservern."))).toBe(false);
    expect(isRefreshRejected(new TypeError("fetch failed"))).toBe(false);
    expect(isRefreshRejected(new DOMException("The operation was aborted due to timeout", "TimeoutError"))).toBe(false);
    expect(isRefreshRejected(new Error("ratelimited"))).toBe(false);
  });
});

describe("OAuth requests have a time limit", () => {
  let server: Server;
  let url: string;
  beforeAll(async () => {
    server = createServer(() => {
      // Never answers.
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/token`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it("a hung request is aborted, also when the caller passes its own signal", async () => {
    const started = Date.now();
    await expect(withTimeout(fetch, 200)(url, { method: "POST" })).rejects.toThrow();
    const own = new AbortController();
    await expect(withTimeout(fetch, 200)(url, { signal: own.signal })).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(3000);
  });
});
