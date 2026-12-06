import { within } from "../lib/time.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { ConnectorConfig } from "../config.js";
import { ConnectorUnavailableError, type ConnectorRow, NeedsAuthError } from "./types.js";

export interface PoolDeps {
  loadConnector(id: string): Promise<ConnectorRow>;
  /** Headers (remote) or extra environment (command) for this person. Throws NeedsAuthError. */
  credentials(connector: ConnectorRow, userId: string): Promise<{ headers: Record<string, string>; env: Record<string, string> }>;
  /**
   * The server answered 401. Resolves only when fresh credentials were obtained (the request
   * is retried once); otherwise marks the connection needs_auth and throws NeedsAuthError
   * (or ConnectorUnavailableError for a shared secret). Always throws when alreadyRetried.
   */
  onUnauthorized(connector: ConnectorRow, userId: string, alreadyRetried: boolean): Promise<void>;
  /** The server announced a changed tool list. */
  onToolsChanged(connectorId: string, userId: string, tools: Tool[]): void;
  onTransportDetected(connectorId: string, transport: "streamable_http" | "sse"): void;
}

interface Session {
  key: string;
  connectorId: string;
  userId: string;
  configVersion: number;
  client: Client;
  lastUsed: number;
  inFlight: number;
  closed: boolean;
}

const CLIENT_INFO = { name: "redaktionen-hub", version: "0.1.0" };

/**
 * One MCP session per (connector, person), kept alive while in use and closed after
 * `sessionIdleMs` without use, on disconnect, connector change/delete and shutdown.
 * A dead session is replaced transparently on the next call.
 */
export class McpPool {
  private readonly sessions = new Map<string, Session>();
  private readonly connecting = new Map<string, Promise<Session>>();
  private readonly sweeper: NodeJS.Timeout;

  constructor(
    private readonly cfg: ConnectorConfig,
    private readonly deps: PoolDeps,
  ) {
    this.sweeper = setInterval(() => this.sweep(), Math.max(1000, Math.min(60_000, cfg.sessionIdleMs / 2)));
    this.sweeper.unref();
  }

  get size(): number {
    return this.sessions.size;
  }

  has(connectorId: string, userId: string): boolean {
    return this.sessions.has(`${connectorId}:${userId}`);
  }

  async listTools(connectorId: string, userId: string): Promise<Tool[]> {
    return this.use(connectorId, userId, async (client) => {
      const tools: Tool[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 20; page++) {
        const res = await client.listTools(cursor ? { cursor } : undefined, { timeout: this.cfg.connectTimeoutMs });
        tools.push(...res.tools);
        cursor = res.nextCursor;
        if (!cursor || tools.length >= this.cfg.maxTools * 2) break;
      }
      return tools;
    });
  }

  async callTool(
    connectorId: string,
    userId: string,
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<unknown> {
    return this.use(
      connectorId,
      userId,
      (client) =>
        client.callTool({ name, arguments: args }, undefined, {
          signal,
          timeout: this.cfg.toolTimeoutMs,
          maxTotalTimeout: this.cfg.toolTimeoutMs,
        }),
      // A call may have had effects: only retry when the session itself was unknown to the server.
      { retryOnStaleSession: true },
    );
  }

  /** Closes sessions matching the filter (all when empty). */
  async close(filter: { connectorId?: string; userId?: string } = {}): Promise<void> {
    const victims = [...this.sessions.values()].filter(
      (s) => (!filter.connectorId || s.connectorId === filter.connectorId) && (!filter.userId || s.userId === filter.userId),
    );
    await Promise.all(victims.map((s) => this.drop(s)));
  }

  /** Closes every session; a server (an MCP process) that does not let go in time is left behind. */
  async shutdown(graceMs = 2000): Promise<void> {
    clearInterval(this.sweeper);
    await within(this.close(), graceMs);
  }

  // ------------------------------------------------------------------ internals

  private async use<T>(
    connectorId: string,
    userId: string,
    fn: (client: Client) => Promise<T>,
    opts: { retryOnStaleSession?: boolean } = {},
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const session = await this.session(connectorId, userId);
      session.inFlight++;
      session.lastUsed = Date.now();
      try {
        return await fn(session.client);
      } catch (err) {
        if (err instanceof NeedsAuthError) {
          await this.drop(session);
          throw err;
        }
        const stale = err instanceof StreamableHTTPError && err.code === 404;
        if (stale || isConnectionError(err)) await this.drop(session);
        if (stale && opts.retryOnStaleSession !== false && attempt === 0) continue;
        throw err;
      } finally {
        session.inFlight--;
        session.lastUsed = Date.now();
      }
    }
  }

  private async session(connectorId: string, userId: string): Promise<Session> {
    const key = `${connectorId}:${userId}`;
    const connector = await this.deps.loadConnector(connectorId);
    if (!connector.enabled) throw new ConnectorUnavailableError(`Kopplingen ${connector.name} är avstängd.`, "connector_disabled");
    const existing = this.sessions.get(key);
    if (existing && !existing.closed && existing.configVersion === connector.configVersion) return existing;
    if (existing) await this.drop(existing);
    let pending = this.connecting.get(key);
    if (!pending) {
      pending = this.open(connector, userId).finally(() => this.connecting.delete(key));
      this.connecting.set(key, pending);
    }
    return pending;
  }

  private async open(connector: ConnectorRow, userId: string): Promise<Session> {
    const key = `${connector.id}:${userId}`;
    const session: Session = {
      key,
      connectorId: connector.id,
      userId,
      configVersion: connector.configVersion,
      client: undefined as unknown as Client,
      lastUsed: Date.now(),
      inFlight: 0,
      closed: false,
    };
    const makeClient = () =>
      new Client(CLIENT_INFO, {
        // We declare no client capabilities: sampling, elicitation and roots requests from a
        // server are answered "method not found" instead of hanging.
        capabilities: {},
        listChanged: {
          tools: {
            onChanged: (error, tools) => {
              if (!error && tools) this.deps.onToolsChanged(connector.id, userId, tools);
            },
          },
        },
      });

    if (connector.kind === "command") {
      const creds = await this.deps.credentials(connector, userId);
      const client = makeClient();
      const transport = new StdioClientTransport({
        command: connector.command!,
        args: connector.args,
        env: { ...getDefaultEnvironment(), ...creds.env },
        stderr: "ignore",
      });
      await this.connect(client, transport, session);
      return this.register(session);
    }

    if (!connector.url) throw new ConnectorUnavailableError(`Kopplingen ${connector.name} saknar adress.`);
    const url = new URL(connector.url);
    const fetchFn = this.authFetch(connector, userId);
    const order: ("streamable_http" | "sse")[] =
      connector.transport === "auto"
        ? connector.detectedTransport === "sse"
          ? ["sse", "streamable_http"]
          : ["streamable_http", "sse"]
        : [connector.transport];
    let lastError: unknown;
    for (const kind of order) {
      const client = makeClient();
      const transport =
        kind === "streamable_http"
          ? new StreamableHTTPClientTransport(url, { fetch: fetchFn })
          : new SSEClientTransport(url, { fetch: fetchFn });
      try {
        await this.connect(client, transport, session);
        if (connector.transport === "auto" && connector.detectedTransport !== kind) {
          this.deps.onTransportDetected(connector.id, kind);
        }
        return this.register(session);
      } catch (err) {
        lastError = err;
        await client.close().catch(() => undefined);
        if (err instanceof NeedsAuthError) throw err;
        // Fall back only when the server rejected the transport itself (4xx), as the SDK advises.
        const rejected = err instanceof StreamableHTTPError && err.code !== undefined && err.code >= 400 && err.code < 500;
        if (!(kind === "streamable_http" && connector.transport === "auto" && (rejected || isConnectionError(err)))) break;
      }
    }
    throw new ConnectorUnavailableError(
      `Kunde inte ansluta till ${connector.name}: ${describeError(lastError)}`,
    );
  }

  private async connect(client: Client, transport: Transport, session: Session): Promise<void> {
    session.client = client;
    client.onclose = () => {
      session.closed = true;
      if (this.sessions.get(session.key) === session) this.sessions.delete(session.key);
    };
    await client.connect(transport, { timeout: this.cfg.connectTimeoutMs });
  }

  private register(session: Session): Session {
    this.sessions.set(session.key, session);
    return session;
  }

  private async drop(session: Session): Promise<void> {
    session.closed = true;
    if (this.sessions.get(session.key) === session) this.sessions.delete(session.key);
    await session.client?.close().catch(() => undefined);
  }

  private sweep(): void {
    const cutoff = Date.now() - this.cfg.sessionIdleMs;
    for (const s of this.sessions.values()) {
      if (s.inFlight === 0 && s.lastUsed < cutoff) void this.drop(s);
    }
  }

  /** fetch for the transports: adds this person's credentials and handles 401 (refresh once). */
  private authFetch(connector: ConnectorRow, userId: string): typeof fetch {
    return async (input, init) => {
      const send = async () => {
        const { headers } = await this.deps.credentials(connector, userId);
        const h = new Headers(init?.headers);
        for (const [k, v] of Object.entries(headers)) h.set(k, v);
        return fetch(input, { ...init, headers: h });
      };
      let res = await send();
      if (res.status === 401 && connector.authMode !== "none") {
        await res.body?.cancel().catch(() => undefined);
        await this.deps.onUnauthorized(connector, userId, false);
        res = await send();
        if (res.status === 401) {
          await res.body?.cancel().catch(() => undefined);
          await this.deps.onUnauthorized(connector, userId, true);
          throw new NeedsAuthError(connector.id, userId, `${connector.name} godtog inte inloggningen.`);
        }
      }
      return res;
    };
  }
}

export function isConnectionError(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown; cause?: { code?: unknown } };
  const msg = typeof e?.message === "string" ? e.message : "";
  return (
    /fetch failed|ECONNREFUSED|ECONNRESET|socket hang up|terminated|Connection closed|other side closed|SSE stream disconnected/i.test(msg) ||
    e?.cause?.code === "ECONNREFUSED" ||
    e?.cause?.code === "ECONNRESET" ||
    e?.code === -32000 // ConnectionClosed
  );
}

export function describeError(err: unknown): string {
  if (err instanceof Error) {
    const cause = (err as { cause?: { code?: string } }).cause?.code;
    return cause ? `${err.message} (${cause})` : err.message;
  }
  return String(err);
}
