import { z } from "zod";
import { IdSchema, TimestampSchema } from "./common.js";

/** N-01: web push to the person's phone and computer (the installed app or the browser). */

/** GET /push/public-key — the VAPID public key the browser subscribes with (base64url). */
export const PushPublicKeyResponseSchema = z.object({ publicKey: z.string() });
export type PushPublicKeyResponse = z.infer<typeof PushPublicKeyResponseSchema>;

/** POST /push/subscribe — the browser's PushSubscription.toJSON(). The same endpoint again updates the row. */
export const PushSubscribeRequestSchema = z.object({
  endpoint: z.url().max(2000),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
});
export type PushSubscribeRequest = z.infer<typeof PushSubscribeRequestSchema>;

export const PushDeviceSchema = z.object({
  id: IdSchema,
  /** Swedish, short: "iPhone · Safari". */
  label: z.string(),
  createdAt: TimestampSchema,
  /** Last push the device's push service took. */
  lastOkAt: TimestampSchema.nullable(),
  /** Failed deliveries in a row. */
  failures: z.number().int(),
});
export type PushDevice = z.infer<typeof PushDeviceSchema>;

export const PushDeviceResponseSchema = z.object({ device: PushDeviceSchema });
export type PushDeviceResponse = z.infer<typeof PushDeviceResponseSchema>;

/** DELETE /push/subscribe — this device turns push off. */
export const PushUnsubscribeRequestSchema = z.object({ endpoint: z.url().max(2000) });
export type PushUnsubscribeRequest = z.infer<typeof PushUnsubscribeRequestSchema>;

/** GET /push/devices — your own devices only. */
export const PushDevicesResponseSchema = z.object({ devices: z.array(PushDeviceSchema) });
export type PushDevicesResponse = z.infer<typeof PushDevicesResponseSchema>;

/** POST /push/test — a test notification to all your devices. */
export const PushTestResponseSchema = z.object({
  sent: z.number().int(),
  failed: z.number().int(),
  /** Devices the push service said are gone (removed). */
  removed: z.number().int(),
});
export type PushTestResponse = z.infer<typeof PushTestResponseSchema>;

/** What the service worker receives (decrypted) in a push event. */
export interface PushPayload {
  title: string;
  body: string;
  /** Path in the app to open on click. */
  url: string;
  /** Collapses notifications about the same thing. */
  tag: string;
  /** "Väntar på dig" count for the app badge. */
  badge: number;
}
