import { expect, test } from "@playwright/test";
import type { GoogleWorkspaceStatus } from "@redaktionen/shared";
import { openConnectorsAdmin } from "./connector-helpers";
import { newSignedInPage, signIn } from "./helpers";

/** Ready-made connectors fill the form; nothing is saved here (the addresses are real services). */
test("a ready-made connector fills the form; Google needs a client id before it can be saved", async ({ page }) => {
  await signIn(page, "Martin");
  const settings = await openConnectorsAdmin(page);
  const presets = settings.getByTestId("connector-presets");
  await expect(presets).toBeVisible();

  await presets.getByTestId("preset-gmail").click();
  const form = settings.getByTestId("connector-form");
  await expect(form).toHaveAttribute("data-preset", "gmail");
  await expect(form.getByTestId("preset-hint")).toContainText("Google Cloud");
  await expect(form.getByLabel("Namn", { exact: true })).toHaveValue("Gmail");
  await expect(form.getByLabel("Serverns adress (MCP)")).toHaveValue("https://gmailmcp.googleapis.com/mcp/v1self");
  await expect(form.getByTestId("auth-mode")).toHaveValue("oauth");
  await expect(form.getByLabel("Behörigheter (scope)")).toHaveValue(/gmail\.readonly/);
  // The picker is hidden while the form is open.
  await expect(presets).toHaveCount(0);

  // Google registers no clients itself: saving without a client id is stopped in the form.
  await form.getByRole("button", { name: "Lägg till koppling" }).click();
  await expect(form.getByRole("alert")).toContainText("ange klient-id");
  await form.getByRole("button", { name: "Avbryt" }).click();
  await expect(form).toHaveCount(0);

  // A per-person key: the label people are asked for comes along.
  await settings.getByTestId("preset-pulse").click();
  await expect(form).toHaveAttribute("data-preset", "pulse");
  await expect(form.getByTestId("personal-key-next")).toContainText("Ange API-nyckel");
  await expect(form.getByLabel("Vad personerna ombeds ange")).toBeHidden();
  await expect(form.getByLabel("Header för nyckeln")).toBeHidden();
  await form.getByText("Avancerat", { exact: true }).click();
  await expect(form.getByLabel("Header för nyckeln")).toBeVisible();
  await expect(form.getByTestId("auth-mode")).toHaveValue("user_secret");
  await expect(form.getByLabel("Vad personerna ombeds ange")).toHaveValue(/pulse_/);
  await form.getByRole("button", { name: "Avbryt" }).click();

  // "Lägg till" still opens an empty form.
  await settings.getByTestId("add-connector").click();
  await expect(form).not.toHaveAttribute("data-preset", /.+/);
  await expect(form.getByLabel("Namn", { exact: true })).toHaveValue("");
});

test("a ready-made connector already added can be added again under another name (a second account)", async ({ page }) => {
  await signIn(page, "Martin");
  // OAuth connectors are saved without contacting the server (tools come with a person's account).
  const res = await page.request.post("/api/admin/connectors", {
    data: { name: "Notion", kind: "remote", url: "https://mcp.notion.com/mcp", auth: { mode: "oauth" } },
  });
  expect(res.status()).toBe(201);
  const { connector } = (await res.json()) as { connector: { id: string } };
  try {
    const settings = await openConnectorsAdmin(page);
    const notion = settings.getByTestId("preset-notion");
    await expect(notion).toHaveAttribute("data-added", "true");
    await expect(notion).toContainText("Tillagd");
    await notion.click();
    const form = settings.getByTestId("connector-form");
    await expect(form.getByLabel("Namn", { exact: true })).toHaveValue("Notion 2");
    await expect(form.getByTestId("preset-hint")).toContainText("Notion finns redan");
    await form.getByRole("button", { name: "Avbryt" }).click();
  } finally {
    expect((await page.request.delete(`/api/admin/connectors/${connector.id}`)).ok()).toBe(true);
  }
});

test("Appar lists the ready-made apps not added yet; an admin adds one from there, others see that an admin can", async ({ page, browser }) => {
  await signIn(page, "Martin");
  // Added (and turned off): its server is taken, so it is not offered, and it has its logo in the list.
  const res = await page.request.post("/api/admin/connectors", {
    data: { name: "Linear", kind: "remote", url: "https://mcp.linear.app/mcp", auth: { mode: "oauth" } },
  });
  expect(res.status()).toBe(201);
  const { connector } = (await res.json()) as { connector: { id: string } };
  try {
    expect((await page.request.patch(`/api/admin/connectors/${connector.id}`, { data: { enabled: false } })).ok()).toBe(true);
    await page.goto("/kopplingar");
    const addable = page.locator('[data-testid="app-group"][data-group="add"]');
    await expect(addable).toContainText("Kan läggas till");
    await expect(addable.locator('[data-preset="linear"]')).toHaveCount(0);
    const linear = page.locator('[data-testid="connector-card"][data-connector-name="Linear"]');
    await expect(linear).toHaveAttribute("data-status", "disabled");
    await expect(linear.locator("[data-brand-icon]")).toHaveCount(1);

    // Search covers the ready-made ones too.
    const workspace = addable.getByTestId("google-workspace");
    await expect(workspace.locator("[data-brand-icon]")).toHaveCount(1);
    await expect(addable.locator('[data-preset="gmail"]')).toHaveCount(0);
    await page.getByTestId("app-search").fill("gmail");
    await expect(page.getByTestId("preset-card")).toHaveCount(1);
    await expect(workspace).toBeVisible();
    await workspace.click();
    const chooser = page.getByRole("dialog", { name: "Google Workspace" });
    await expect(chooser.getByTestId("google-service-gmail")).toBeChecked();
    await expect(chooser.getByTestId("google-service-google-drive")).not.toBeChecked();
    await page.keyboard.press("Escape");
    await page.getByTestId("app-search").fill("");

    // An admin's "Lägg till" opens Inställningar → Kopplingar with the form filled in.
    await addable.locator('[data-preset="pulse"]').getByTestId("add-preset").click();
    const settings = page.getByTestId("settings-dialog");
    const form = settings.getByTestId("connector-form");
    await expect(form).toHaveAttribute("data-preset", "pulse");
    await expect(form.getByLabel("Serverns adress (MCP)")).toHaveValue("https://adsdata.notisen.se/api/mcp");
    await form.getByRole("button", { name: "Avbryt" }).click();
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);

    // A link does the same.
    await page.goto("/kopplingar?installningar=kopplingar&preset=pulse");
    await expect(page.getByTestId("settings-dialog").getByTestId("connector-form")).toHaveAttribute("data-preset", "pulse");

    // A member sees the same apps, without a button.
    const { context, page: fredrik } = await newSignedInPage(browser, "Fredrik");
    try {
      await fredrik.goto("/kopplingar");
      const card = fredrik.locator('[data-testid="preset-card"][data-preset="pulse"]');
      await expect(card).toContainText("En admin kan lägga till den");
      await expect(card.getByTestId("add-preset")).toHaveCount(0);
      await expect(fredrik.locator('[data-testid="preset-card"][data-preset="linear"]')).toHaveCount(0);
    } finally {
      await context.close();
    }
  } finally {
    expect((await page.request.delete(`/api/admin/connectors/${connector.id}`)).ok()).toBe(true);
  }
});

test("Workspace opens on the requested service, respects each client and keeps other connections unchanged", async ({ page }) => {
  await signIn(page, "Martin");
  const catalog: GoogleWorkspaceStatus = {
    redirectUri: "https://example.invalid/redirect",
    sources: [{ id: "one", name: "Gmail" }, { id: "two", name: "Kalender" }],
    services: [
      { key: "gmail", connectorId: "a", sourceId: "one", status: "connected" },
      { key: "google-drive", connectorId: "b", sourceId: null, status: "disabled" },
      { key: "google-sheets", connectorId: null, sourceId: null, status: "available" },
      { key: "google-docs", connectorId: "d", sourceId: "one", status: "custom" },
      { key: "google-calendar", connectorId: "e", sourceId: "two", status: "not_connected" },
      { key: "google-slides", connectorId: "f", sourceId: "one", status: "needs_auth" },
    ],
  };
  await page.route("**/api/connectors/google-workspace", (route) => route.fulfill({ json: catalog }));
  await page.goto("/kopplingar?workspace=google&service=google-calendar");
  const dialog = page.getByRole("dialog", { name: "Google Workspace" });
  const choice = (key: string) => dialog.getByTestId("google-service-" + key);
  await expect(dialog.getByTestId("google-source")).toHaveValue("two");
  await expect(choice("google-calendar")).toBeChecked();
  for (const key of ["gmail", "google-drive", "google-docs", "google-slides"]) {
    await expect(choice(key)).toBeDisabled();
    await expect(choice(key)).not.toBeChecked();
  }
  await dialog.getByTestId("google-source").selectOption("one");
  await expect(choice("google-calendar")).toBeDisabled();
  await expect(choice("google-calendar")).not.toBeChecked();
  await expect(dialog.getByTestId("google-connect")).toBeDisabled();
  await choice("google-sheets").check();
  await expect(dialog.getByTestId("google-connect")).toBeEnabled();
  await page.goto("/kopplingar?workspace=google&connection=error&reason=incomplete_scopes");
  await expect(page.getByTestId("connect-notice")).toContainText("Google gav inte alla behörigheter");
  await expect(dialog).toHaveCount(0);
  await page.goto("/kopplingar?workspace=google&connection=connected&connector=a");
  await expect(page.getByTestId("connect-notice")).toContainText("Google Workspace är anslutet");
});

test("pasting a known endpoint fills auth locally, only the explicit button checks an unknown endpoint", async ({ page }) => {
  await signIn(page, "Martin");
  const settings = await openConnectorsAdmin(page);
  await settings.getByTestId("add-connector").click();
  const form = settings.getByTestId("connector-form");
  const url = form.getByLabel("Serverns adress (MCP)");
  const mode = form.getByTestId("auth-mode");
  let n = 0;
  await page.route("**/api/admin/connectors/auth-hint", (route) => {
    n++;
    expect(route.request().postDataJSON()).toEqual({ url: "https://mcp.example/mcp" });
    return route.fulfill({ json: { hint: "oauth" } });
  });
  await url.fill("https://gmailmcp.googleapis.com/mcp/v1self");
  await expect(mode).toHaveValue("oauth");
  await expect(form.getByLabel("Namn", { exact: true })).toHaveValue("Gmail");
  await url.fill("https://gmailmcp.googleapis.com/other");
  await expect(mode).toHaveValue("none");
  await url.fill("https://mcp.example/mcp");
  expect(n).toBe(0);
  await form.getByRole("button", { name: "Identifiera inloggning" }).click();
  await expect(mode).toHaveValue("oauth");
  expect(n).toBe(1);
});
