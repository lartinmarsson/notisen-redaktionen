import { randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";
import net from "node:net";
import { networkInterfaces } from "node:os";
import { isIP } from "node:net";
import { resolvePublicAddresses, SsrfError } from "../lib/ssrf.js";

/**
 * The browser's network lock (W-01). Chromium is started with this proxy as its only way out
 * (and its own DNS turned off), so EVERY request — top-level pages, redirects, subresources,
 * fetch/XHR, WebSockets (CONNECT) — comes through here and is checked:
 * - only http and https (CONNECT for TLS);
 * - the host must resolve to public addresses only (the same rules as web_fetch: no loopback,
 *   private, link-local, CGNAT, metadata …), and the connection goes to exactly those
 *   pre-checked addresses (no DNS rebinding);
 * - never the hub itself (its listening port on this machine, its public URL, the app's origin);
 * - never a domain an admin has blocked (the domain and its subdomains).
 * Test mode: BROWSER_TEST_ALLOW_ORIGINS lets named loopback origins through (never the hub).
 * The proxy wants a per-process password, so other local programs cannot use it.
 */

export interface HubAddress {
  /** The ports the hub listens on (this machine). */
  ports: number[];
  /** host:port pairs that are the hub or its app (public URL, WEB_ORIGIN). */
  hostPorts: string[];
}

export interface NetLockOptions {
  testAllowOrigins: string[];
  hubAddress: () => HubAddress;
  /** Domains blocked by an admin, lower-case. */
  blockedDomains: () => ReadonlySet<string>;
  /** A request was refused (per profile): host and the Swedish reason. Never the full URL's query. */
  onBlocked: (profileKey: string, host: string, reason: string) => void;
}

export interface TargetVerdict {
  ok: boolean;
  reason: string;
  addresses: { address: string; family: number }[];
}

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authorization",
  "proxy-authenticate",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

export function hostMatchesDomain(host: string, domain: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  const d = domain.toLowerCase().replace(/\.$/, "");
  return h === d || h.endsWith(`.${d}`);
}

function defaultPort(protocol: string): number {
  return protocol === "https:" || protocol === "wss:" ? 443 : 80;
}

function localAddresses(): Set<string> {
  const out = new Set<string>(["127.0.0.1", "::1", "0.0.0.0", "::"]);
  for (const list of Object.values(networkInterfaces())) for (const a of list ?? []) out.add(a.address);
  return out;
}

export class BrowserNetLock {
  private server: http.Server | null = null;
  private port = 0;
  private readonly password = randomBytes(18).toString("base64url");
  private readonly sockets = new Set<net.Socket>();

  constructor(private readonly opts: NetLockOptions) {}

  /** Checks a target the same way the proxy does (also used before navigating, for a clear message). */
  async checkTarget(rawHost: string, port: number): Promise<TargetVerdict> {
    const host = rawHost
      .toLowerCase()
      .replace(/^\[|\]$/g, "")
      .replace(/\.$/, "");
    const refuse = (reason: string): TargetVerdict => ({ ok: false, reason, addresses: [] });
    if (!host) return refuse("Adressen saknar värd.");
    for (const d of this.opts.blockedDomains()) {
      if (hostMatchesDomain(host, d)) return refuse(`${host} är spärrad av en admin för alla botar.`);
    }
    const hub = this.opts.hubAddress();
    const hostPort = `${host.includes(":") ? `[${host}]` : host}:${port}`;
    if (hub.hostPorts.includes(hostPort)) return refuse("Webbläsaren får aldrig nå hubben själv.");
    const testAllowed = this.opts.testAllowOrigins.some((o) => {
      const u = new URL(o);
      return u.hostname.replace(/^\[|\]$/g, "") === host && Number(u.port || defaultPort(u.protocol)) === port;
    });
    let addresses: { address: string; family: number }[];
    try {
      addresses = await resolvePublicAddresses(host, { allowLoopback: testAllowed });
    } catch (err) {
      if (err instanceof SsrfError) return refuse(`${host} pekar på ett internt eller privat nät och får inte nås av webbläsaren.`);
      return refuse(`${host} kunde inte slås upp.`);
    }
    if (hub.ports.includes(port)) {
      const local = localAddresses();
      if (addresses.some((a) => local.has(a.address) || a.address.startsWith("127.") || a.address === "::ffff:127.0.0.1")) {
        return refuse("Webbläsaren får aldrig nå hubben själv.");
      }
    }
    // IPv4 first (a name like localhost may list ::1 where nothing listens).
    return { ok: true, reason: "", addresses: [...addresses].sort((a, b) => a.family - b.family) };
  }

  /** Checks a URL a tool or the live view wants to open: scheme first, then the target. */
  async checkUrl(raw: string): Promise<string | null> {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return `"${raw.slice(0, 200)}" är ingen giltig adress.`;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return `Webbläsaren öppnar bara http- och https-adresser (inte ${url.protocol}).`;
    }
    const verdict = await this.checkTarget(url.hostname, Number(url.port || defaultPort(url.protocol)));
    return verdict.ok ? null : verdict.reason;
  }

  async start(): Promise<void> {
    if (this.server) return;
    const server = http.createServer((req, res) => void this.onRequest(req, res));
    server.on("connect", (req: http.IncomingMessage, socket: net.Socket, head: Buffer) => void this.onConnect(req, socket, head));
    server.on("upgrade", (_req: http.IncomingMessage, socket: net.Socket) => {
      // Plain ws:// through the proxy is not supported (wss:// goes through CONNECT and is checked).
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    });
    server.on("connection", (s: net.Socket) => {
      this.sockets.add(s);
      s.on("close", () => this.sockets.delete(s));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    this.server = server;
    this.port = (server.address() as net.AddressInfo).port;
  }

  proxySettings(profileKey: string): { server: string; bypass: string; username: string; password: string } {
    // "<-loopback>": loopback addresses go through the proxy too (Chromium bypasses them by default).
    return { server: `http://127.0.0.1:${this.port}`, bypass: "<-loopback>", username: profileKey, password: this.password };
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (!server) return;
    for (const s of this.sockets) s.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /** The profile key from Proxy-Authorization, or null (then 407). */
  private authorize(req: http.IncomingMessage): string | null {
    const header = req.headers["proxy-authorization"];
    if (!header || !/^basic /i.test(header)) return null;
    const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
    const i = decoded.indexOf(":");
    if (i < 1) return null;
    const given = Buffer.from(decoded.slice(i + 1));
    const want = Buffer.from(this.password);
    if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
    return decoded.slice(0, i);
  }

  private async onRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const profile = this.authorize(req);
    if (!profile) {
      res.writeHead(407, { "proxy-authenticate": 'Basic realm="redaktionen"', "content-length": "0" });
      res.end();
      return;
    }
    let url: URL;
    try {
      url = new URL(req.url ?? "");
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (url.protocol !== "http:") {
      this.blockPage(res, profile, url.hostname, `Bara http och https är tillåtet (inte ${url.protocol}).`);
      return;
    }
    const port = Number(url.port || 80);
    const verdict = await this.checkTarget(url.hostname, port);
    if (!verdict.ok) {
      this.blockPage(res, profile, url.hostname, verdict.reason);
      return;
    }
    const headers: http.OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(req.headers)) if (!HOP_BY_HOP.has(k.toLowerCase()) && v !== undefined) headers[k] = v;
    const addr = verdict.addresses[0]!;
    const upstream = http.request(
      { host: addr.address, family: addr.family, port, method: req.method, path: url.pathname + url.search, headers, setHost: false },
      (up) => {
        const out: http.OutgoingHttpHeaders = {};
        for (const [k, v] of Object.entries(up.headers)) if (!HOP_BY_HOP.has(k.toLowerCase()) && v !== undefined) out[k] = v;
        res.writeHead(up.statusCode ?? 502, out);
        up.pipe(res);
      },
    );
    upstream.setTimeout(60_000, () => upstream.destroy(new Error("timeout")));
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
      res.end("Sidan kunde inte nås.");
    });
    req.pipe(upstream);
  }

  private async onConnect(req: http.IncomingMessage, client: net.Socket, head: Buffer): Promise<void> {
    client.on("error", () => client.destroy());
    const profile = this.authorize(req);
    if (!profile) {
      client.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="redaktionen"\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    const m = /^(\[[^\]]+\]|[^:]+):(\d{1,5})$/.exec(req.url ?? "");
    if (!m) {
      client.end("HTTP/1.1 400 Bad Request\r\n\r\n");
      return;
    }
    const host = m[1]!.replace(/^\[|\]$/g, "");
    const port = Number(m[2]);
    const verdict = await this.checkTarget(host, port);
    if (!verdict.ok) {
      this.opts.onBlocked(profile, host, verdict.reason);
      client.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const addr = verdict.addresses[0]!;
    const upstream = net.connect({ host: addr.address, port, family: isIP(addr.address) || undefined });
    upstream.setTimeout(120_000, () => upstream.destroy());
    upstream.on("error", () => {
      if (client.writable) client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    });
    upstream.on("connect", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    client.on("close", () => upstream.destroy());
    upstream.on("close", () => client.destroy());
  }

  private blockPage(res: http.ServerResponse, profile: string, host: string, reason: string): void {
    this.opts.onBlocked(profile, host, reason);
    const body = `<!doctype html><meta charset="utf-8"><title>Spärrad</title><h1>Spärrad av Redaktionen</h1><p>${escapeHtml(reason)}</p>`;
    res.writeHead(403, { "content-type": "text/html; charset=utf-8", "x-redaktionen-blocked": "1", "content-length": Buffer.byteLength(body) });
    res.end(body);
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}
