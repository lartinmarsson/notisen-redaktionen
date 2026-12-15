import type { DeviceClient, DeviceStart } from "@redaktionen/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { Client, startHub, type TestHub } from "./support/harness.js";

let t: TestHub;
let owner: Client;
let other: Client;
let time = Date.now();
beforeAll(async () => {
  t = await startHub({ clock: { now: () => new Date(time) } });
  owner = await t.login("Martin");
  other = await t.login("Fredrik");
});
afterAll(() => t.close());

async function send(route: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(t.baseUrl + "/auth/device/" + route, {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json(), cookie: res.headers.get("set-cookie"), cache: res.headers.get("cache-control") };
}

async function start(client: DeviceClient = "windows"): Promise<DeviceStart> {
  const res = await send("start", { client });
  expect(res.cache).toContain("no-store");
  expect(res.status).toBe(200);
  return z.strictObject({
    code: z.string().regex(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/),
    deviceSecret: z.string().regex(/^[a-f0-9]{64}$/),
    expiresIn: z.literal(300),
    interval: z.literal(3),
  }).parse(res.data);
}

async function review(user: Client, code: string, client: DeviceClient = "windows") {
  const { status, body } = await user.post("/auth/device/inspect", { code: code.toLowerCase().replace("-", " ") });
  expect(status).toBe(200);
  expect(body.client).toBe(client);
  expect(body.deviceSecret).toBeUndefined();
  return { code, confirmation: body.confirmation, approve: true };
}

const poll = (deviceSecret: string) => send("poll", { deviceSecret });

describe("linked device sign-in", () => {
  it("binds approval to the reviewing browser and creates one independently revocable session", async () => {
    const { code, deviceSecret } = await start();
    expect((await poll(deviceSecret)).data).toEqual({ status: "pending" });
    expect((await poll(deviceSecret)).status).toBe(429);
    expect((await send("inspect", { code })).status).toBe(401);
    const choice = await review(owner, code);
    expect((await other.post("/auth/device/decide", choice)).status).toBe(410);
    const sibling = await t.login("Martin");
    expect((await sibling.post("/auth/device/decide", choice)).status).toBe(410);
    expect((await owner.post("/auth/device/decide", choice)).status).toBe(200);
    expect((await owner.post("/auth/device/decide", choice)).status).toBe(410);
    const pair = await Promise.all([poll(deviceSecret), poll(deviceSecret)]);
    expect(pair.map((res) => res.status).sort()).toEqual([200, 410]);
    const won = pair.find((res) => res.status === 200)!;
    expect(won.data).toEqual({ status: "approved" });
    expect(won.cookie).toContain("HttpOnly");
    expect(won.cookie).toContain("SameSite=Lax");
    const app = new Client(t.baseUrl, won.cookie!.split(";")[0]!, owner.user);
    expect(app.cookie).not.toEqual(owner.cookie);
    expect((await app.get("/auth/me")).body.user.id).toBe(owner.user.id);
    expect((await app.post("/auth/device/inspect", { code })).status).toBe(403);
    const list = (await owner.get("/auth/devices")).body.devices;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ client: "windows", current: false });
    expect(Object.keys(list[0]).sort()).toEqual(["client", "createdAt", "current", "expiresAt", "id"]);
    expect((await app.get("/auth/devices")).body.devices[0].current).toBe(true);
    expect((await other.get("/auth/devices")).body.devices).toEqual([]);
    const revoke = "/auth/devices/" + list[0].id;
    expect((await other.del(revoke)).status).toBe(404);
    expect((await owner.del(revoke)).status).toBe(200);
    expect((await app.get("/auth/me")).status).toBe(401);
    expect((await owner.get("/auth/me")).status).toBe(200);
    expect((await owner.get("/auth/devices")).body.devices).toEqual([]);
  });

  it("issues an independent iPhone cookie only after explicit approval and allows revocation from the browser", async () => {
    time += 61_000;
    const { code, deviceSecret } = await start("ios");
    const choice = await review(owner, code, "ios");
    expect((await poll(deviceSecret)).cookie).toBeNull();
    expect((await owner.post("/auth/device/decide", choice)).status).toBe(200);
    const grant = await poll(deviceSecret);
    expect(grant.data).toEqual({ status: "approved" });
    expect(grant.cookie).toContain("HttpOnly");
    const phone = new Client(t.baseUrl, grant.cookie!.split(";")[0]!, owner.user);
    expect(phone.cookie).not.toBe(owner.cookie);
    expect((await phone.get("/auth/me")).body.user.id).toBe(owner.user.id);
    const [device] = (await phone.get("/auth/devices")).body.devices;
    expect(device).toMatchObject({ client: "ios", current: true });
    expect((await phone.post("/auth/device/inspect", { code })).status).toBe(403);
    expect((await poll(deviceSecret)).status).toBe(410);
    expect((await owner.del("/auth/devices/" + device.id)).status).toBe(200);
    expect((await phone.get("/auth/me")).status).toBe(401);
    expect((await owner.get("/auth/me")).status).toBe(200);
  });

  it("expires pending requests, denied requests and cancelled apps", async () => {
    const expired = await start();
    time += 301_000;
    expect((await poll(expired.deviceSecret)).status).toBe(410);
    expect((await owner.post("/auth/device/inspect", { code: expired.code })).status).toBe(410);
    const denied = await start();
    const choice = await review(owner, denied.code);
    expect((await owner.post("/auth/device/decide", { ...choice, approve: false })).status).toBe(200);
    expect((await poll(denied.deviceSecret)).status).toBe(410);
    const aborted = await start();
    expect((await send("cancel", { deviceSecret: aborted.deviceSecret })).status).toBe(200);
    expect((await poll(aborted.deviceSecret)).status).toBe(410);
  });

  it("requires a still-valid source browser and a timely pickup", async () => {
    const user = await t.login("Martin");
    const first = await start();
    expect((await user.post("/auth/device/decide", await review(user, first.code))).status).toBe(200);
    await user.post("/auth/logout");
    expect((await poll(first.deviceSecret)).status).toBe(410);
    const second = await start();
    await owner.post("/auth/device/decide", await review(owner, second.code));
    time += 31_000;
    expect((await poll(second.deviceSecret)).status).toBe(410);
  });

  it("refuses foreign origins, unsupported clients and invalid approval codes, and limits retries", async () => {
    time += 61_000;
    expect((await send("start", { client: "windows" }, { origin: "https://example.invalid" })).status).toBe(403);
    expect((await send("start", { client: "unknown" })).status).toBe(400);
    expect((await send("start", { client: "windows", returnTo: "https://example.invalid" })).status).toBe(400);
    const grant = await start();
    expect((await send("poll", { deviceSecret: grant.deviceSecret }, { origin: "https://example.invalid" })).status).toBe(403);
    expect((await send("inspect", { code: grant.code }, { cookie: owner.cookie, origin: "https://example.invalid" })).status).toBe(403);
    for (let i = 0; i < 10; i++) await owner.post("/auth/device/inspect", { code: "?" });
    expect((await owner.post("/auth/device/inspect", { code: grant.code })).status).toBe(429);
    expect((await other.post("/auth/device/inspect", { code: grant.code })).status).toBe(200);
  });
});
