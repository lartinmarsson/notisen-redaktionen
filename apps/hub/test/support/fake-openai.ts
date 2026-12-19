import http from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeRequest {
  headers: http.IncomingHttpHeaders;
  body: Record<string, any>;
}

/** A 1×1 PNG. */
export const TINY_PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/** A local OpenAI-compatible server. Behaviour is chosen by the requested model name. */
export async function startFakeOpenAI(): Promise<{ baseUrl: string; requests: FakeRequest[]; close(): Promise<void> }> {
  const requests: FakeRequest[] = [];
  const sse = (res: http.ServerResponse, chunks: unknown[], opts: { done?: boolean; cut?: boolean } = {}) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
    if (opts.cut) {
      // Give the client time to read what was sent, then drop the connection.
      setTimeout(() => res.socket?.destroy(), 30);
      return;
    }
    if (opts.done !== false) res.write("data: [DONE]\n\n");
    res.end();
  };
  const delta = (d: Record<string, unknown>, finish: string | null = null) => ({
    choices: [{ index: 0, delta: d, finish_reason: finish }],
  });
  const usage = (p: number, c: number) => ({ choices: [], usage: { prompt_tokens: p, completion_tokens: c } });

  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      if (req.method === "GET" && req.url === "/v1/models") {
        if (req.headers.authorization !== "Bearer good-key") {
          res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "bad key" } }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: [{ id: "fake-plain" }, { id: "fake-tools" }, { id: "fake-nousage" }] }));
        return;
      }
      if (req.method === "POST" && req.url === "/v1/images/generations") {
        const body = JSON.parse(raw) as Record<string, any>;
        requests.push({ headers: req.headers, body });
        const json = (status: number, payload: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(payload));
        if (req.headers.authorization !== "Bearer good-key") return void json(401, { error: { message: "Incorrect API key provided" } });
        switch (body.model) {
          case "fake-image-limit":
            res.writeHead(429, { "content-type": "application/json", "retry-after": "120" })
              .end(JSON.stringify({ error: { code: "model_cooldown", message: "provider detail" } }));
            return;
          case "gpt-image-test":
            return void json(200, { created: 1, data: [{ b64_json: TINY_PNG_B64 }] });
          case "fake-image-url":
            // A provider that answers with an address: the hub never fetches it.
            return void json(200, { created: 1, data: [{ url: "http://127.0.0.1:1/bild.png" }] });
          case "fake-image-text":
            return void json(200, { created: 1, data: [{ b64_json: Buffer.from("<html>inte en bild</html>").toString("base64") }] });
          case "fake-image-refused":
            return void json(400, { error: { message: "Your request was rejected by the safety system." } });
          default:
            return void json(404, { error: { message: "no such model" } });
        }
      }
      if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
        res.writeHead(404).end();
        return;
      }
      const body = JSON.parse(raw) as Record<string, any>;
      requests.push({ headers: req.headers, body });
      if (req.headers.authorization !== "Bearer good-key") {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Incorrect API key provided" } }));
        return;
      }
      const lastRole = body.messages.at(-1)?.role;
      switch (body.model) {
        case "fake-plain":
          return sse(res, [delta({ role: "assistant", content: "" }), delta({ content: "Hej " }), delta({ content: "från " }), delta({ content: "fejkservern." }), delta({}, "stop"), usage(42, 7)]);
        case "fake-openrouter":
          // OpenRouter's usage: the call's cost and cached tokens (M6 step C).
          return sse(res, [
            delta({ content: "Cachat." }),
            delta({}, "stop"),
            {
              choices: [],
              usage: { prompt_tokens: 1000, completion_tokens: 10, cost: 0.00123, prompt_tokens_details: { cached_tokens: 800, cache_write_tokens: 0 } },
            },
          ]);
        case "fake-no-effort":
          // Speed: a model that refuses reasoning_effort (HTTP 400) but answers without it.
          if ("reasoning_effort" in body) {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: { message: "Unrecognized request argument supplied: reasoning_effort" } }));
            return;
          }
          return sse(res, [delta({ content: "Utan tänkande." }), delta({}, "stop"), usage(20, 3)]);
        case "fake-nousage":
          return sse(res, [delta({ content: "Utan " }), delta({ content: "usage." }), delta({}, "stop")]);
        case "fake-fragmented":
          return sse(res, [
            delta({ tool_calls: [{ index: 0, id: "call_abc", type: "function", function: { name: "get_current", arguments: "" } }] }),
            delta({ tool_calls: [{ index: 0, function: { name: "_time", arguments: '{"tz"' } }] }),
            delta({ tool_calls: [{ index: 0, function: { arguments: ':"Europe/' } }] }),
            delta({ tool_calls: [{ index: 0, function: { arguments: 'Stockholm"}' } }] }),
            delta({}, "tool_calls"),
            usage(10, 5),
          ]);
        case "fake-tools":
          if (lastRole === "tool") {
            return sse(res, [delta({ content: "Båda verktygen är klara." }), delta({}, "stop"), usage(80, 6)]);
          }
          return sse(res, [
            delta({ content: "Jag kollar." }),
            delta({ tool_calls: [{ index: 0, id: "call_1", function: { name: "get_current_time", arguments: "{}" } }] }),
            delta({ tool_calls: [{ index: 1, id: "call_2", function: { name: "list_files", arguments: '{"pa' } }] }),
            delta({ tool_calls: [{ index: 1, function: { arguments: 'th":""}' } }] }),
            delta({}, "tool_calls"),
            usage(50, 12),
          ]);
        case "fake-cut":
          return sse(res, [delta({ content: "Det här svaret " }), delta({ content: "bryts mitt" })], { cut: true });
        case "fake-error-chunk":
          // OpenRouter: HTTP 200, then an error inside the stream.
          return sse(res, [{ error: { code: 502, message: "Overloaded" } }], { done: false });
        case "fake-length":
          return sse(res, [delta({ content: "Ett långt svar som" }), delta({}, "length"), usage(10, 4096)]);
        case "fake-429":
          res.writeHead(429, { "content-type": "application/json", "retry-after": "2" }).end(JSON.stringify({ error: { message: "rate limited" } }));
          return;
        case "fake-context":
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: "This model's maximum context length is 128000 tokens. However, your messages resulted in 130000 tokens." } }));
          return;
        case "fake-silent":
          // Never answers (the connection stays open).
          return;
        case "fake-stall":
          // Starts the answer, then goes quiet.
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.write(`data: ${JSON.stringify(delta({ tool_calls: [{ index: 0, id: "c1", function: { name: "get_current_time", arguments: "" } }] }))}\n\n`);
          return;
        case "fake-500":
          res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "overloaded" } }));
          return;
        default:
          res.writeHead(404).end(JSON.stringify({ error: { message: "no such model" } }));
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}
