import http from "node:http";
import type { AddressInfo } from "node:net";

/** What the fake server was asked, for assertions. */
export type FakeCall = {
  path: string;
  authorization: string | undefined;
  model?: string;
  stream?: boolean;
  tool?: string;
  arguments?: string;
};

/**
 * The model that calls tools: a user message "anropa <verktyg> {json}" makes it call the tool
 * whose name is <verktyg> or ends in "__<verktyg>" (connector tools are `<slug>__<tool>`), with
 * those arguments. After the tool's result it answers with what came back. Steps joined with
 * " sedan " ("anropa board_read {} sedan anropa board_post {…}") are called one after the other.
 */
export const TOOL_MODEL = "fejk-verktyg";

type ChatMessage = { role: string; content?: string | { type: string; text?: string }[] | null };
type ChatBody = {
  model?: string;
  stream?: boolean;
  messages?: ChatMessage[];
  tools?: { type: string; function: { name: string } }[];
};

function textOf(m: ChatMessage | undefined): string {
  if (!m?.content) return "";
  return typeof m.content === "string" ? m.content : m.content.map((p) => p.text ?? "").join("");
}

function words(s: string): string[] {
  return s.match(/\S+\s*/g) ?? [s];
}

function toolTurn(body: ChatBody): { text: string[]; call: { name: string; arguments: string } | null } {
  const messages = body.messages ?? [];
  const lastUser = messages.findLastIndex((m) => m.role === "user");
  const userText = textOf(messages[lastUser]);
  // "anropa A {…} sedan anropa B {…}": one call per step, in order, then the answer.
  const steps = userText.split(/\s+sedan\s+(?=anropa\s)/);
  const done = messages.slice(lastUser + 1).filter((m) => m.role === "tool").length;
  const last = messages.at(-1);
  if (last?.role === "tool" && done >= steps.length) {
    const result = textOf(last).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 300);
    return { text: words(`Verktyget svarade: ${result}`), call: null };
  }
  const m = /anropa\s+([A-Za-z0-9_-]+)(?:\s+(\{[\s\S]*\}))?/.exec(steps[done] ?? "");
  if (!m) return { text: words("Jag är fejkmodellen. Skriv anropa <verktyg> {argument}."), call: null };
  const wanted = m[1]!;
  let tool = (body.tools ?? []).map((t) => t.function.name).find((n) => n === wanted || n.endsWith(`__${wanted}`));
  // A full connector tool name (<slug>__<tool>) is called even when not offered, like a model
  // that remembers a tool from earlier in the thread: the hub must refuse it with an error code.
  if (!tool && wanted.includes("__")) tool = wanted;
  if (!tool) return { text: words(`Jag har inget verktyg som heter ${wanted}.`), call: null };
  return { text: [], call: { name: tool, arguments: m[2] ?? "{}" } };
}

/** A model that never answers (HTTP 503), for the fallback model (B-07). */
export const BROKEN_MODEL = "fejk-trasig";

export const FAKE_KEY = "fejk-nyckel-7f3a9c";
/** The image model: POST /v1/images/generations answers with a 1×1 PNG (b64_json). */
export const IMAGE_MODEL = "gpt-image-fejk";
export const FAKE_PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

export const FAKE_REPLY = ["Hej ", "från ", "fejkservern ", "i e2e-testet."];
export const FAKE_USAGE = { prompt_tokens: 42, completion_tokens: 7 };

/**
 * A tiny OpenAI-compatible provider for the e2e tests: GET /v1/models and a streamed
 * POST /v1/chat/completions (server-sent events, with a final usage chunk, as with
 * stream_options.include_usage). Requests without the right Bearer key get 401.
 */
export async function startFakeOpenAI(holdChat?: Promise<void>): Promise<{ baseUrl: string; calls: FakeCall[]; close(): Promise<void> }> {
  const calls: FakeCall[] = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c: Buffer) => (raw += c.toString("utf8")));
    req.on("end", async () => {
      const authorization = req.headers.authorization;
      const authorized = authorization === `Bearer ${FAKE_KEY}`;
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };

      if (req.method === "GET" && req.url === "/v1/models") {
        calls.push({ path: "/v1/models", authorization });
        if (!authorized) return json(401, { error: { message: "Incorrect API key provided" } });
        return json(200, {
          object: "list",
          data: [
            { id: "fejk-snabb", object: "model" },
            { id: "fejk-stor", object: "model" },
            { id: TOOL_MODEL, object: "model" },
            { id: BROKEN_MODEL, object: "model" },
          ],
        });
      }
      if (req.method === "POST" && req.url === "/v1/chat/completions") {
        const body = JSON.parse(raw || "{}") as ChatBody;
        calls.push({ path: "/v1/chat/completions", authorization, model: body.model, stream: body.stream });
        if (!authorized) return json(401, { error: { message: "Incorrect API key provided" } });
        if (body.model === BROKEN_MODEL) return json(503, { error: { message: "The server is overloaded" } });
        if (holdChat) await holdChat;
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        const chunk = (choices: unknown[], extra: Record<string, unknown> = {}) =>
          `data: ${JSON.stringify({ id: "chatcmpl-fejk", object: "chat.completion.chunk", model: body.model, choices, ...extra })}\n\n`;
        const turn = body.model === TOOL_MODEL ? toolTurn(body) : { text: FAKE_REPLY, call: null };
        if (turn.call) calls.push({ path: "tool_call", authorization, model: body.model, tool: turn.call.name, arguments: turn.call.arguments });
        const parts = [
          chunk([{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }]),
          ...turn.text.map((t) => chunk([{ index: 0, delta: { content: t }, finish_reason: null }])),
          ...(turn.call
            ? [
                chunk([
                  {
                    index: 0,
                    delta: {
                      tool_calls: [
                        { index: 0, id: `call_${calls.length}`, type: "function", function: { name: turn.call.name, arguments: turn.call.arguments } },
                      ],
                    },
                    finish_reason: null,
                  },
                ]),
                chunk([{ index: 0, delta: {}, finish_reason: "tool_calls" }]),
              ]
            : [chunk([{ index: 0, delta: {}, finish_reason: "stop" }])]),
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
      if (req.method === "POST" && req.url === "/v1/images/generations") {
        const body = JSON.parse(raw || "{}") as { model?: string };
        calls.push({ path: "/v1/images/generations", authorization, model: body.model });
        if (!authorized) return json(401, { error: { message: "Incorrect API key provided" } });
        if (body.model !== IMAGE_MODEL) return json(404, { error: { message: "no such model" } });
        return json(200, { created: 1, data: [{ b64_json: FAKE_PNG_B64 }] });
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
