import { parseRelayNotice, relayNoticeText, RELAY_BURST_MS, type RelayPreview } from "@redaktionen/shared";
import { and, eq, gte, inArray, lte } from "drizzle-orm";
import sharp from "sharp";
import { z } from "zod";
import type { AppContext } from "../context.js";
import { messages, webhookEvents, webhooks } from "../db/schema.js";
import { decryptSecret, sha256 } from "../lib/crypto.js";
import { notFound } from "../lib/errors.js";
import { privateThreadId } from "../services/bots.js";
import { relayAccess } from "./relay-subscription.js";

const conversation = z.object({
  account: z.object({ id: z.string().min(1), platform: z.literal("facebook") }),
  conversation: z.object({ id: z.string().min(1), platform: z.literal("messenger") }),
  messages: z.array(z.unknown()),
});
const inbound = z.object({
  id: z.string().min(1), direction: z.literal("in"), createdAt: z.iso.datetime(),
  fromName: z.string().nullish(), text: z.string().nullish(),
  attachments: z.array(z.unknown()).nullish(),
});
const media = z.object({ type: z.string().nullish(), mime_type: z.string().nullish(),
  payload: z.object({ sticker_id: z.union([z.number(), z.string()]).nullish(), url: z.string().nullish() }).nullish(),
  image_data: z.object({ preview_url: z.string().nullish(), url: z.string().nullish() }).nullish() });
const labels = new Map(Object.entries({
  image: "Bild", sticker: "Dekal", audio: "Ljud", video: "Video", file: "Fil", location: "Plats",
}));

// A Messenger sticker can arrive twice, as both an image and a sticker.
function attachments(items: unknown[], pictures: Map<string, string>) {
  const stickers = new Set<string>();
  return items.flatMap(item => {
    const data = media.safeParse(item).data;
    const sticker = data?.payload?.sticker_id;
    if (sticker != null) {
      if (stickers.has(String(sticker))) return [];
      stickers.add(String(sticker));
    }
    const kind = sticker != null ? "sticker" : data?.type ?? data?.mime_type?.split("/")[0] ?? "";
    const label = labels.get(kind) ?? "Bilaga";
    const url = data?.image_data?.preview_url ?? data?.image_data?.url ?? data?.payload?.url;
    if ((kind === "image" || kind === "sticker") && url && trustedPicture(url)) {
      const key = sticker != null ? "sticker:" + sticker : url;
      if (pictures.size < 4 && !pictures.has(key)) pictures.set(key, url);
      if (pictures.has(key)) return [{ label, image: [...pictures.keys()].indexOf(key) }];
    }
    return [{ label }];
  });
}

function trustedPicture(raw: string) {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.port && !url.username && !url.password &&
      /^(?:scontent|static|external)[a-z0-9.-]*\.fbcdn\.net$/.test(url.hostname);
  } catch { return false; }
}

// Neither Relay credentials nor browser cookies go to the CDN. Re-encode
// bounded raster content so signed URLs and original metadata stay off the client.
async function thumbnail(url: string, request: typeof fetch, signal: AbortSignal) {
  try {
    const image = await request(url, { method: "GET", credentials: "omit", redirect: "error", signal });
    if (!/^image\/(?:jpeg|png|gif|webp)(?:;|$)/i.test(image.headers.get("content-type") ?? "")) {
      await image.body?.cancel();
      return null;
    }
    const photo = sharp(await limitedBody(image, 6_000_000), { limitInputPixels: 24_000_000 });
    const { format } = await photo.metadata();
    if (!format || !["jpeg", "png", "gif", "webp"].includes(format)) return null;
    const bytes = await photo.rotate().resize(640, 480, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 80 }).toBuffer();
    return "data:image/webp;base64," + bytes.toString("base64");
  } catch { return null; }
}

async function limitedBody(response: Response, max: number) {
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > max) {
    await response.body?.cancel();
    throw notFound("Meddelandet");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > max) throw notFound("Meddelandet");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/** Only an authenticated owner can request previews, using their own bot's
 * notice IDs. The browser never supplies a Relay address, conversation or key.
 * Nothing from this response enters chat storage, the model or the audit log. */
export async function relayPreview(ctx: Pick<AppContext, "db" | "config">, botId: string, ownerId: string,
  ids: string[], request = fetch): Promise<RelayPreview> {
  const { db } = ctx;
  const threadId = await privateThreadId(db, botId);
  const rows = await db.select({ id: messages.id, hook: webhooks.id, text: messages.text, at: messages.createdAt })
    .from(messages).innerJoin(webhooks, eq(webhooks.id, messages.webhookId))
    .where(and(inArray(messages.id, ids), eq(messages.threadId, threadId), eq(messages.senderBotId, botId),
      eq(messages.senderType, "bot"), eq(messages.kind, "chat"), eq(webhooks.botId, botId),
      eq(webhooks.ownerId, ownerId), eq(webhooks.relayInbox, true))).orderBy(messages.createdAt);
  const first = rows[0], last = rows.at(-1);
  if (!first || !last || rows.length !== ids.length || last.at.getTime() - first.at.getTime() > RELAY_BURST_MS)
    throw notFound("Aviseringen");
  const notice = parseRelayNotice(first.text);
  if (!notice || rows.some(row => {
    const other = parseRelayNotice(row.text);
    return row.hook !== first.hook || other?.url !== notice.url || other.label !== notice.label;
  })) throw notFound("Aviseringen");

  const receipts = await db.select({ id: webhookEvents.eventId, at: webhookEvents.receivedAt, body: webhookEvents.body })
    .from(webhookEvents).where(and(eq(webhookEvents.webhookId, first.hook), eq(webhookEvents.botId, botId),
      eq(webhookEvents.status, "completed"), eq(webhookEvents.test, false),
      eq(webhookEvents.result, relayNoticeText(notice.label, notice.url)),
      gte(webhookEvents.receivedAt, new Date(first.at.getTime() - 5000)),
      lte(webhookEvents.receivedAt, new Date(last.at.getTime() + RELAY_BURST_MS + 5000))));
  const wanted = new Set<string>();
  const conversationId = decodeURIComponent(notice.url.slice(notice.url.lastIndexOf("/") + 1));
  // Older receipts predate noticeId. Pair each with the closest delivery of
  // the exact same link from its insert transaction, never the latest DM.
  const legacy: typeof receipts = [];
  const linked = new Set<string>();
  for (const receipt of receipts) {
    const data = JSON.parse(receipt.body);
    if (data.conversation?.id !== conversationId) continue;
    if (!data.noticeId) legacy.push(receipt);
    else if (ids.includes(data.noticeId)) {
      linked.add(data.noticeId);
      wanted.add(receipt.id);
    }
  }
  for (const row of rows) {
    if (linked.has(row.id)) continue;
    const gap = (e: { at: Date }) => Math.abs(e.at.getTime() - row.at.getTime());
    const nearest = legacy.filter(e => !wanted.has(e.id) && gap(e) <= 100).sort((a, b) => gap(a) - gap(b))[0];
    if (nearest) wanted.add(nearest.id);
  }
  if (!wanted.size) throw notFound("Meddelandet");
  const access = await relayAccess(db, botId, { ownerId });
  if (!access?.key) throw notFound("Relay-kopplingen");
  try {
    const url = "https://relay.notisen.se/v1/inbox/conversations/" + encodeURIComponent(conversationId);
    const response = await request(url, {
      method: "GET", headers: { authorization: "Bearer " + decryptSecret(access.key, ctx.config.secretsKey) },
      redirect: "error", signal: AbortSignal.timeout(6000),
    });
    const data = conversation.parse(JSON.parse((await limitedBody(response, 4_000_000)).toString("utf8")));
    // Relay can replace a local thread ID with the canonical ID. In either
    // case the page + original Meta message ID must match a signed delivery.
    if (data.conversation.id !== conversationId && !conversationId.startsWith("local:" + data.account.id + ":"))
      throw notFound("Tråden");
    const matches = data.messages.flatMap(item => {
      const m = inbound.safeParse(item).data;
      if (!m || !wanted.delete(sha256(JSON.stringify([data.account.id, m.id])))) return [];
      return [m];
    }).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    if (!matches.length) throw notFound("Meddelandet");
    const pictures = new Map<string, string>();
    const entries = matches.map(m => ({ text: m.text?.trim() ?? "", createdAt: m.createdAt,
      attachments: attachments(m.attachments ?? [], pictures) }));
    const deadline = AbortSignal.timeout(3500);
    const images = await Promise.all([...pictures.values()].map(url => thumbnail(url, request, deadline)));
    return { sender: matches.at(-1)?.fromName?.trim().slice(0, 100) || null, entries, images };
  } catch {
    // Don't report response payloads, names, private URLs or network errors.
    throw notFound("Meddelandet i Relay");
  }
}
