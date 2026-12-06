import type { SlackConfig } from "../config.js";
import { sleep } from "../lib/time.js";
import { AUTH_ERRORS, SlackApi, SlackApiError } from "./api.js";

/**
 * M6 step B: how Slack's events reach the hub. Socket Mode now (the hub opens a WebSocket to Slack, so
 * nothing has to reach the hub from outside); the HTTP Events API can be added later as another
 * implementation of the same interface.
 */

/** One event or interaction from Slack, already acknowledged. */
export interface SlackEnvelope {
  /** events_api: an event (message, app_mention …); interactive: a button press (block_actions). */
  type: "events_api" | "interactive" | "slash_commands";
  envelopeId: string;
  payload: Record<string, unknown>;
}

export interface TransportHandlers {
  onEnvelope(envelope: SlackEnvelope): void;
  /** connecting (also while waiting to reconnect, with the reason), connected, or error (gives up). */
  onStatus(status: "connecting" | "connected" | "error", reason: string | null): void;
}

export interface SlackTransport {
  start(): void;
  stop(): Promise<void>;
}

/**
 * Socket Mode: apps.connections.open with the app-level token, then a WebSocket. Every envelope is
 * acknowledged at once ({ envelope_id }) and handed on. A dropped connection reconnects with backoff
 * (1 s, doubling, at most reconnectMaxMs); a rejected token stops with status "error".
 */
export class SocketModeTransport implements SlackTransport {
  private readonly controller = new AbortController();
  private socket: WebSocket | null = null;
  private loop: Promise<void> | null = null;

  constructor(
    private readonly config: SlackConfig,
    private readonly appToken: string,
    private readonly handlers: TransportHandlers,
  ) {}

  start(): void {
    if (this.loop) return;
    this.loop = this.run().catch((err) => {
      if (!this.controller.signal.aborted) this.handlers.onStatus("error", `Oväntat fel i Slack-anslutningen: ${(err as Error).message}`);
    });
  }

  async stop(): Promise<void> {
    this.controller.abort();
    try {
      this.socket?.close();
    } catch {
      // already closed
    }
    await this.loop;
  }

  private backoff(attempt: number): number {
    return Math.min(this.config.reconnectBaseMs * 2 ** attempt, this.config.reconnectMaxMs);
  }

  private async wait(ms: number): Promise<void> {
    await sleep(ms, this.controller.signal).catch(() => undefined);
  }

  private async run(): Promise<void> {
    const api = new SlackApi(this.config, this.appToken);
    const signal = this.controller.signal;
    let attempt = 0;
    while (!signal.aborted) {
      this.handlers.onStatus("connecting", attempt > 0 ? "Ansluter igen" : null);
      let url: string;
      try {
        url = await api.openConnection();
      } catch (err) {
        if (signal.aborted) return;
        const code = err instanceof SlackApiError ? err.code : "network";
        if (AUTH_ERRORS.has(code)) {
          this.handlers.onStatus("error", `Slack godkände inte app-token (${code}). Ange nya tokens.`);
          return;
        }
        const ms = this.backoff(attempt++);
        this.handlers.onStatus("connecting", `Kunde inte ansluta (${code}) – försöker igen om ${Math.round(ms / 1000)} s`);
        await this.wait(ms);
        continue;
      }
      // Stopped while the address was being fetched: no socket is opened (stop() would never see it).
      if (signal.aborted) return;
      const out = await this.session(url);
      if (signal.aborted) return;
      if (out.hello) attempt = 0;
      // Slack asks for a reconnect now and then (refresh_requested): straight away. A drop: backoff.
      const ms = out.refresh ? 0 : this.backoff(attempt++);
      if (ms > 0) this.handlers.onStatus("connecting", `Anslutningen till Slack bröts – försöker igen om ${Math.round(ms / 1000)} s`);
      await this.wait(ms);
    }
  }

  /** One WebSocket session; resolves when it closes. */
  private session(url: string): Promise<{ hello: boolean; refresh: boolean }> {
    return new Promise((resolve) => {
      let hello = false;
      let refresh = false;
      if (this.controller.signal.aborted) {
        resolve({ hello, refresh });
        return;
      }
      let ws: WebSocket;
      try {
        ws = new WebSocket(url);
      } catch {
        resolve({ hello, refresh });
        return;
      }
      this.socket = ws;
      const done = () => {
        this.controller.signal.removeEventListener("abort", onAbort);
        if (this.socket === ws) this.socket = null;
        resolve({ hello, refresh });
      };
      const onAbort = () => {
        // Stopped while the socket is still opening: closing it now does not reliably fire "close" (stop() would
        // wait forever), so the session ends here and the socket is closed as soon as it opens.
        if (ws.readyState === WebSocket.CONNECTING) {
          ws.addEventListener("open", () => ws.close());
          done();
          return;
        }
        try {
          ws.close();
        } catch {
          // closing
        }
      };
      this.controller.signal.addEventListener("abort", onAbort);
      ws.addEventListener("message", (ev) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
        } catch {
          return;
        }
        const type = String(msg.type ?? "");
        if (type === "hello") {
          hello = true;
          this.handlers.onStatus("connected", null);
          return;
        }
        if (type === "disconnect") {
          refresh = true;
          ws.close();
          return;
        }
        const envelopeId = typeof msg.envelope_id === "string" ? msg.envelope_id : null;
        if (envelopeId) ws.send(JSON.stringify({ envelope_id: envelopeId }));
        if ((type === "events_api" || type === "interactive" || type === "slash_commands") && envelopeId) {
          this.handlers.onEnvelope({ type, envelopeId, payload: (msg.payload ?? {}) as Record<string, unknown> });
        }
      });
      ws.addEventListener("close", done);
      ws.addEventListener("error", () => {
        try {
          ws.close();
        } catch {
          // closed
        }
      });
    });
  }
}
