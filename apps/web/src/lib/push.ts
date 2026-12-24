"use client";

import type { PushDevice } from "@redaktionen/shared";
import { api } from "./api";

/** N-01: the app as installed app and web push, on the browser side. */

/** Automated browsers (the e2e suite) get no service worker and no install hints. */
export const isAutomated = (): boolean => typeof navigator !== "undefined" && navigator.webdriver === true;

export function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/** iPhone/iPad (iPadOS says "Macintosh" but has touch). */
export function isIos(): boolean {
  if (typeof navigator === "undefined") return false;
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1);
}

export function isExpoIos(): boolean {
  return typeof navigator !== "undefined" && /\bStringer-iOS\//i.test(navigator.userAgent);
}

export function pushSupported(): boolean {
  return typeof window !== "undefined" && window.isSecureContext && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

export type PushState =
  /** iOS in Safari, not installed: push only works from the home screen app. */
  | "ios-install-first"
  | "unsupported"
  | "denied"
  | "off"
  | "on";

export async function pushState(): Promise<PushState> {
  if (isExpoIos() || (isIos() && !isStandalone())) return "ios-install-first";
  if (!pushSupported()) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  const sub = await currentSubscription();
  return sub && Notification.permission === "granted" ? "on" : "off";
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration("/");
  if (existing) return existing;
  await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
  return navigator.serviceWorker.ready;
}

async function currentSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration("/");
  return reg ? reg.pushManager.getSubscription() : null;
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const b64 = base64url.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(base64url.length / 4) * 4, "=");
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return false;
  const x = new Uint8Array(a);
  return x.length === b.length && x.every((v, i) => v === b[i]);
}

function subscriptionBody(sub: PushSubscription) {
  const json = sub.toJSON();
  return { endpoint: sub.endpoint, keys: { p256dh: json.keys?.p256dh ?? "", auth: json.keys?.auth ?? "" } };
}

/**
 * "Slå på": asks for permission (must run in the click: iOS needs a user gesture), subscribes with the hub's
 * key and registers the device. Returns this device's id, or the reason it could not.
 */
export async function enablePush(): Promise<{ deviceId: string } | { error: string }> {
  if (isExpoIos() || (isIos() && !isStandalone())) return { error: "Öppna Stringer från hemskärmen för att aktivera push." };
  if (!pushSupported()) return { error: "Den här webbläsaren kan inte ta emot pushnotiser." };
  const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
  if (permission !== "granted") {
    return { error: permission === "denied" ? "Notiser är blockerade för Stringer i webbläsarens inställningar." : "Du gav inte tillstånd till notiser." };
  }
  const reg = await registration();
  const { publicKey } = await api.pushPublicKey();
  const key = keyBytes(publicKey);
  let sub = await reg.pushManager.getSubscription();
  // A subscription made with another key (the hub's key changed) cannot be used: start over.
  if (sub && !sameKey(sub.options.applicationServerKey, key)) {
    await sub.unsubscribe().catch(() => undefined);
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const { device } = await api.pushSubscribe(subscriptionBody(sub));
  return { deviceId: device.id };
}

/** Only check. A device removed from another client must stay off until the owner opts in again. */
export async function registeredPushDevice(): Promise<string | null> {
  if (!pushSupported() || Notification.permission !== "granted") return null;
  const sub = await currentSubscription();
  if (!sub) return null;
  const { publicKey } = await api.pushPublicKey();
  if (!sameKey(sub.options.applicationServerKey, keyBytes(publicKey))) return null;
  return (await api.pushStatus(subscriptionBody(sub))).deviceId;
}

/** "Stäng av" here, and on sign-out: the hub forgets this device and the browser drops the subscription. */
export async function disablePush(): Promise<void> {
  const sub = await currentSubscription().catch(() => null);
  if (!sub) return;
  await api.pushUnsubscribe(sub.endpoint).catch(() => undefined);
  await sub.unsubscribe().catch(() => undefined);
}

export type { PushDevice };
