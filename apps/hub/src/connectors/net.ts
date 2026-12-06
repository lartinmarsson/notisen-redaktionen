import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { isPublicAddress } from "../lib/ssrf.js";

/**
 * Network rules for connectors (SSRF).
 *
 * Admins are trusted to point a connector at an internal address. A remote server must not be
 * able to steer the hub at internal addresses through what it publishes, so:
 * - a connector URL is `https`, unless every address its host resolves to is loopback/private
 *   (then `http` is allowed too: an internal server);
 * - for a connector on a public address, every URL the hub learns from the server and calls
 *   (OAuth metadata, authorization/token/registration/revocation endpoints) must be `https`
 *   and resolve only to public addresses, and requests connect to exactly the checked addresses.
 *
 * Everything that touches the network goes through `ConnectorNet`, so tests can inject a
 * resolver and a transport without weakening the checks.
 */

export interface ResolvedAddress {
  address: string;
  family: number;
}

export interface ConnectorNet {
  /** All addresses of a hostname (not called for IP literals). */
  lookup(hostname: string): Promise<ResolvedAddress[]>;
  /** True if the address is on the public internet. */
  isPublic(address: string): boolean;
  /** Performs one request that connects only to `addresses` (redirects are not followed). */
  request(url: URL, addresses: ResolvedAddress[], init: RequestInit | undefined): Promise<Response>;
}

export class ConnectorNetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConnectorNetError";
  }
}

const MAX_BYTES = 1_000_000;
const TIMEOUT_MS = 15_000;

async function pinnedRequest(url: URL, addresses: ResolvedAddress[], init: RequestInit | undefined): Promise<Response> {
  const pinned: LookupFunction = (_host, options, cb) => {
    if (options.all) cb(null, addresses);
    else cb(null, addresses[0]!.address, addresses[0]!.family);
  };
  const headers: Record<string, string> = {};
  new Headers(init?.headers).forEach((v, k) => {
    headers[k] = v;
  });
  let body: string | undefined;
  if (init?.body != null) {
    if (typeof init.body === "string") body = init.body;
    else if (init.body instanceof URLSearchParams) {
      body = init.body.toString();
      headers["content-type"] ??= "application/x-www-form-urlencoded;charset=UTF-8";
    } else throw new ConnectorNetError("Okänt format på anropets innehåll.");
  }
  const signal = init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS);
  const mod = url.protocol === "https:" ? https : http;
  return new Promise<Response>((resolve, reject) => {
    const req = mod.request(url, { method: init?.method ?? "GET", headers, lookup: pinned, signal }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BYTES) {
          res.destroy(new ConnectorNetError("Serverns svar var för stort."));
          return;
        }
        chunks.push(chunk);
      });
      res.on("error", reject);
      res.on("end", () => {
        const status = res.statusCode ?? 0;
        const outHeaders = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (Array.isArray(v)) for (const x of v) outHeaders.append(k, x);
          else if (v !== undefined) outHeaders.set(k, v);
        }
        const nullBody = [101, 204, 205, 304].includes(status);
        resolve(new Response(nullBody ? null : Buffer.concat(chunks), { status, statusText: res.statusMessage ?? "", headers: outHeaders }));
      });
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

export const defaultConnectorNet: ConnectorNet = {
  lookup: (hostname) => dnsLookup(hostname, { all: true, verbatim: true }),
  isPublic: (address) => isPublicAddress(address, { allowLoopback: false }),
  request: pinnedRequest,
};

async function addressesOf(hostname: string, net: ConnectorNet): Promise<ResolvedAddress[]> {
  const host = hostname.replace(/^\[|\]$/g, "");
  const family = isIP(host);
  if (family) return [{ address: host, family }];
  return net.lookup(host);
}

/**
 * `internal` when every address of the URL's host is loopback/private; otherwise `public`
 * (including when the name cannot be resolved: the strict rules then apply).
 */
export async function hostScope(url: URL, net: ConnectorNet): Promise<"public" | "internal"> {
  let addrs: ResolvedAddress[];
  try {
    addrs = await addressesOf(url.hostname, net);
  } catch {
    return "public";
  }
  return addrs.length > 0 && addrs.every((a) => !net.isPublic(a.address)) ? "internal" : "public";
}

/** Rule for a remote connector's own URL; throws a Swedish message when it is not allowed. */
export async function checkConnectorUrl(raw: string, net: ConnectorNet): Promise<void> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConnectorNetError("Adressen är inte en giltig URL.");
  }
  if (url.protocol === "https:") return;
  if (url.protocol !== "http:") throw new ConnectorNetError("Adressen måste börja med https:// (eller http:// för en intern server).");
  if ((await hostScope(url, net)) === "public") {
    throw new ConnectorNetError("Adressen måste börja med https://. http:// går bara för servrar på interna eller lokala adresser.");
  }
}

/** A URL the server published that the hub will call: https, public addresses only. */
export async function checkPublishedUrl(raw: string, what: string, net: ConnectorNet): Promise<ResolvedAddress[]> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConnectorNetError(`Servern angav en ogiltig adress för ${what}.`);
  }
  if (url.protocol !== "https:") {
    throw new ConnectorNetError(`Servern angav en adress utan https för ${what} (${url.origin}). Den används inte.`);
  }
  let addrs: ResolvedAddress[];
  try {
    addrs = await addressesOf(url.hostname, net);
  } catch {
    throw new ConnectorNetError(`Adressen för ${what} (${url.hostname}) gick inte att slå upp.`);
  }
  if (addrs.length === 0 || addrs.some((a) => !net.isPublic(a.address))) {
    throw new ConnectorNetError(
      `Servern pekar ${what} till en intern eller privat adress (${url.hostname}). Det är inte tillåtet för en koppling på en publik adress.`,
    );
  }
  return addrs;
}

/** The authorization URL handed to the browser: only http(s). */
export function checkBrowserUrl(url: URL): void {
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new ConnectorNetError("Servern angav en inloggningsadress som inte är http eller https.");
  }
}

/**
 * A fetch for a connector on a public address: every request must be https and connect only
 * to public addresses. Refusals are remembered in `violations` (the SDK swallows some errors
 * during discovery), so the caller can report the first one.
 */
export function guardedFetch(net: ConnectorNet, violations: Error[]): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    let addrs: ResolvedAddress[];
    try {
      addrs = await checkPublishedUrl(url.href, "en inloggningsadress", net);
    } catch (err) {
      violations.push(err as Error);
      throw err;
    }
    return net.request(url, addrs, init);
  }) as typeof fetch;
}
