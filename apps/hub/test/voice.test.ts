import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { startHub } from "./support/harness.js";

it("requires a user, an enabled transcriber and valid audio and returns only a draft", async () => {
  const calls: string[] = [];
  const service = createServer(async (req, res) => {
    let parts = "";
    for await (const chunk of req) parts += chunk.toString();
    calls.push(parts);
    if (calls.length > 1) {
      res.writeHead(500);
      res.end("should never be exposed");
      return;
    }
    res.end(JSON.stringify({ text: " Fråga redaktören om Boden. " }));
  });
  service.listen(0, "127.0.0.1");
  await once(service, "listening");
  const t = await startHub();
  try {
    const client = await t.login("Martin");
    const api = client.baseUrl + "/voice/transcribe?format=webm&language=sv";
    const data = Buffer.concat([Buffer.from("1a45dfa3", "hex"), Buffer.alloc(20)]);
    const post = (body: Buffer, cookie = client.cookie) => fetch(api, {
      method: "POST", headers: { cookie, "content-type": "application/octet-stream" }, body: new Uint8Array(body),
    });
    expect((await client.get("/voice")).body.host).toBeNull();
    expect((await post(data)).status).toBe(400);
    const host = "127.0.0.1:" + (service.address() as AddressInfo).port;
    t.hub.ctx.config.transcription = { url: "http://" + host + "/v1/audio/transcriptions", model: "gpt-transcribe", apiKey: "test-secret" };
    expect((await client.get("/voice")).body).toEqual({ host });
    expect((await post(data, "")).status).toBe(401);
    expect((await post(Buffer.alloc(20))).status).toBe(400);
    expect(calls).toHaveLength(0);
    expect(await (await post(data)).json()).toEqual({ text: "Fråga redaktören om Boden." });
    expect(calls[0]).toContain("languages[]");
    expect(calls[0]).toContain("sv");
    expect(calls[0]).toContain("dictation.webm");
    expect(calls[0]).not.toContain("test-secret");
    const failed = await post(data);
    expect(failed.status).toBe(502);
    expect(await failed.text()).not.toContain("should never be exposed");
    expect(t.script.requests).toHaveLength(0);
  } finally { await t.close(); service.close(); }
});
