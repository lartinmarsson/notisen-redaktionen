import { expect, test, type Page } from "@playwright/test";
import { PHONE, signIn } from "./helpers";

test.use({ ...PHONE, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148" });
const id = "11b58b2a-0ad9-466f-b5ab-d95fb8c26e01";

// Model iOS's user gesture, registration and expiry locally. No real push service is contacted.
async function phone(page: Page, initial: "off" | "active" | "removed" | "denied") {
  const requests: string[] = [];
  await page.addInitScript((initial) => {
    Object.defineProperty(navigator, "standalone", { value: true });
    const sub = {
      endpoint: "https://push.invalid/demo", options: { applicationServerKey: Uint8Array.of(1,2,3).buffer },
      toJSON: () => ({ keys: { auth: "demo", p256dh: "demo" } }),
      unsubscribe: async () => { current = false; return true; },
    };
    let current = initial === "active" || initial === "removed";
    let permission = current ? "granted" : initial === "denied" ? "denied" : "default";
    Object.defineProperty(window, "Notification", { value: {
      get permission() { return permission; },
      requestPermission: async () => {
        if (!navigator.userActivation.isActive) throw new Error("Permission requires a tap");
        sessionStorage.setItem("prompted", "yes");
        return permission = "granted";
      },
    } });
    const registration = { pushManager: {
      getSubscription: async () => current ? sub : null,
      subscribe: async () => { current = true; return sub; },
    } };
    Object.defineProperty(navigator, "serviceWorker", { value: {
      getRegistration: async () => registration, register: async () => registration,
      addEventListener() {}, removeEventListener() {},
    } });
  }, initial);
  let active = initial === "active";
  const device = { id, label: "iPhone · Safari", failures: 0, lastOkAt: null, createdAt: new Date().toISOString() };
  await page.route("**/api/push/**", (r) => {
    const path = new URL(r.request().url()).pathname.slice("/api/push/".length);
    requests.push(path);
    if (path === "devices") return r.fulfill({ json: { devices: active ? [device] : [] } });
    if (path === "public-key") return r.fulfill({ json: { publicKey: "AQID" } });
    if (path === "status") return r.fulfill({ json: { deviceId: active ? id : null } });
    if (path === "subscribe") { active = r.request().method() === "POST"; return r.fulfill({ json: { device } }); }
    if (path === `devices/${id}/test`) return r.fulfill({ json: { sent: 1, removed: 0, failed: 0 } });
    return r.abort();
  });
  await signIn(page, "Martin");
  return requests;
}

test("installed iPhone waits for a tap, registers, tests just itself, and can disable push", async ({ page }) => {
  const requests = await phone(page, "off");
  await page.getByTestId("ios-push-offer").getByRole("button", { name: "Visa hur" }).click();
  await expect(page.getByTestId("push-enable")).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("prompted"))).toBeNull();
  await page.getByTestId("push-enable").click();
  await expect(page.getByTestId("push-on")).toBeVisible();
  await page.getByTestId("push-test-here").click();
  await expect(page.getByText(/Pushtjänsten tog emot testet/)).toBeVisible();
  expect(requests.filter(p => p.endsWith("test"))).toEqual([`devices/${id}/test`]);
  expect(requests.filter(p => p === "subscribe")).toHaveLength(1);
  if (process.env.SHOTS_DIR) await page.screenshot({path: process.env.SHOTS_DIR + "/iphone-test.png"});
  await page.getByTestId("push-off").click();
  await expect(page.getByTestId("push-enable")).toBeVisible();
});

for (const state of ["removed", "active", "denied"] as const) {
  test(`iPhone push ${state} is checked without writing or asking permission`, async ({ page }) => {
    const requests = await phone(page, state);
    if (state === "removed") {
      await page.getByTestId("ios-push-offer").getByRole("button", { name: "Kontrollera" }).click();
      await expect(page.getByTestId("push-enable")).toBeVisible();
    } else {
      await page.goto("/?installningar=notiser");
      if (state === "denied") await expect(page.getByText(/Öppna Inställningar → Notiser/)).toBeVisible();
      else await expect(page.getByTestId("push-on")).toBeVisible();
      await expect(page.getByTestId("ios-push-offer")).toHaveCount(0);
    }
    expect(requests).not.toContain("subscribe");
    expect(await page.evaluate(() => sessionStorage.getItem("prompted"))).toBeNull();
  });
}
