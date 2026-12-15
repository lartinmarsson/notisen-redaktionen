import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { sha256 } from "../lib/crypto.js";

type InboxDelivery =
  | { kind: "invalid" }
  | { kind: "test" }
  | { kind: "ignored" }
  | { kind: "message"; eventId: string; body: Buffer; accountId: string; notice: string };

// Relay retries the original signed envelope for a little over two days.
const MAX_AGE = 72 * 60 * 60_000;
const MAX_FUTURE = 5 * 60_000;
const envelope = z.object({
  id: z.string().trim().min(1).max(200),
  event: z.string().min(1).max(100),
  timestamp: z.iso.datetime(),
});
const accountId = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/);
const conversationId = z.string().regex(/^(?:[A-Za-z0-9_-]{1,256}|local:[A-Za-z0-9_-]{1,160}:[A-Za-z0-9_-]{1,128})$/);
// Relay's announceInbound emits no direction flag. Reject contradictory flags
// if a sender supplies them (including the direction used by the inbox API).
const inbound = z.object({
  direction: z.enum(["in", "inbound"]).optional(),
  isFromPage: z.literal(false).optional(),
  fromPage: z.literal(false).optional(),
  isEcho: z.literal(false).optional(),
  is_echo: z.literal(false).optional(),
  outbound: z.literal(false).optional(),
});
const inboundDelivery = inbound.extend({ message: inbound });
const attachment = z.object({ type: z.unknown().optional(), mime_type: z.unknown().optional() });
const delivery = z.object({
  account: z.object({
    id: accountId, accountId: accountId.optional(), platform: z.string(),
    displayName: z.string().nullish(), site: z.string().nullish(),
  }),
  conversation: z.object({ id: conversationId, platform: z.string().optional() }),
  message: z.object({
    id: z.string().regex(/^\S{1,1024}$/), conversationId,
    platform: z.string(), source: z.string(), createdAt: z.iso.datetime(),
    text: z.string().nullish(), attachments: z.array(attachment).default([]),
  }),
});

// Meta uses type for live deliveries and e.g. mime_type for synced files.
// Never pass names, payloads, download URLs or arbitrary type strings along.
function attachmentType(item: z.infer<typeof attachment>): string {
  const type = typeof item.type === "string" ? item.type.toLowerCase() : "";
  if (["image", "audio", "video", "file", "sticker", "location", "fallback"].includes(type)) return type;
  const mime = typeof item.mime_type === "string" ? item.mime_type.toLowerCase() : "";
  return /^(image|audio|video)\//.exec(mime)?.[1] ?? (mime.startsWith("application/") ? "file" : "other");
}

/** The actual inbox text, attachments and sender name stay in Relay. */
export function relayInboxUrl(webOrigin: string, id: string) {
  return webOrigin + "/api/hooks/" + id;
}

/** Verify X-Relay-Signature against the exact bytes before parsing. No routing,
 * identity, deduplication or freshness decision uses a delivery header. */
export function readRelayInbox(secret: string, signature: string, raw: Buffer, now: Date): InboxDelivery {
  if (!secret.trim() || !/^[a-f0-9]{64}$/.test(signature)) return { kind: "invalid" };
  const mac = createHmac("sha256", secret).update(raw).digest();
  if (!timingSafeEqual(mac, Buffer.from(signature, "hex"))) return { kind: "invalid" };
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch {
    return { kind: "invalid" };
  }
  const meta = envelope.safeParse(payload);
  if (!meta.success) return { kind: "invalid" };
  const age = now.getTime() - Date.parse(meta.data.timestamp);
  if (!Number.isFinite(age) || age < -MAX_FUTURE || age > MAX_AGE) return { kind: "invalid" };
  if (meta.data.event === "webhook.test") return { kind: "test" };
  if (meta.data.event !== "message.received") return { kind: "ignored" };

  const result = delivery.safeParse(payload);
  if (!result.success) return { kind: "invalid" };
  const { account, message, conversation } = result.data;
  if (account.platform !== "facebook" || message.platform !== "messenger" ||
      (conversation.platform !== undefined && conversation.platform !== "messenger") ||
      (message.source !== "webhook" && message.source !== "sync") ||
      !inboundDelivery.safeParse(payload).success) {
    return { kind: "ignored" };
  }
  if ((account.accountId !== undefined && account.accountId !== account.id) ||
      conversation.id !== message.conversationId ||
      (conversation.id.startsWith("local:") && !conversation.id.startsWith("local:" + account.id + ":"))) {
    return { kind: "invalid" };
  }
  const label = (account.displayName?.trim() || account.site || "Facebook").replace(/[^\p{L}\p{M}\p{N} &-]/gu, "").slice(0, 100).trim() || "Facebook";
  const url = "https://relay.notisen.se/status/inkorg/tradar/" + encodeURIComponent(conversation.id);
  const notice = "**" + label + "** har fått ett nytt privat meddelande på Facebook. [Öppna i Relay](" + url + ")";
  const body = Buffer.from(JSON.stringify({
    event: "message.received",
    account: { displayName: label },
    conversation: { id: conversation.id, url },
    message: {
      platform: "messenger", source: message.source, createdAt: message.createdAt,
      attachmentCount: message.attachments.length, attachmentTypes: [...new Set(message.attachments.map(attachmentType))],
    },
  }));
  // One Meta message can be delivered through multiple events or retried.
  return { kind: "message", accountId: account.id, eventId: sha256(JSON.stringify([account.id, message.id])), body, notice };
}
