import { expect, it, vi } from "vitest";
import { authHint } from "../src/connectors/oauth.js";
import type { ConnectorNet } from "../src/connectors/net.js";

it("detects explicit MCP challenges with one anonymous request and makes no guess from a bare Bearer", async () => {
  const request = vi.fn<ConnectorNet["request"]>();
  const net: ConnectorNet = {
    lookup: async () => [{ address: "203.0.113.8", family: 4 }],
    isPublic: () => true,
    request,
  };
  const url = "https://service.test/mcp";
  const challenge = (value: string) => new Response(null, { status: 401, headers: { "www-authenticate": value } });
  request.mockResolvedValueOnce(challenge('Bearer resource_metadata="https://service.test/meta"'));
  expect(await authHint(url, net)).toBe("oauth");
  expect(request).toHaveBeenCalledTimes(1);
  const init = request.mock.calls[0]![2]!;
  expect(new Headers(init.headers).has("authorization")).toBe(false);
  expect(JSON.parse(String(init.body)).method).toBe("initialize");
  request.mockResolvedValueOnce(challenge("ApiKey"));
  expect(await authHint(url, net)).toBe("key");
  request.mockResolvedValueOnce(challenge("Bearer"));
  expect(await authHint(url, net)).toBe("unknown");
  request.mockResolvedValueOnce(new Response(null, { status: 200 }));
  expect(await authHint(url, net)).toBe("unknown");
  for (const raw of [url + "?token=hidden", "https://user:pass@service.test", "http://service.test"]) {
    expect(await authHint(raw, net)).toBe("unknown");
  }
  expect(await authHint(url, { ...net, isPublic: () => false })).toBe("unknown");
  expect(request).toHaveBeenCalledTimes(4);
});
