import http from "node:http";
import type { AddressInfo } from "node:net";

/** What the fake server was asked, for assertions. */
export type FakeCall = { path: string; authorization: string | undefined; model?: string; stream?: boolean };

export const FAKE_KEY = "fejk-nyckel-7f3a9c";
export const FAKE_REPLY = ["Hej ", "från ", "fejkservern ", "i e2e-testet."];
export const FAKE_USAGE = { prompt_tokens: 42, completion_tokens: 7 };

/**
 * A tiny OpenAI-compatible provider for the e2e tests: GET /v1/models and a streamed
 * POST /v1/chat/completions (server-sent events, with a final usage chunk, as with
 * stream_options.include_usage). Requests without the right Bearer key get 401.
 */
export async function startFakeOpenAI(): Promise<{ baseUrl: string; calls: FakeCall[]; close(): Promise<void> }> {
  const calls: FakeCall[] = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c: Buffer) => (raw += c.toString("utf8")));
    req.on("end", () => {
      const authorization = req.headers.authorization;
      const authorized = authorization === `Bearer ${FAKE_KEY}`;
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };

      if (req.method === "GET" && req.url === "/v1/models") {
        calls.push({ path: "/v1/models", authorization });
        if (!authorized) return json(401, { error: { message: "Incorrect API key provided" } });
        return json(200, { object: "list", data: [{ id: "fejk-snabb", object: "model" }, { id: "fejk-stor", object: "model" }] });
      }
      if (req.method === "POST" && req.url === "/v1/chat/completions") {
        const body = JSON.parse(raw || "{}") as { model?: string; stream?: boolean };
        calls.push({ path: "/v1/chat/completions", authorization, model: body.model, stream: body.stream });
        if (!authorized) return json(401, { error: { message: "Incorrect API key provided" } });
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        const chunk = (choices: unknown[], extra: Record<string, unknown> = {}) =>
          `data: ${JSON.stringify({ id: "chatcmpl-fejk", object: "chat.completion.chunk", model: body.model, choices, ...extra })}\n\n`;
        const parts = [
          chunk([{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }]),
          ...FAKE_REPLY.map((t) => chunk([{ index: 0, delta: { content: t }, finish_reason: null }])),
          chunk([{ index: 0, delta: {}, finish_reason: "stop" }]),
          chunk([], { usage: { ...FAKE_USAGE, total_tokens: FAKE_USAGE.prompt_tokens + FAKE_USAGE.completion_tokens } }),
          "data: [DONE]\n\n",
        ];
        // Stream for real: one chunk at a time, so the app shows the reply growing.
        let i = 0;
        const next = () => {
          if (i < parts.length) {
            res.write(parts[i++]);
            setTimeout(next, 60);
          } else res.end();
        };
        return next();
      }
      json(404, { error: { message: "Not found" } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    calls,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
