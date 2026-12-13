import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from "node:crypto";

/**
 * N-01: standard Web Push with node's own crypto, no extra dependency:
 * - payload encryption "aes128gcm" (RFC 8291 on RFC 8188), one record;
 * - VAPID (RFC 8292): an ES256 JWT for the push service's origin plus our public key.
 * Keys are base64url: public keys as uncompressed P-256 points (65 bytes), the private key as 32 bytes.
 */

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

export interface PushTarget {
  endpoint: string;
  /** The browser's ECDH public key (base64url, 65 bytes). */
  p256dh: string;
  /** The browser's auth secret (base64url, 16 bytes). */
  auth: string;
}

export const b64url = (b: Buffer | Uint8Array): string => Buffer.from(b).toString("base64url");
export const fromB64url = (s: string): Buffer => Buffer.from(s, "base64url");

export function generateVapidKeys(): VapidKeys {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { publicKey: b64url(ecdh.getPublicKey()), privateKey: b64url(padKey(ecdh.getPrivateKey())) };
}

/** Private keys can come out of OpenSSL shorter than 32 bytes (leading zeros). */
function padKey(k: Buffer): Buffer {
  return k.length >= 32 ? k : Buffer.concat([Buffer.alloc(32 - k.length), k]);
}

/** Throws unless `publicKey` is a point on P-256 in uncompressed form (RFC 8291 §7: validate the key). */
export function assertP256Point(publicKey: Buffer): void {
  if (publicKey.length !== 65 || publicKey[0] !== 4) throw new Error("not an uncompressed P-256 point");
  // computeSecret rejects points that are not on the curve.
  const probe = createECDH("prime256v1");
  probe.generateKeys();
  probe.computeSecret(publicKey);
}

/** Checks that a VAPID pair belongs together and is well formed. */
export function assertVapidKeys(keys: VapidKeys): void {
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(fromB64url(keys.privateKey));
  if (!ecdh.getPublicKey().equals(fromB64url(keys.publicKey))) throw new Error("VAPID_PUBLIC_KEY hör inte ihop med VAPID_PRIVATE_KEY");
}

export interface EncryptOptions {
  /** Tests (RFC 8291 Appendix A): fixed salt and application server key pair. */
  salt?: Buffer;
  asPrivateKey?: Buffer;
}

/** The request body for one push message: header (salt, record size, our ephemeral key) + one encrypted record. */
export function encryptPayload(plaintext: Buffer, target: Pick<PushTarget, "p256dh" | "auth">, opts: EncryptOptions = {}): Buffer {
  const uaPublic = fromB64url(target.p256dh);
  const authSecret = fromB64url(target.auth);
  const salt = opts.salt ?? randomBytes(16);
  const ecdh = createECDH("prime256v1");
  if (opts.asPrivateKey) ecdh.setPrivateKey(opts.asPrivateKey);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const ecdhSecret = ecdh.computeSecret(uaPublic);

  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", ecdhSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));

  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  // A single (last) record: the plaintext, then the padding delimiter 0x02, no padding.
  const ciphertext = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);

  const header = Buffer.alloc(16 + 4 + 1);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, ciphertext]);
}

/** The Authorization header for a push to `endpoint` (RFC 8292): "vapid t=<jwt>, k=<public key>". */
export function vapidAuthorization(endpoint: string, keys: VapidKeys, subject: string, nowMs = Date.now()): string {
  const aud = new URL(endpoint).origin;
  const header = b64url(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  // At most 24 h ahead (RFC 8292); 12 h leaves room for clock skew.
  const claims = b64url(Buffer.from(JSON.stringify({ aud, exp: Math.floor(nowMs / 1000) + 12 * 3600, sub: subject })));
  const pub = fromB64url(keys.publicKey);
  const key = createPrivateKey({
    key: { kty: "EC", crv: "P-256", d: keys.privateKey, x: b64url(pub.subarray(1, 33)), y: b64url(pub.subarray(33, 65)) },
    format: "jwk",
  });
  const signature = sign("sha256", Buffer.from(`${header}.${claims}`), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${header}.${claims}.${b64url(signature)}, k=${keys.publicKey}`;
}

export interface SendResult {
  /** HTTP status from the push service; 0 = no answer (network error or timeout). */
  status: number;
  /** The device is gone for good (404/410): forget the subscription. */
  gone: boolean;
  ok: boolean;
}

export interface SendOptions {
  ttlSeconds: number;
  urgency: "very-low" | "low" | "normal" | "high";
  timeoutMs: number;
}

/** Sends one encrypted push message. Never throws; the result says what happened. */
export async function sendPush(target: PushTarget, payload: object, keys: VapidKeys, subject: string, opts: SendOptions): Promise<SendResult> {
  try {
    const body = encryptPayload(Buffer.from(JSON.stringify(payload)), target);
    const res = await fetch(target.endpoint, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(opts.timeoutMs),
      headers: {
        Authorization: vapidAuthorization(target.endpoint, keys, subject),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: String(opts.ttlSeconds),
        Urgency: opts.urgency,
      },
      body,
    });
    await res.arrayBuffer().catch(() => undefined);
    return { status: res.status, ok: res.status >= 200 && res.status < 300, gone: res.status === 404 || res.status === 410 };
  } catch {
    return { status: 0, ok: false, gone: false };
  }
}

/** Push services the hub sends to (https only): Chrome/Android, Firefox, Safari/iOS, Edge/Windows. */
const PUSH_HOSTS = ["fcm.googleapis.com", "android.googleapis.com", "push.services.mozilla.com", "push.apple.com", "notify.windows.com"];

/** Whether the hub may POST to this subscription endpoint (no SSRF through a made-up address). */
export function allowedEndpoint(endpoint: string, allowAny: boolean): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (allowAny) return url.protocol === "https:" || url.protocol === "http:";
  if (url.protocol !== "https:" || url.port !== "" || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  return PUSH_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}
