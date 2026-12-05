const SECRET_KEY_WORDS = new Set([
  "password", "passwd", "pass", "passphrase", "secret", "token", "apikey", "authorization", "auth",
  "cookie", "credential", "credentials", "privatekey", "pin",
]);

/** "apiKey", "access_token", "X-Api-Key" → secret; "tokensIn", "keyword" → not. */
function isSecretKey(key: string): boolean {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return words.some((w, i) => SECRET_KEY_WORDS.has(w) || SECRET_KEY_WORDS.has(w + (words[i + 1] ?? "")));
}

const SECRET_VALUE_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}/g, // OpenAI-style keys
  /\bxai-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g, // GitHub tokens
  /\bxox[abpors]-[A-Za-z0-9-]{10,}/g, // Slack tokens
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key ids
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, // JWTs
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

export const REDACTED = "[dold]";

function redactString(value: string): string {
  let out = value;
  for (const pattern of SECRET_VALUE_PATTERNS) out = out.replace(pattern, REDACTED);
  return out;
}

/** Deep copy with secret-looking values replaced, for logs and the tool-call record. */
export function redactSecrets(value: unknown, keyHint = ""): unknown {
  if (keyHint && isSecretKey(keyHint) && value !== null && typeof value !== "object") {
    return REDACTED;
  }
  if (typeof value === "string") return redactString(value);
  if (Array.isArray(value)) return value.map((v) => redactSecrets(v));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactSecrets(v, k);
    return out;
  }
  return value;
}

export function redactObject(value: Record<string, unknown>): Record<string, unknown> {
  return redactSecrets(value) as Record<string, unknown>;
}
