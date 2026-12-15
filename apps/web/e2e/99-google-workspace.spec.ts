import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import type { AdminConnector, GoogleWorkspaceStatus } from "@redaktionen/shared";
import { addConnector, openConnectorsAdmin } from "./connector-helpers";
import { APP_URL } from "./env";
import { newSignedInPage, PHONE, signIn } from "./helpers";

const workspace = "/api/connectors/google-workspace";
const consent = "https://accounts.google.com/o/oauth2/v2/auth";
const scopeRoot = "https://www.googleapis.com/auth/";
const shots = process.env.SHOTS_DIR;

function seedGmail(page: Page, clientId: string, clientSecret: string) {
  return addConnector(page.request, {
    name: "Gmail",
    url: "https://gmailmcp.googleapis.com/mcp/v1self",
    auth: { mode: "oauth", oauth: { clientId, clientSecret, scope: `${scopeRoot}gmail.readonly ${scopeRoot}gmail.compose` } },
  });
}

// Use the real hub and a fake OAuth client. Stop at the consent screen, before
// any browser request leaves the test environment. Never exchange a code.
test.use({ serviceWorkers: "block" });
test.beforeEach(async ({ page }) => {
  await page.context().route("**/*", (route) =>
    new URL(route.request().url()).origin === APP_URL ? route.continue() : route.abort(),
  );
  await page.route((url) => url.origin + url.pathname === consent, (route) =>
    route.fulfill({ contentType: "text/html", body: "<h1>Lokalt Google-test</h1>" }),
  );
  await signIn(page, "Martin");
});

async function openWorkspace(page: Page, query: string) {
  await page.goto("/kopplingar");
  await page.getByTestId("app-search").fill(query);
  await page.getByTestId("google-workspace").click();
  const dialog = page.getByRole("dialog", { name: "Google Workspace" });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function status(page: Page) {
  const response = await page.request.get(workspace);
  expect(response.ok()).toBe(true);
  return (await response.json()) as GoogleWorkspaceStatus;
}

async function clients(page: Page, clientId: string) {
  const response = await page.request.get("/api/admin/connectors");
  expect(response.ok()).toBe(true);
  const { connectors } = (await response.json()) as { connectors: AdminConnector[] };
  return connectors.filter((item) => item.auth.oauth?.clientId === clientId);
}

async function removeClient(page: Page, clientId: string) {
  // Only connectors belonging to this test's unique fake client.
  for (const item of await clients(page, clientId)) {
    expect((await page.request.delete(`/api/admin/connectors/${item.id}`)).ok()).toBe(true);
  }
}

test("one Gmail client adds Sheets and Drive in a single consent without re-entering credentials", async ({ page }) => {
  const clientId = randomUUID() + ".apps.googleusercontent.com";
  const clientSecret = "fake-" + randomUUID();
  try {
    const gmail = await seedGmail(page, clientId, clientSecret);
    const initial = await status(page);
    expect(initial.sources).toContainEqual({ id: gmail.id, name: "Gmail" });
    expect(JSON.stringify(initial)).not.toContain(clientSecret);

    const dialog = await openWorkspace(page, "Google Workspace");
    const connect = dialog.getByTestId("google-connect");
    await expect(dialog.getByTestId("google-service-google-sheets")).toBeEnabled();
    await expect(dialog.getByTestId("google-client-id")).toHaveCount(0);
    await expect(dialog.getByTestId("google-client-secret")).toHaveCount(0);
    await expect(connect).toBeDisabled();
    await dialog.getByTestId("google-service-google-sheets").check();
    await dialog.getByTestId("google-service-google-drive").check();
    await expect(connect).toBeEnabled();
    expect(await page.content()).not.toContain(clientSecret);
    if (shots) await page.screenshot({ path: `${shots}/workspace-val.png`, animations: "disabled" });

    const [request] = await Promise.all([
      page.waitForRequest((req) => req.method() === "POST" && req.url() === APP_URL + workspace + "/connect"),
      connect.click(),
    ]);
    const data = request.postDataJSON();
    expect(data).toEqual({ sourceId: gmail.id, services: expect.any(Array) });
    expect(data.services.sort()).toEqual(["google-drive", "google-sheets"]);
    await expect(page.getByRole("heading", { name: "Lokalt Google-test" })).toBeVisible();
    const url = new URL(page.url());
    expect(url.origin + url.pathname).toBe(consent);
    expect(url.href).not.toContain(clientSecret);
    expect(url.searchParams.get("client_id")).toBe(clientId);
    expect(url.searchParams.get("redirect_uri")).toBe(initial.redirectUri);
    expect(url.searchParams.get("scope")?.split(" ").sort()).toEqual([scopeRoot + "drive.readonly", scopeRoot + "spreadsheets"]);

    // Simulate declining consent at the real local callback. No token exchange should follow.
    const state = url.searchParams.get("state");
    expect(state).toBeTruthy();
    const callback = new URL(initial.redirectUri);
    expect(callback.origin).toBe(APP_URL);
    callback.searchParams.set("state", state!);
    callback.searchParams.set("error", "access_denied");
    await page.goto(callback.href);
    await expect(page.getByTestId("connect-notice")).toHaveAttribute("data-tone", "error");
    await expect(page.getByTestId("connect-notice")).toContainText("Google Workspace");

    const added = await clients(page, clientId);
    expect(added.map((item) => item.url).sort()).toEqual([
      "https://drivemcp.googleapis.com/mcp/v1self",
      "https://gmailmcp.googleapis.com/mcp/v1self",
      "https://sheetsmcp.googleapis.com/mcp/v1self",
    ]);
    expect(added.every((item) => item.auth.oauth?.hasClientSecret)).toBe(true);
    expect(JSON.stringify(added)).not.toContain(clientSecret);
    const current = await status(page);
    for (const key of ["google-drive", "google-sheets"]) {
      expect(current.services.find((item) => item.key === key)?.status).toBe("not_connected");
    }
  } finally {
    await removeClient(page, clientId);
  }
});

test("the advanced Sheets preset saves the existing Gmail client without exposing its secret", async ({ page }) => {
  const clientId = randomUUID() + ".apps.googleusercontent.com";
  const clientSecret = "fake-" + randomUUID();
  try {
    const gmail = await seedGmail(page, clientId, clientSecret);
    const settings = await openConnectorsAdmin(page);
    await settings.getByTestId("preset-google-sheets").click();
    const form = settings.getByTestId("connector-form");
    const source = form.getByTestId("google-client-source");
    await expect(source).toHaveValue(gmail.id);
    await expect(form.getByLabel("Klienthemlighet", { exact: true })).toHaveCount(0);
    await expect(form.getByLabel("Klient-id", { exact: true })).toHaveCount(0);
    await source.scrollIntoViewIfNeeded();
    if (shots) await page.screenshot({ path: `${shots}/workspace-admin.png`, animations: "disabled" });

    const [created] = await Promise.all([
      page.waitForResponse((res) => res.url() === APP_URL + "/api/admin/connectors" && res.request().method() === "POST"),
      form.getByRole("button", { name: "Lägg till koppling" }).click(),
    ]);
    expect(created.status()).toBe(201);
    const oauth = created.request().postDataJSON().auth.oauth;
    expect(oauth.googleClientSourceId).toBe(gmail.id);
    expect(oauth).not.toHaveProperty("clientSecret");
    expect(await created.text()).not.toContain(clientSecret);
    const sheets = (await clients(page, clientId)).find((c) => c.url === "https://sheetsmcp.googleapis.com/mcp/v1self");
    expect(sheets?.auth.oauth).toMatchObject({ clientId, hasClientSecret: true });
  } finally {
    await removeClient(page, clientId);
  }
});

test("a member cannot use an existing Gmail client to provision a new service", async ({ page, browser }) => {
  const gmail = await seedGmail(page, randomUUID() + ".apps.googleusercontent.com", "fake-" + randomUUID());
  try {
    const member = await newSignedInPage(browser, "Fredrik");
    try {
      const dialog = await openWorkspace(member.page, "Sheets");
      await expect(dialog.getByTestId("google-service-google-sheets")).toBeDisabled();
      await expect(dialog.getByTestId("google-client-secret")).toHaveCount(0);
      const denied = await member.page.request.post(workspace + "/connect", {
        data: { services: ["google-sheets"], sourceId: gmail.id },
      });
      expect(denied.status()).toBe(403);
      expect((await status(page)).services.find((s) => s.key === "google-sheets")?.connectorId).toBeNull();
    } finally {
      await member.context.close();
    }
  } finally {
    expect((await page.request.delete(`/api/admin/connectors/${gmail.id}`)).ok()).toBe(true);
  }
});

test("the desktop app hands the chosen service to the browser before starting authorization", async ({ page }) => {
  await page.addInitScript(() => {
    window.stringerUpdates = {
      watch(fn) {
        fn({ installed: "0.1.1", signed: false, phase: "idle" });
        return () => {};
      },
      check: () => {},
      apply: async () => false,
    };
  });
  const starts: string[] = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url() === APP_URL + workspace + "/connect") starts.push(req.url());
  });
  const dialog = await openWorkspace(page, "Sheets");
  const link = dialog.getByTestId("google-workspace-browser");
  await expect(link).toHaveAttribute("href", "/kopplingar?workspace=google&service=google-sheets");
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", /\bnoopener\b/);
  await expect(link).toHaveAttribute("rel", /\bnoreferrer\b/);
  await expect(dialog.getByTestId("google-client-id")).toHaveCount(0);
  await expect(dialog.getByTestId("google-client-secret")).toHaveCount(0);
  await expect(dialog.getByTestId("google-connect")).toHaveCount(0);
  if (shots) await page.screenshot({ path: `${shots}/workspace-datorapp.png`, animations: "disabled" });

  // The bridge is only present in the original window. The new tab is a web session.
  const [web] = await Promise.all([page.context().waitForEvent("page"), link.click()]);
  try {
    await expect(web.getByTestId("google-service-google-sheets")).toBeChecked();
    await expect(web.getByTestId("google-client-id")).toBeVisible();
    expect(starts).toEqual([]);
  } finally {
    await web.close();
  }
});

test.describe("phone", () => {
  test.use(PHONE);
  test("search selects Sheets and shows the initial Google client setup on a narrow phone", async ({ page }) => {
    const dialog = await openWorkspace(page, "Sheets");
    await expect(dialog.getByTestId("google-service-google-sheets")).toBeChecked();
    await expect(dialog.getByTestId("google-service-google-drive")).not.toBeChecked();
    const clientId = dialog.getByLabel("Klient-id", { exact: true });
    const secret = dialog.getByLabel("Klienthemlighet", { exact: true });
    await expect(clientId).toBeVisible();
    await expect(secret).toHaveAttribute("type", "password");
    await expect(dialog.getByTestId("google-connect")).toBeDisabled();
    for (const [width, height] of [[390, 844], [320, 580]] as const) {
      await page.setViewportSize({ width, height });
      await expect(dialog).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      if (shots) await page.screenshot({ path: `${shots}/workspace-mobil-${width}.png`, animations: "disabled" });
    }
    await clientId.fill("test.apps.googleusercontent.com");
    await expect(dialog.getByTestId("google-connect")).toBeDisabled();
    await secret.fill("fake-secret");
    await expect(dialog.getByTestId("google-connect")).toBeEnabled();
  });
});
