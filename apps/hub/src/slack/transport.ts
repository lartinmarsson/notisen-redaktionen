import type { SlackConfig } from "../config.js";
import { sleep } from "../lib/time.js";
import { AUTH_ERRORS, SlackApi, SlackApiError } from "./api.js";

/** The idle watchdog's limit when the config gives none (see SlackConfig.idleTimeoutMs). */
const DEFAULT_IDLE_TIMEOUT_MS = 300_000;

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
    // A socket replaced by the idle watchdog after a hello: no "connecting" flicker for the swap.
    let quiet = false;
    while (!signal.aborted) {
      if (!quiet) this.handlers.onStatus("connecting", attempt > 0 ? "Ansluter igen" : null);
      quiet = false;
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
      // Slack asks for a reconnect now and then (refresh_requested), and a socket that went silent after its
      // hello is replaced: straight away. A drop (or a socket that never said hello): backoff.
      quiet = out.idle && out.hello;
      const ms = out.refresh || quiet ? 0 : this.backoff(attempt++);
      if (ms > 0) this.handlers.onStatus("connecting", `Anslutningen till Slack bröts – försöker igen om ${Math.round(ms / 1000)} s`);
      await this.wait(ms);
    }
  }

  /**
   * One WebSocket session; resolves when it closes, or when nothing has come from Slack for
   * idleTimeoutMs (idle: a half-open drop never fires "close"; the socket is then left behind, closed).
   */
  private session(url: string): Promise<{ hello: boolean; refresh: boolean; idle: boolean }> {
    return new Promise((resolve) => {
      let hello = false;
      let refresh = false;
      let idle = false;
      if (this.controller.signal.aborted) {
        resolve({ hello, refresh, idle });
        return;
      }
      let ws: WebSocket;
      try {
        ws = new WebSocket(url);
      } catch {
        resolve({ hello, refresh, idle });
        return;
      }
      this.socket = ws;
      let ended = false;
      let watchdog: NodeJS.Timeout | null = null;
      const idleMs = this.config.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
      /** Every frame from Slack (hello, events, disconnect) restarts the watchdog; it also covers a stalled connect. */
      const alive = () => {
        if (watchdog) clearTimeout(watchdog);
        watchdog = setTimeout(() => {
          idle = true;
          try {
            ws.close();
          } catch {
            // closing
          }
          done();
        }, idleMs);
        watchdog.unref();
      };
      const done = () => {
        if (ended) return;
        ended = true;
        if (watchdog) clearTimeout(watchdog);
        this.controller.signal.removeEventListener("abort", onAbort);
        if (this.socket === ws) this.socket = null;
        resolve({ hello, refresh, idle });
      };
      alive();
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
        // A socket given up as silent: what still trickles in is not handled (Slack resends what is not acked).
        if (ended) return;
        alive();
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
