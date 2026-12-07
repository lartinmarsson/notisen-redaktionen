import { expect, test } from "@playwright/test";
import { openConnectorsAdmin } from "./connector-helpers";
import { signIn } from "./helpers";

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
  await expect(form.getByLabel("Behörigheter (scope, valfritt)")).toHaveValue(/gmail\.readonly/);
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
