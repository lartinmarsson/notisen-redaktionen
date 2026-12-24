import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { PushPayload } from "@redaktionen/shared";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pushSubscriptions, pushVapid, users } from "../src/db/schema.js";
import { decryptSecret } from "../src/lib/crypto.js";
import { deviceLabel, hrefFor, PushService, pushBody } from "../src/push/service.js";
import { allowedEndpoint, b64url, encryptPayload, fromB64url, vapidAuthorization } from "../src/push/webpush.js";
import { toolCall } from "./support/connectors.js";
import { testConfig } from "./support/env.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

// ------------------------------------------------------------------ the crypto against the RFCs

it("links directly to a specific decision or a previously handled suggestion", () => {
  expect(hrefFor({ botId: "bot", link: { type: "report_decision", id: "card" } })).toBe("/vantar?beslut=card&chatt=bot");
  expect(hrefFor({ botId: "bot", link: { type: "suggestion", id: "proposal" } })).toBe("/vantar?forslag=proposal");
});

describe("web push crypto (RFC 8291, RFC 8292)", () => {
  it("encrypts RFC 8291's example to exactly the example's body", () => {
    const body = encryptPayload(
      Buffer.from("When I grow up, I want to be a watermelon"),
      { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" },
      { salt: fromB64url("DGv6ra1nlYgDCS1FRnbzlw"), asPrivateKey: fromB64url("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw") },
    );
    expect(b64url(body)).toBe(
      "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT" +
        "pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    );
  });

  it("signs a VAPID JWT for the push service's origin that verifies with the public key", () => {
    const keys = testConfig().push;
    const auth = vapidAuthorization("https://fcm.googleapis.com/fcm/send/abc", { publicKey: keys.vapidPublicKey!, privateKey: keys.vapidPrivateKey! }, "mailto:x@example.se");
    const claims = checkVapid(auth, keys.vapidPublicKey!);
    expect(claims).toMatchObject({ aud: "https://fcm.googleapis.com", sub: "mailto:x@example.se" });
    expect(claims.exp).toBeGreaterThan(Date.now() / 1000);
    expect(claims.exp).toBeLessThanOrEqual(Date.now() / 1000 + 24 * 3600);
  });

  it("sends only to the push services over https unless the test switch is on", () => {
    expect(allowedEndpoint("https://fcm.googleapis.com/fcm/send/x", false)).toBe(true);
    expect(allowedEndpoint("https://web.push.apple.com/abc", false)).toBe(true);
    expect(allowedEndpoint("https://updates.push.services.mozilla.com/wpush/v2/x", false)).toBe(true);
    expect(allowedEndpoint("https://wns2-db5p.notify.windows.com/w/?token=x", false)).toBe(true);
    expect(allowedEndpoint("http://fcm.googleapis.com/fcm/send/x", false)).toBe(false);
    expect(allowedEndpoint("https://fcm.googleapis.com:8443/x", false)).toBe(false);
    expect(allowedEndpoint("https://evilfcm.googleapis.com.example.se/x", false)).toBe(false);
    expect(allowedEndpoint("https://127.0.0.1/x", false)).toBe(false);
    expect(allowedEndpoint("http://127.0.0.1:9/x", true)).toBe(true);
    expect(allowedEndpoint("file:///etc/passwd", true)).toBe(false);
  });

  it("an approval's push text is only the notification's title, never the card's words; text is cut", () => {
    expect(pushBody({ kind: "approval", title: "En bot väntar på ditt godkännande", body: "Skicka mejl till anna@example.se" })).toBe(
      "En bot väntar på ditt godkännande",
    );
    const long = pushBody({ kind: "suggestion", title: "Nytt förslag", body: "x".repeat(400) });
    expect(long.length).toBe(150);
    expect(long.endsWith("…")).toBe(true);
    expect(pushBody({ kind: "run_failed", title: "Fel", body: "nyckel sk-abcdefghijklmnopqrstuvwx" })).not.toContain("sk-abcdefghij");
    expect(deviceLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1")).toBe(
      "iPhone · Safari",
    );
    expect(deviceLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0")).toBe(
      "Windows · Edge",
    );
  });
});

// ------------------------------------------------------------------ the hub

/** Verifies the "vapid t=…, k=…" header's ES256 signature with `publicKey`; returns the claims. */
function checkVapid(header: string, publicKey: string): { aud: string; exp: number; sub: string } {
  const m = /^vapid t=([^,]+), k=(.+)$/.exec(header);
  expect(m).not.toBeNull();
  expect(m![2]).toBe(publicKey);
  const [h, c, s] = m![1]!.split(".");
  expect(JSON.parse(fromB64url(h!).toString())).toEqual({ typ: "JWT", alg: "ES256" });
  const pub = fromB64url(publicKey);
  const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: b64url(pub.subarray(1, 33)), y: b64url(pub.subarray(33)) }, format: "jwk" });
  expect(verify("sha256", Buffer.from(`${h}.${c}`), { key, dsaEncoding: "ieee-p1363" }, fromB64url(s!))).toBe(true);
  return JSON.parse(fromB64url(c!).toString());
}

/** A browser's push subscription: its ECDH key pair and auth secret, for an endpoint on the fake push service. */
function device(path: string) {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return {
    ecdh,
    auth,
    endpoint: `${pushBase}${path}`,
    json: () => ({ endpoint: `${pushBase}${path}`, keys: { p256dh: b64url(ecdh.getPublicKey()), auth: b64url(auth) } }),
  };
}
type Device = ReturnType<typeof device>;

/** What the browser does with an aes128gcm push body (RFC 8291/8188). */
function decrypt(d: Device, body: Buffer): PushPayload {
  const salt = body.subarray(0, 16);
  const idlen = body.readUInt8(20);
  const asPublic = body.subarray(21, 21 + idlen);
  const record = body.subarray(21 + idlen);
  const uaPublic = d.ecdh.getPublicKey();
  const secret = d.ecdh.computeSecret(asPublic);
  const ikm = Buffer.from(hkdfSync("sha256", secret, d.auth, Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]), 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(record.subarray(record.length - 16));
  const plain = Buffer.concat([decipher.update(record.subarray(0, record.length - 16)), decipher.final()]);
  expect(plain.at(-1)).toBe(2);
  return JSON.parse(plain.subarray(0, -1).toString());
}

interface Received {
  path: string;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

/** The fake push service: records every request; answers 201 unless told otherwise per path. */
let pushServer: Server;
let pushBase = "";
const received: Received[] = [];
const answer = new Map<string, number>();

const clock = {
  t: new Date("2026-03-23T08:00:00Z"), // Monday 09.00 in Stockholm
  now() {
    return new Date(this.t);
  },
  set(iso: string) {
    this.t = new Date(iso);
  },
};

let t: TestHub;
let martin: Client;
let kristoffer: Client;
const pushConfig = { ...testConfig().push, allowAnyEndpoint: true };

beforeAll(async () => {
  pushServer = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const path = req.url ?? "/";
      received.push({ path, headers: req.headers, body: Buffer.concat(chunks) });
      res.statusCode = answer.get(path) ?? 201;
      res.end();
    });
  });
  await new Promise<void>((r) => pushServer.listen(0, "127.0.0.1", () => r()));
  pushBase = `http://127.0.0.1:${(pushServer.address() as AddressInfo).port}`;
  t = await startHub({ clock, config: { push: pushConfig } });
  martin = await t.login("Martin");
  kristoffer = await t.login("Kristoffer");
});
afterAll(async () => {
  await t.hub.ctx.db.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, martin.user.id));
  await t.hub.ctx.db.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, kristoffer.user.id));
  await t.close();
  await new Promise((r) => pushServer.close(r));
});
beforeEach(async () => {
  t.script.reset();
  clock.set("2026-03-23T08:00:00Z");
  received.length = 0;
  answer.clear();
  await t.hub.ctx.db.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, martin.user.id));
  await t.hub.ctx.db.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, kristoffer.user.id));
});
afterEach(async () => {
  await t.hub.ctx.engine.idle();
  await t.hub.ctx.push.idle();
});

describe("push devices (N-01)", () => {
  it("everyone subscribes, lists and removes only their own devices", async () => {
    const m1 = device("/m1");
    const m2 = device("/m2");
    const k1 = device("/k1");
    const a = await martin.post("/push/subscribe", m1.json());
    expect(a.status).toBe(200);
    expect(a.body.device).toMatchObject({ label: "Okänd enhet", failures: 0, lastOkAt: null });
    // The device list shows a name from the User-Agent.
    const iphone = await fetch(`${t.baseUrl}/push/subscribe`, {
      method: "POST",
      headers: {
        cookie: martin.cookie,
        "content-type": "application/json",
        "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
      },
      body: JSON.stringify(m2.json()),
    });
    expect(((await iphone.json()) as { device: { label: string } }).device.label).toBe("iPhone · Safari");
    await kristoffer.post("/push/subscribe", k1.json());

    const mine = (await martin.get("/push/devices")).body.devices as { id: string; label: string }[];
    expect(mine.map((d) => d.label).sort()).toEqual(["Okänd enhet", "iPhone · Safari"]);
    expect(JSON.stringify(mine)).not.toContain("/m1"); // endpoints and keys are not handed out
    const theirs = (await kristoffer.get("/push/devices")).body.devices as { id: string }[];
    expect(theirs).toHaveLength(1);

    // Kristoffer can neither remove nor unsubscribe Martin's devices.
    expect((await kristoffer.del(`/push/devices/${mine[0]!.id}`)).status).toBe(404);
    expect((await kristoffer.del("/push/subscribe", { endpoint: m1.endpoint })).status).toBe(200);
    expect((await martin.get("/push/devices")).body.devices).toHaveLength(2);

    // Martin removes one; turns the other off from the device itself.
    expect((await martin.del(`/push/devices/${a.body.device.id}`)).status).toBe(200);
    expect((await martin.del("/push/subscribe", { endpoint: m2.endpoint })).status).toBe(200);
    expect((await martin.get("/push/devices")).body.devices).toHaveLength(0);
    expect((await kristoffer.get("/push/devices")).body.devices).toHaveLength(1);

    // The same browser subscribed by someone else now is theirs.
    await martin.post("/push/subscribe", k1.json());
    expect((await kristoffer.get("/push/devices")).body.devices).toHaveLength(0);
    expect((await martin.get("/push/devices")).body.devices).toHaveLength(1);
  });

  it("refuses bad keys and addresses; needs a session", async () => {
    const d = device("/bad");
    expect((await martin.post("/push/subscribe", { ...d.json(), keys: { p256dh: b64url(randomBytes(65)), auth: b64url(randomBytes(16)) } })).status).toBe(400);
    expect((await martin.post("/push/subscribe", { ...d.json(), keys: { ...d.json().keys, auth: b64url(randomBytes(8)) } })).status).toBe(400);
    expect((await martin.post("/push/subscribe", { ...d.json(), endpoint: "ftp://127.0.0.1/x" })).status).toBe(400);
    const anon = await fetch(`${t.baseUrl}/push/devices`);
    expect(anon.status).toBe(401);
    expect((await fetch(`${t.baseUrl}/push/public-key`)).status).toBe(401);
  });

  it("checks an exact subscription without restoring, changing or transferring it", async () => {
    const phone = device("/status").json();
    const alternate = device("/alternate").json();
    const anon = await fetch(t.baseUrl + "/push/status", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(phone),
    });
    expect(anon.status).toBe(401);
    expect((await martin.post("/push/status", { endpoint: phone.endpoint })).status).toBe(400);
    expect((await martin.post("/push/status", phone)).body).toEqual({ deviceId: null });
    const { device: registered } = (await martin.post("/push/subscribe", phone)).body;
    expect((await martin.post("/push/status", phone)).body).toEqual({ deviceId: registered.id });
    expect((await kristoffer.post("/push/status", phone)).body).toEqual({ deviceId: null });
    for (const mismatch of [
      { ...phone, endpoint: alternate.endpoint },
      { ...phone, keys: { ...phone.keys, auth: alternate.keys.auth } },
      { ...phone, keys: { ...phone.keys, p256dh: alternate.keys.p256dh } },
    ]) {
      expect((await martin.post("/push/status", mismatch)).body).toEqual({ deviceId: null });
    }
    expect((await martin.get("/push/devices")).body.devices).toEqual([registered]);
    expect((await kristoffer.get("/push/devices")).body.devices).toEqual([]);
    expect((await martin.del(`/push/devices/${registered.id}`)).status).toBe(200);
    expect((await martin.post("/push/status", phone)).body).toEqual({ deviceId: null });
    expect((await martin.get("/push/devices")).body.devices).toEqual([]);
    expect(received).toHaveLength(0);
  });

  it("tests only the chosen device and never falls back to another device or another owner", async () => {
    const phone = device("/iphone");
    const handset = (await martin.post("/push/subscribe", phone.json())).body.device;
    const desktop = (await martin.post("/push/subscribe", device("/desktop").json())).body.device;
    const other = (await kristoffer.post("/push/subscribe", device("/other").json())).body.device;
    const test = `/push/devices/${handset.id}/test`;
    expect((await fetch(t.baseUrl + test, { method: "POST" })).status).toBe(401);
    expect((await kristoffer.post(test)).status).toBe(404);
    expect((await martin.post(`/push/devices/${other.id}/test`)).status).toBe(404);
    expect((await martin.post("/push/devices/bad-id/test")).status).toBe(404);
    expect(received).toHaveLength(0);

    expect((await martin.post(test)).body).toEqual({ sent: 1, failed: 0, removed: 0 });
    expect(received.map(r => r.path)).toEqual(["/iphone"]);
    expect(decrypt(phone, received[0]!.body)).toMatchObject({ title: "Stringer", tag: "test" });
    answer.set("/iphone", 410);
    expect((await martin.post(test)).body).toEqual({ sent: 0, failed: 0, removed: 1 });
    expect((await martin.post(test)).status).toBe(404);
    expect(received.map(r => r.path)).toEqual(["/iphone", "/iphone"]);
    expect((await martin.get("/push/devices")).body.devices).toEqual([desktop]);
    expect((await kristoffer.get("/push/devices")).body.devices).toEqual([other]);
  });

  it("keeps delivery errors across sync but resets the history on a change of owner", async () => {
    const phone = device("/shared");
    const { id } = (await martin.post("/push/subscribe", phone.json())).body.device;
    const test = `/push/devices/${id}/test`;
    expect((await martin.post(test)).body).toEqual({ sent: 1, failed: 0, removed: 0 });
    const { lastOkAt } = (await martin.get("/push/devices")).body.devices[0];
    expect(lastOkAt).toEqual(expect.any(String));
    answer.set("/shared", 503);
    for (const failures of [1, 2]) {
      expect((await martin.post(test)).body).toEqual({ sent: 0, failed: 1, removed: 0 });
      expect((await martin.post("/push/subscribe", phone.json())).body.device).toMatchObject({ id, failures, lastOkAt });
    }
    const moved = await kristoffer.post("/push/subscribe", phone.json());
    expect(moved.body.device).toMatchObject({ id, failures: 0, lastOkAt: null });
    expect((await martin.post(test)).status).toBe(404);
    expect((await martin.get("/push/devices")).body.devices).toEqual([]);
    answer.delete("/shared");
    expect((await kristoffer.post(test)).body).toEqual({ sent: 1, failed: 0, removed: 0 });
    expect(received).toHaveLength(4);
  });

  it("the test notification; 404/410 forget the device, other errors are counted", async () => {
    const ok = device("/ok");
    const gone = device("/gone");
    const broken = device("/broken");
    for (const d of [ok, gone, broken]) await martin.post("/push/subscribe", d.json());
    answer.set("/gone", 410);
    answer.set("/broken", 500);
    const res = await martin.post("/push/test");
    expect(res.body).toEqual({ sent: 1, failed: 1, removed: 1 });
    const msg = received.find((r) => r.path === "/ok")!;
    expect(decrypt(ok, msg.body)).toMatchObject({ title: "Stringer", url: "/", tag: "test" });
    const devices = (await martin.get("/push/devices")).body.devices as { failures: number; lastOkAt: string | null }[];
    expect(devices).toHaveLength(2);
    expect(devices.map((d) => d.failures).sort()).toEqual([0, 1]);
    expect(devices.some((d) => d.lastOkAt !== null)).toBe(true);
    answer.set("/ok", 404);
    expect((await martin.post("/push/test")).body).toMatchObject({ removed: 1 });
    expect((await martin.get("/push/devices")).body.devices).toHaveLength(1);
  });

  it("an approval pushes an encrypted, VAPID-signed message to the owner's devices (and only theirs)", async () => {
    const phone = device("/phone");
    const other = device("/other");
    await martin.post("/push/subscribe", phone.json());
    await kristoffer.post("/push/subscribe", other.json());
    const { publicKey } = (await martin.get("/push/public-key")).body;
    const bot = await martin.createBot(t, { selfCheck: "off" });
    t.script.push(toolCall("send_email", { to: "anna@example.se", subject: "Hemligt", body: "Hej" }));
    const r = await martin.send(bot.id, "Mejla Anna");
    await martin.waitForRun(r.runId!, ["waiting_approval"]);
    await t.hub.ctx.push.idle();

    expect(received.map((x) => x.path)).toEqual(["/phone"]);
    const msg = received[0]!;
    expect(msg.headers["content-encoding"]).toBe("aes128gcm");
    expect(msg.headers["content-type"]).toBe("application/octet-stream");
    expect(msg.headers.urgency).toBe("high");
    expect(Number(msg.headers.ttl)).toBeGreaterThan(0);
    const claims = checkVapid(String(msg.headers.authorization), publicKey);
    expect(claims.aud).toBe(pushBase);
    expect(claims.sub).toMatch(/^(mailto:|https:\/\/)/);
    // The record is not readable without the device's keys…
    expect(msg.body.toString()).not.toContain("väntar");
    // …and with them it is the notification.
    const payload = decrypt(phone, msg.body);
    expect(payload).toEqual({
      title: bot.name,
      body: "En bot väntar på ditt godkännande",
      url: "/vantar",
      tag: `bot-${bot.id}`,
      badge: expect.any(Number),
    });
    expect(payload.badge).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(payload)).not.toContain("anna@example.se");

    await martin.post(`/runs/${r.runId}/stop`);
    await martin.waitForRun(r.runId!);
  });

  it("a notification held outside working hours is pushed when it is delivered, not before", async () => {
    const { db } = t.hub.ctx;
    // Saturdays 10–12 only: nobody else's (default) working hours are on a Saturday, so release() moves only this person's.
    const [u] = await db
      .insert(users)
      .values({ email: `push-${randomBytes(4).toString("hex")}@example.se`, name: "Pushprovare", workHours: { days: [6], from: "10:00", to: "12:00" } })
      .returning();
    try {
      const d = device("/held");
      await db.insert(pushSubscriptions).values({ userId: u!.id, endpoint: d.endpoint, ...d.json().keys, label: "Test" });
      clock.set("2026-03-28T07:00:00Z"); // Saturday 08.00
      const row = await t.hub.ctx.notifications.notify({ userId: u!.id, kind: "suggestion", title: "Nytt förslag", body: "Kolla avtalet" });
      expect(row!.deliveredAt).toBeNull();
      await t.hub.ctx.notifications.release();
      await t.hub.ctx.push.idle();
      expect(received).toHaveLength(0);

      clock.set("2026-03-28T09:30:00Z"); // Saturday 10.30
      await t.hub.ctx.notifications.release();
      await t.hub.ctx.push.idle();
      expect(received.map((x) => x.path)).toEqual(["/held"]);
      expect(decrypt(d, received[0]!.body)).toMatchObject({ title: "Stringer", body: "Nytt förslag – Kolla avtalet", url: "/vantar", badge: 0 });
      expect(received[0]!.headers.urgency).toBe("normal");
    } finally {
      await db.delete(users).where(eq(users.id, u!.id));
    }
  });

  it("a kind the person turned off is not pushed either", async () => {
    const d = device("/off");
    await martin.post("/push/subscribe", d.json());
    await martin.patch("/notifications/settings", { kinds: { improvement: false } });
    try {
      const row = await t.hub.ctx.notifications.notify({ userId: martin.user.id, kind: "improvement", title: "Förbättringar", body: "x" });
      expect(row).toBeNull();
      await t.hub.ctx.push.idle();
      expect(received).toHaveLength(0);
    } finally {
      await martin.patch("/notifications/settings", { kinds: { improvement: true } });
    }
  });
});

describe("VAPID keys (G-10)", () => {
  it("generated once and stored encrypted when env has none; the private key is never in an answer", async () => {
    const { db } = t.hub.ctx;
    await db.delete(pushVapid);
    const second = await startHub({ clock, config: { push: { ...pushConfig, vapidPublicKey: null, vapidPrivateKey: null } } });
    try {
      const c = await second.login("Martin");
      const res = await c.get("/push/public-key");
      expect(res.status).toBe(200);
      const pub = fromB64url(res.body.publicKey);
      expect(pub.length).toBe(65);
      expect(pub[0]).toBe(4);
      const [row] = await db.select().from(pushVapid);
      expect(row!.publicKey).toBe(res.body.publicKey);
      const priv = decryptSecret(row!.privateKeyEnc, second.hub.ctx.config.secretsKey);
      expect(row!.privateKeyEnc).not.toContain(priv);
      // The pair belongs together.
      const ecdh = createECDH("prime256v1");
      ecdh.setPrivateKey(fromB64url(priv));
      expect(b64url(ecdh.getPublicKey())).toBe(res.body.publicKey);
      // A restart reads the same pair.
      expect((await new PushService(second.hub.ctx).keys()).publicKey).toBe(res.body.publicKey);

      const d = device("/vapid");
      const answers = [
        res,
        await c.post("/push/subscribe", d.json()),
        await c.get("/push/devices"),
        await c.post("/push/test"),
      ];
      for (const a of answers) expect(JSON.stringify(a.body)).not.toContain(priv);
      await second.hub.ctx.push.idle();
      checkVapid(String(received.find((x) => x.path === "/vapid")!.headers.authorization), res.body.publicKey);
    } finally {
      await second.close();
      await db.delete(pushVapid);
    }
    // The env pair is used as it is, and never handed out either.
    const r = await martin.get("/push/public-key");
    expect(r.body).toEqual({ publicKey: pushConfig.vapidPublicKey });
    expect(JSON.stringify(r.body)).not.toContain(pushConfig.vapidPrivateKey!);
  });
});
