import type { Notification, PushDevice, PushPayload, PushSubscribeRequest, PushTestResponse } from "@redaktionen/shared";
import { and, asc, eq, gte, inArray, sql } from "drizzle-orm";
import type { AppContext } from "../context.js";
import { pendingHref } from "@redaktionen/shared";
import { pushSubscriptions, pushVapid } from "../db/schema.js";
import { badRequest, notFound } from "../lib/errors.js";
import { decryptSecret, encryptSecret } from "../lib/crypto.js";
import { redactSecrets } from "../lib/redact.js";
import { iso } from "../lib/time.js";
import type { NotificationChannel } from "../proactive/notifications.js";
import {
  allowedEndpoint,
  assertP256Point,
  assertVapidKeys,
  fromB64url,
  generateVapidKeys,
  type SendOptions,
  sendPush,
  type VapidKeys,
} from "./webpush.js";

type SubscriptionRow = typeof pushSubscriptions.$inferSelect;

/** Devices per person; the oldest goes when a new one subscribes beyond this. */
const MAX_DEVICES = 20;
/** A device whose push service has failed this many times in a row is forgotten. */
const MAX_FAILURES = 25;
const BODY_MAX = 150;

/**
 * N-01: web push (VAPID) to the person's devices. A delivery channel of the notification service: whatever
 * the notification rules deliver (now, or when held notifications are released) also goes to the phone,
 * so there is no second set of rules here. Sending never blocks the notification path.
 */
export class PushService implements NotificationChannel {
  readonly name = "push";
  private keysPromise: Promise<VapidKeys> | null = null;
  private readonly inFlight = new Set<Promise<unknown>>();

  constructor(private readonly app: AppContext) {}

  // ------------------------------------------------------------------ keys

  /** The VAPID pair: from env, else the stored one, else generated once and stored (private key encrypted). */
  keys(): Promise<VapidKeys> {
    if (!this.keysPromise) {
      this.keysPromise = this.loadKeys().catch((err) => {
        this.keysPromise = null;
        throw err;
      });
    }
    return this.keysPromise;
  }

  private async loadKeys(): Promise<VapidKeys> {
    const { config, db } = this.app;
    if (config.push.vapidPublicKey && config.push.vapidPrivateKey) {
      const keys = { publicKey: config.push.vapidPublicKey, privateKey: config.push.vapidPrivateKey };
      try {
        assertVapidKeys(keys);
      } catch {
        throw new Error("VAPID_PUBLIC_KEY och VAPID_PRIVATE_KEY är inte ett giltigt nyckelpar (base64url, P-256).");
      }
      return keys;
    }
    let [row] = await db.select().from(pushVapid).where(eq(pushVapid.id, "default"));
    if (!row) {
      const fresh = generateVapidKeys();
      await db
        .insert(pushVapid)
        .values({ id: "default", publicKey: fresh.publicKey, privateKeyEnc: encryptSecret(fresh.privateKey, config.secretsKey) })
        .onConflictDoNothing();
      [row] = await db.select().from(pushVapid).where(eq(pushVapid.id, "default"));
    }
    let privateKey: string;
    try {
      privateKey = decryptSecret(row!.privateKeyEnc, config.secretsKey);
    } catch {
      throw new Error("Den sparade VAPID-nyckeln går inte att öppna med SECRETS_KEY (byt nyckel med secrets:rotate).");
    }
    return { publicKey: row!.publicKey, privateKey };
  }

  async publicKey(): Promise<string> {
    return (await this.keys()).publicKey;
  }

  // ------------------------------------------------------------------ devices

  /** Startup checks must not re-enable a removed device or claim it from another owner. */
  async subscriptionId(userId: string, input: PushSubscribeRequest): Promise<string | null> {
    const [row] = await this.app.db.select({ id: pushSubscriptions.id }).from(pushSubscriptions).where(and(
      eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, input.endpoint),
      eq(pushSubscriptions.p256dh, input.keys.p256dh), eq(pushSubscriptions.auth, input.keys.auth),
    ));
    return row?.id ?? null;
  }

  async subscribe(userId: string, input: PushSubscribeRequest, userAgent: string | undefined): Promise<PushDevice> {
    if (!allowedEndpoint(input.endpoint, this.app.config.push.allowAnyEndpoint)) {
      throw badRequest("Adressen för pushnotiser godtas inte.");
    }
    try {
      assertP256Point(fromB64url(input.keys.p256dh));
    } catch {
      throw badRequest("Enhetens nyckel för pushnotiser är ogiltig.");
    }
    if (fromB64url(input.keys.auth).length !== 16) throw badRequest("Enhetens nyckel för pushnotiser är ogiltig.");
    const ua = userAgent?.slice(0, 400) ?? null;
    const values = { userId, p256dh: input.keys.p256dh, auth: input.keys.auth, userAgent: ua, label: deviceLabel(ua) };
    const [row] = await this.app.db
      .insert(pushSubscriptions)
      .values({ endpoint: input.endpoint, ...values })
      // Sync is not a successful delivery. Never move the previous owner's
      // delivery history to a new person signing in on the same device.
      .onConflictDoUpdate({
        target: pushSubscriptions.endpoint,
        set: {
          ...values,
          failures: sql`case when ${pushSubscriptions.userId} = excluded.user_id then ${pushSubscriptions.failures} else 0 end`,
          lastOkAt: sql`case when ${pushSubscriptions.userId} = excluded.user_id then ${pushSubscriptions.lastOkAt} else null end`,
        },
      })
      .returning();
    const all = await this.app.db
      .select({ id: pushSubscriptions.id })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.userId, userId))
      .orderBy(asc(pushSubscriptions.createdAt));
    const extra = all.filter((r) => r.id !== row!.id).slice(0, Math.max(0, all.length - MAX_DEVICES));
    if (extra.length) await this.app.db.delete(pushSubscriptions).where(and(
      eq(pushSubscriptions.userId, userId), inArray(pushSubscriptions.id, extra.map((r) => r.id)),
    ));
    return toDevice(row!);
  }

  async unsubscribe(userId: string, endpoint: string): Promise<void> {
    await this.app.db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)));
  }

  async devices(userId: string): Promise<PushDevice[]> {
    const rows = await this.app.db
      .select()
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.userId, userId))
      .orderBy(asc(pushSubscriptions.createdAt));
    return rows.map(toDevice);
  }

  async removeDevice(userId: string, id: string): Promise<void> {
    const gone = await this.app.db
      .delete(pushSubscriptions)
      .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.id, id)))
      .returning({ id: pushSubscriptions.id });
    if (gone.length === 0) throw notFound("Enheten");
  }

  // ------------------------------------------------------------------ sending

  /** NotificationChannel: a delivered notification also goes to the person's devices (fire and forget). */
  deliver(userId: string, notification: Notification): void {
    this.track(
      this.sendNotification(userId, notification).catch((err) =>
        console.error("push failed", err instanceof Error ? err.message : String(err)),
      ),
    );
  }

  private async sendNotification(userId: string, n: Notification): Promise<void> {
    const subs = await this.subscriptions(userId);
    if (subs.length === 0) return;
    const payload: PushPayload = {
      title: n.botName ?? "Stringer",
      body: pushBody(n),
      url: hrefFor(n),
      tag: n.link?.type === "report_decision" ? `beslut-${n.link.id}` : n.botId ? `bot-${n.botId}` : `notis-${n.kind}`,
      badge: await this.app.exchanges.inboxCount(userId),
    };
    const urgent = n.urgent || n.kind === "approval";
    await this.sendTo(subs, payload, { ttlSeconds: urgent ? 24 * 3600 : 12 * 3600, urgency: urgent ? "high" : "normal" });
  }

  /** An explicit device is never allowed to fall back to a broadcast. */
  async test(userId: string, deviceId?: string): Promise<PushTestResponse> {
    const subs = await this.subscriptions(userId, deviceId);
    if (deviceId !== undefined && subs.length === 0) throw notFound("Enheten");
    const payload: PushPayload = {
      title: "Stringer",
      body: "Testnotis: pushnotiser fungerar på den här enheten.",
      url: "/",
      tag: "test",
      badge: await this.app.exchanges.inboxCount(userId),
    };
    return this.sendTo(subs, payload, { ttlSeconds: 600, urgency: "high" });
  }

  /** The person's devices the hub may send to: only the push services' addresses (checked again on every send). */
  private async subscriptions(userId: string, deviceId?: string): Promise<SubscriptionRow[]> {
    const rows = await this.app.db.select().from(pushSubscriptions).where(and(
      eq(pushSubscriptions.userId, userId), deviceId !== undefined ? eq(pushSubscriptions.id, deviceId) : undefined,
    ));
    return rows.filter((s) => allowedEndpoint(s.endpoint, this.app.config.push.allowAnyEndpoint));
  }

  private async sendTo(subs: SubscriptionRow[], payload: PushPayload, opts: Omit<SendOptions, "timeoutMs">): Promise<PushTestResponse> {
    const out: PushTestResponse = { sent: 0, failed: 0, removed: 0 };
    if (subs.length === 0) return out;
    const keys = await this.keys();
    const { db, config } = this.app;
    await Promise.all(
      subs.map(async (s) => {
        const res = await sendPush(s, payload, keys, config.push.subject, { ...opts, timeoutMs: config.push.timeoutMs });
        // The endpoint may have changed owner while the push service answered.
        const sameDevice = and(eq(pushSubscriptions.id, s.id), eq(pushSubscriptions.userId, s.userId));
        if (res.ok) {
          out.sent += 1;
          await db.update(pushSubscriptions).set({ lastOkAt: new Date(), failures: 0 }).where(sameDevice);
        } else if (res.gone) {
          out.removed += 1;
          await db.delete(pushSubscriptions).where(sameDevice);
        } else {
          out.failed += 1;
          console.error(`push to ${new URL(s.endpoint).host} failed (status ${res.status})`);
          const [row] = await db
            .update(pushSubscriptions)
            .set({ failures: sql`${pushSubscriptions.failures} + 1` })
            .where(sameDevice)
            .returning({ failures: pushSubscriptions.failures });
          if (row && row.failures >= MAX_FAILURES) {
            await db.delete(pushSubscriptions).where(and(sameDevice, gte(pushSubscriptions.failures, MAX_FAILURES)));
          }
        }
      }),
    );
    return out;
  }

  private track(p: Promise<unknown>): void {
    this.inFlight.add(p);
    void p.finally(() => this.inFlight.delete(p));
  }

  /** Waits for pushes under way (tests; shutdown). */
  async idle(): Promise<void> {
    while (this.inFlight.size) await Promise.allSettled([...this.inFlight]);
  }
}

function toDevice(r: SubscriptionRow): PushDevice {
  return { id: r.id, label: r.label, createdAt: iso(r.createdAt), lastOkAt: r.lastOkAt ? iso(r.lastOkAt) : null, failures: r.failures };
}

/**
 * The notification's text for a lock screen. Approval cards' own words (recipients, amounts, message text)
 * never go out: only the notification's title ("En bot väntar på ditt godkännande").
 */
export function pushBody(n: Pick<Notification, "kind" | "title" | "body">): string {
  const raw = n.kind === "approval" ? n.title : n.body ? `${n.title} – ${n.body}` : n.title;
  const text = String(redactSecrets(raw)).replace(/\s+/g, " ").trim();
  return text.length > BODY_MAX ? `${text.slice(0, BODY_MAX - 1).trimEnd()}…` : text;
}

/** Where a notification leads in the app (the same places as the notification list's links). */
export function hrefFor(n: Pick<Notification, "botId" | "link">): string {
  const bot = n.botId;
  switch (n.link?.type) {
    case "approval":
    case "suggestion":
    case "report_decision":
      return pendingHref(n.link, bot);
    case "routine":
    case "connector_trigger":
      return bot ? `/bot/${bot}?flik=automatik` : "/vantar";
    case "run":
      return bot ? `/bot/${bot}?flik=aktivitet&uppdrag=${n.link.id}` : "/vantar";
    case "connector":
      return `/kopplingar/${n.link.id}`;
    case "brief":
      return bot ? `/bot/${bot}` : "/";
    case "bot":
      return `/bot/${n.link.id}`;
    case "improvement":
      return bot ? `/vantar?bot=${bot}` : "/vantar";
    case "browser_login":
      return bot ? `/bot/${bot}?inloggning=${n.link.id}` : "/vantar";
    case undefined:
      return bot ? `/bot/${bot}` : "/vantar";
  }
}

/** "iPhone · Safari", "Windows · Edge" from the User-Agent (only for the device list). */
export function deviceLabel(ua: string | null): string {
  if (!ua) return "Okänd enhet";
  const os = /iPhone/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua)
      ? "iPad"
      : /Android/.test(ua)
        ? "Android"
        : /Macintosh|Mac OS X/.test(ua)
          ? "Mac"
          : /Windows/.test(ua)
            ? "Windows"
            : /Linux|X11/.test(ua)
              ? "Linux"
              : null;
  const browser = /Edg(A|iOS)?\//.test(ua)
    ? "Edge"
    : /SamsungBrowser/.test(ua)
      ? "Samsung Internet"
      : /OPR\//.test(ua)
        ? "Opera"
        : /Firefox|FxiOS/.test(ua)
          ? "Firefox"
          : /Chrome|CriOS/.test(ua)
            ? "Chrome"
            : /Safari/.test(ua)
              ? "Safari"
              : null;
  return [os, browser].filter(Boolean).join(" · ") || "Okänd enhet";
}
