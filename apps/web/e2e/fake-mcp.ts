import { createHash, randomBytes, randomUUID } from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { McpServer, type RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

/**
 * A fake MCP server for the e2e tests, built with the SDK's server classes (Streamable HTTP).
 *
 * auth "none" (anyone), "keys" (Bearer keys mapped to accounts) or "oauth": then it is also a
 * small OAuth 2.1 authorization server (dynamic client registration, code + PKCE S256,
 * refresh, revocation) with a real consent page a browser can click through.
 *
 * Tools answer with the caller's account, so a test can see whose credentials were used.
 */
export type FakeMcpOptions = {
  auth?: "none" | "keys" | "oauth";
  keys?: Record<string, string>;
  /** With auth "keys": what comes before the key in Authorization ("Bearer " by default, "" for none). */
  keyPrefix?: string;
  /** Extra read-only tools verktyg_01 … verktyg_NN (for reviewing many tools at once). */
  extraTools?: number;
  /** M7 step C: list_mail and list_files over the mutable `mailbox` and `files` (connector triggers). */
  triggerTools?: boolean;
};

/** M7 step C: a mail in the fake mailbox (what list_mail returns). */
export type FakeMail = {
  id: string;
  subject: string;
  from: { name: string; email: string };
  /** ISO time. */
  date: string;
  snippet: string;
  folder: string;
  webLink?: string;
};

/** M7 step C: a file in the fake drive (what list_files returns). */
export type FakeFile = { fileId: string; name: string; modifiedTime: string; owner: string; folder: string; url?: string };

export type McpCall = { tool: string; account: string | null; args: Record<string, unknown> };

type Client = { id: string; secret: string | null; redirectUris: string[] };
type Code = { clientId: string; redirectUri: string; challenge: string; account: string; expiresAt: number };

export class FakeMcp {
  readonly calls: McpCall[] = [];
  readonly revoked: string[] = [];
  /** M7 step C (triggerTools): what list_mail / list_files read; "error" makes them answer with isError. */
  mailbox: FakeMail[] = [];
  files: FakeFile[] = [];
  listMode: "structured" | "error" = "structured";
  baseUrl = "";
  private server!: http.Server;
  private readonly sockets = new Set<Socket>();
  private readonly sessions = new Map<string, StreamableHTTPServerTransport>();
  private readonly live: Map<string, RegisteredTool>[] = [];
  private readonly descriptions = new Map<string, string>();
  private readonly clients = new Map<string, Client>();
  private readonly codes = new Map<string, Code>();
  private readonly access = new Map<string, { account: string; expiresAt: number }>();
  private readonly refresh = new Map<string, { account: string; clientId: string; revoked: boolean }>();

  constructor(readonly opts: FakeMcpOptions = {}) {}

  get mcpUrl(): string {
    return `${this.baseUrl}/mcp`;
  }

  async start(): Promise<this> {
    this.server = http.createServer((req, res) => {
      this.handle(req, res).catch((err: unknown) => {
        if (!res.headersSent) res.writeHead(500).end(String(err));
      });
    });
    this.server.on("connection", (s) => {
      this.sockets.add(s);
      s.on("close", () => this.sockets.delete(s));
    });
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.baseUrl = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  async stop(): Promise<void> {
    for (const t of this.sessions.values()) await t.close().catch(() => undefined);
    for (const s of this.sockets) s.destroy();
    await new Promise<void>((r) => this.server.close(() => r()));
  }

  /** Changes what a tool says it does (next tools/list, and live sessions are notified). */
  setDescription(tool: string, description: string): void {
    this.descriptions.set(tool, description);
    for (const tools of this.live) tools.get(tool)?.update({ description });
  }

  /** The account withdraws access at the provider: its tokens stop working, refresh fails. */
  revokeAccount(account: string): void {
    for (const t of this.refresh.values()) if (t.account === account) t.revoked = true;
    for (const [k, v] of this.access) if (v.account === account) this.access.delete(k);
  }

  /** Every token and client secret it issued (to check none leaks through the app). */
  issuedSecrets(): string[] {
    return [
      ...this.access.keys(),
      ...this.refresh.keys(),
      ...[...this.clients.values()].map((c) => c.secret ?? "").filter(Boolean),
    ];
  }

  // ---------------------------------------------------------------- routing

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", this.baseUrl);
    const p = url.pathname;
    if (this.opts.auth === "oauth") {
      if (p.startsWith("/.well-known/oauth-protected-resource")) {
        return json(res, 200, { resource: this.mcpUrl, authorization_servers: [this.baseUrl] });
      }
      if (p === "/.well-known/oauth-authorization-server" || p === "/.well-known/openid-configuration") {
        return json(res, 200, {
          issuer: this.baseUrl,
          authorization_endpoint: `${this.baseUrl}/authorize`,
          token_endpoint: `${this.baseUrl}/token`,
          revocation_endpoint: `${this.baseUrl}/revoke`,
          registration_endpoint: `${this.baseUrl}/register`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic", "none"],
        });
      }
      if (p === "/register" && req.method === "POST") return this.register(req, res);
      if (p === "/authorize") return this.consentPage(res, url);
      if (p === "/authorize/approve") return this.approve(res, url);
      if (p === "/token" && req.method === "POST") return this.token(req, res);
      if (p === "/revoke" && req.method === "POST") return this.revoke(req, res);
    } else if (p.startsWith("/.well-known/")) {
      return json(res, 404, { error: "not_found" });
    }
    if (p === "/mcp") return this.mcp(req, res);
    json(res, 404, { error: "not_found" });
  }

  /** The caller's account, or undefined after answering 401. */
  private authenticate(req: IncomingMessage, res: ServerResponse): string | null | undefined {
    const mode = this.opts.auth ?? "none";
    if (mode === "none") return null;
    const header = req.headers.authorization ?? "";
    const token = /^Bearer (.+)$/.exec(header)?.[1];
    if (mode === "keys") {
      const prefix = this.opts.keyPrefix ?? "Bearer ";
      const key = header.startsWith(prefix) ? header.slice(prefix.length) : undefined;
      const account = key ? this.opts.keys?.[key] : undefined;
      if (account) return account;
    } else {
      const t = token ? this.access.get(token) : undefined;
      if (t && t.expiresAt > Date.now()) return t.account;
    }
    res.writeHead(401, {
      "content-type": "application/json",
      ...(mode === "oauth"
        ? { "www-authenticate": `Bearer resource_metadata="${this.baseUrl}/.well-known/oauth-protected-resource/mcp"` }
        : {}),
    });
    res.end(JSON.stringify({ error: "invalid_token" }));
    return undefined;
  }

  private async mcp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const account = this.authenticate(req, res);
    if (account === undefined) return;
    (req as IncomingMessage & { auth?: unknown }).auth = { token: account ?? "anonym", clientId: "e2e", scopes: [] };
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    const body = req.method === "POST" ? await readJson(req) : undefined;
    let transport = sessionId ? this.sessions.get(sessionId) : undefined;
    if (!transport) {
      if (sessionId) return json(res, 404, { jsonrpc: "2.0", error: { code: -32001, message: "Session not found" }, id: null });
      if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
      const t: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => {
          this.sessions.set(id, t);
        },
      });
      t.onclose = () => {
        if (t.sessionId) this.sessions.delete(t.sessionId);
      };
      await this.newServer().connect(t);
      transport = t;
    }
    await transport.handleRequest(req, res, body);
  }

  // ---------------------------------------------------------------- tools

  private newServer(): McpServer {
    const server = new McpServer({ name: "fejk-mcp", version: "1.0.0" }, { capabilities: { tools: { listChanged: true } } });
    const tools = new Map<string, RegisteredTool>();
    const who = (extra: { authInfo?: { token: string } }) => {
      const t = extra.authInfo?.token;
      return t && t !== "anonym" ? t : null;
    };
    const desc = (name: string, fallback: string) => this.descriptions.get(name) ?? fallback;
    const record = (tool: string, extra: { authInfo?: { token: string } }, args: Record<string, unknown>) =>
      this.calls.push({ tool, account: who(extra), args });

    tools.set(
      "list_notes",
      server.registerTool(
        "list_notes",
        {
          title: "Lista anteckningar",
          description: desc("list_notes", "Listar dina anteckningar i anteckningsappen."),
          inputSchema: { query: z.string().optional() },
          annotations: { readOnlyHint: true },
        },
        async (args, extra) => {
          record("list_notes", extra, args);
          const account = who(extra) ?? "alla";
          return { content: [{ type: "text", text: `Anteckningar för ${account}: Inköpslista, Mötesanteckningar` }] };
        },
      ),
    );
    tools.set(
      "send_message",
      server.registerTool(
        "send_message",
        {
          title: "Skicka meddelande",
          description: desc("send_message", "Skickar ett meddelande till en mottagare."),
          inputSchema: {
            to: z.string(),
            message: z.object({ subject: z.string(), body: z.string(), tags: z.array(z.string()) }),
            priority: z.number().int().min(1).max(5),
          },
          annotations: { readOnlyHint: false, destructiveHint: false },
        },
        async (args, extra) => {
          record("send_message", extra, args);
          return { content: [{ type: "text", text: `Skickat till ${args.to}: ${args.message.subject}` }] };
        },
      ),
    );
    tools.set(
      "delete_note",
      server.registerTool(
        "delete_note",
        {
          title: "Radera anteckning",
          description: desc("delete_note", "Raderar en anteckning."),
          inputSchema: { id: z.string() },
          annotations: { destructiveHint: true },
        },
        async (args, extra) => {
          record("delete_note", extra, args);
          return { content: [{ type: "text", text: `Raderade ${args.id}.` }] };
        },
      ),
    );
    for (let i = 1; i <= (this.opts.extraTools ?? 0); i++) {
      const name = `verktyg_${String(i).padStart(2, "0")}`;
      tools.set(
        name,
        server.registerTool(
          name,
          { description: desc(name, `Hämtar rapport nummer ${i}.`), annotations: { readOnlyHint: i % 3 !== 0 } },
          async (extra) => {
            record(name, extra, {});
            return { content: [{ type: "text", text: `Rapport ${i}` }] };
          },
        ),
      );
    }
    if (this.opts.triggerTools) this.registerTriggerTools(server, tools, record);
    this.live.push(tools);
    return server;
  }

  /** M7 step C: what a mail or file trigger polls (the hub README's worked example). */
  private registerTriggerTools(
    server: McpServer,
    tools: Map<string, RegisteredTool>,
    record: (tool: string, extra: { authInfo?: { token: string } }, args: Record<string, unknown>) => void,
  ): void {
    const answer = (key: string, list: unknown[]) => {
      const json = { [key]: list, count: list.length };
      if (this.listMode === "error") return { content: [{ type: "text" as const, text: "Tjänsten är nere." }], isError: true };
      return { content: [{ type: "text" as const, text: JSON.stringify(json) }], structuredContent: json };
    };
    tools.set(
      "list_mail",
      server.registerTool(
        "list_mail",
        {
          description: "Listar mejl i inkorgen, nyast först.",
          inputSchema: { since: z.string().optional(), folder: z.string().optional(), query: z.string().optional() },
          annotations: { readOnlyHint: true },
        },
        async (args, extra) => {
          record("list_mail", extra, args);
          const since = args.since ?? "";
          const folder = args.folder || null;
          const list = this.mailbox
            .filter((m) => (!since || m.date >= since) && (!folder || m.folder === folder))
            .sort((a, b) => b.date.localeCompare(a.date));
          return answer("messages", list);
        },
      ),
    );
    tools.set(
      "list_files",
      server.registerTool(
        "list_files",
        {
          description: "Listar filer som ändrats sedan en tidpunkt.",
          inputSchema: { modifiedAfter: z.number().optional(), folder: z.string().optional() },
          annotations: { readOnlyHint: true },
        },
        async (args, extra) => {
          record("list_files", extra, args);
          const after = typeof args.modifiedAfter === "number" ? args.modifiedAfter * 1000 : 0;
          return answer("files", this.files.filter((f) => Date.parse(f.modifiedTime) >= after));
        },
      ),
    );
  }

  // ---------------------------------------------------------------- OAuth 2.1

  private async register(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = (await readJson(req)) as { redirect_uris?: string[]; token_endpoint_auth_method?: string };
    const id = `klient-${randomBytes(6).toString("hex")}`;
    const secret = body.token_endpoint_auth_method === "none" ? null : `hemlighet-${randomBytes(12).toString("hex")}`;
    this.clients.set(id, { id, secret, redirectUris: body.redirect_uris ?? [] });
    json(res, 201, { ...body, client_id: id, ...(secret ? { client_secret: secret } : {}), client_id_issued_at: Math.floor(Date.now() / 1000) });
  }

  /** The provider's sign-in and consent page (what a person sees at e.g. Google). */
  private consentPage(res: ServerResponse, url: URL): void {
    const q = url.searchParams;
    const client = this.clients.get(q.get("client_id") ?? "");
    const redirectUri = q.get("redirect_uri") ?? "";
    if (!client) return json(res, 400, { error: "invalid_client" });
    if (client.redirectUris.length && !client.redirectUris.includes(redirectUri)) return json(res, 400, { error: "invalid_redirect_uri" });
    if (q.get("response_type") !== "code" || q.get("code_challenge_method") !== "S256" || !q.get("code_challenge")) {
      return json(res, 400, { error: "invalid_request" });
    }
    const hidden = [...q.entries()].map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join("");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html lang="sv"><head><meta charset="utf-8"><title>Fejktjänsten – logga in</title></head>
<body style="font-family:sans-serif;max-width:420px;margin:60px auto">
<h1>Fejktjänsten</h1><p>Redaktionen vill komma åt dina anteckningar.</p>
<form method="get" action="/authorize/approve">${hidden}
<label>Konto <input name="account" value="martin"></label>
<button type="submit" name="decision" value="allow">Godkänn</button>
<button type="submit" name="decision" value="deny">Neka</button>
</form></body></html>`);
  }

  private approve(res: ServerResponse, url: URL): void {
    const q = url.searchParams;
    const client = this.clients.get(q.get("client_id") ?? "");
    if (!client) return json(res, 400, { error: "invalid_client" });
    const redirectUri = q.get("redirect_uri") ?? "";
    const target = new URL(redirectUri);
    if (q.get("decision") !== "allow") {
      target.searchParams.set("error", "access_denied");
    } else {
      const code = randomBytes(16).toString("hex");
      this.codes.set(code, {
        clientId: client.id,
        redirectUri,
        challenge: q.get("code_challenge") ?? "",
        account: q.get("account") || "okänd",
        expiresAt: Date.now() + 60_000,
      });
      target.searchParams.set("code", code);
    }
    if (q.get("state")) target.searchParams.set("state", q.get("state")!);
    res.writeHead(302, { location: target.toString() }).end();
  }

  private clientFrom(req: IncomingMessage, form: URLSearchParams): Client | null {
    let id = form.get("client_id");
    let secret = form.get("client_secret");
    const basic = /^Basic (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    if (basic) {
      const [u, p] = Buffer.from(basic, "base64").toString().split(":");
      id = decodeURIComponent(u ?? "");
      secret = decodeURIComponent(p ?? "");
    }
    const client = id ? this.clients.get(id) : undefined;
    if (!client || (client.secret && client.secret !== secret)) return null;
    return client;
  }

  private async token(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const form = new URLSearchParams(await readText(req));
    const client = this.clientFrom(req, form);
    if (!client) return json(res, 401, { error: "invalid_client" });
    const grant = form.get("grant_type");
    if (grant === "authorization_code") {
      const code = this.codes.get(form.get("code") ?? "");
      this.codes.delete(form.get("code") ?? "");
      if (!code || code.expiresAt < Date.now() || code.clientId !== client.id) return json(res, 400, { error: "invalid_grant" });
      if (form.get("redirect_uri") !== code.redirectUri) return json(res, 400, { error: "invalid_grant" });
      const computed = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
      if (computed !== code.challenge) return json(res, 400, { error: "invalid_grant", error_description: "PKCE" });
      return json(res, 200, this.issue(code.account, client.id));
    }
    if (grant === "refresh_token") {
      const rt = this.refresh.get(form.get("refresh_token") ?? "");
      if (!rt || rt.revoked || rt.clientId !== client.id) return json(res, 400, { error: "invalid_grant" });
      rt.revoked = true;
      return json(res, 200, this.issue(rt.account, client.id));
    }
    json(res, 400, { error: "unsupported_grant_type" });
  }

  private issue(account: string, clientId: string) {
    const accessToken = `at-${randomBytes(16).toString("hex")}`;
    const refreshToken = `rt-${randomBytes(16).toString("hex")}`;
    this.access.set(accessToken, { account, expiresAt: Date.now() + 3600_000 });
    this.refresh.set(refreshToken, { account, clientId, revoked: false });
    return { access_token: accessToken, refresh_token: refreshToken, token_type: "Bearer", expires_in: 3600 };
  }

  private async revoke(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const form = new URLSearchParams(await readText(req));
    const token = form.get("token") ?? "";
    this.revoked.push(token);
    const rt = this.refresh.get(token);
    if (rt) rt.revoked = true;
    this.access.delete(token);
    res.writeHead(200).end();
  }
}

export async function startFakeMcp(opts: FakeMcpOptions = {}): Promise<FakeMcp> {
  return new FakeMcp(opts).start();
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

async function readText(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const text = await readText(req);
  return text ? (JSON.parse(text) as unknown) : undefined;
}
