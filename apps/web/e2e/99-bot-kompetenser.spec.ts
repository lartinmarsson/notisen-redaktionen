import { expect, test, type Locator, type Page } from "@playwright/test";
import { newSignedInPage, openDetails, PHONE, signIn, unique } from "./helpers";

const skills = ["Nyhetsredaktör", "Grävande reporter", "Tipsredaktör", "Operativ chef", "Nyhetsbevakare"];
const skill = (scope: Locator, name: string) => scope.getByRole("checkbox", { name, exact: true });
const template = (scope: Locator, name: string) => scope.getByRole("radio", { name, exact: true });

async function newBotDialog(page: Page) {
  await page.getByRole("button", { name: "Ny bot", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Ny bot" });
  await expect(template(dialog, "Egen bot")).toBeChecked();
  for (const name of skills) await expect(skill(dialog, name)).toBeChecked({ checked: false });
  return dialog;
}

async function submit(page: Page, dialog: Locator, name: string) {
  await dialog.getByLabel("Namn").fill(name);
  await dialog.getByRole("button", { name: "Skapa", exact: true }).click();
  await expect(page.getByTestId("chat-title")).toHaveText(name);
}

async function reloadAndCheckSchedule(page: Page, name: string) {
  await page.reload();
  await expect(page.getByTestId("chat-title")).toHaveText(name);
  const panel = await openDetails(page, "Automatik");
  await panel.locator('[data-testid="automation-row"][data-kind="scan"]').getByTestId("automation-open").click();
  const settings = page.getByTestId("scan-settings");
  await expect(settings).toHaveAttribute("data-enabled", "false");
  return settings;
}

test("a preset supplies an editable task and its skills can be combined before saving", async ({ page }) => {
  await signIn(page, "Martin");
  const dialog = await newBotDialog(page);
  await template(dialog, "Tipsredaktör").click();
  await expect(dialog.getByLabel("Namn")).toHaveValue("Tipsredaktör");
  await expect(skill(dialog, "Tipsredaktör")).toBeChecked();
  const task = dialog.getByLabel("Uppdrag");
  await expect(task).toHaveValue(/\S/);
  if (process.env.SHOTS_DIR) await dialog.screenshot({ path: `${process.env.SHOTS_DIR}/tipsredaktor.png` });
  const instructions = "Sammanställ lokala tips och motivera nyhetsvärdet.";
  await task.fill(instructions);
  await skill(dialog, "Nyhetsredaktör").click();
  await template(dialog, "Egen bot").click();
  await expect(task).toHaveValue("");
  await expect(skill(dialog, "Tipsredaktör")).not.toBeChecked();
  await template(dialog, "Tipsredaktör").click();
  await expect(skill(dialog, "Tipsredaktör")).toBeChecked();
  await expect(task).toHaveValue(instructions);
  if (process.env.SHOTS_DIR) await dialog.screenshot({ path: `${process.env.SHOTS_DIR}/mall-tipsredaktor.png` });

  const name = unique("Tipsjouren");
  let messagesSent = 0;
  page.on("request", (req) => {
    if (req.method() === "POST" && new URL(req.url()).pathname.endsWith("/messages")) messagesSent++;
  });
  await submit(page, dialog, name);
  await page.getByRole("button", { name: "Bedöm ett tips" }).click();
  await expect(page.getByTestId("composer-input")).toHaveValue(/^Bedöm nyhetsvärdet/);
  await expect(page.getByTestId("user-message")).toHaveCount(0);
  if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/forsta-uppdrag.png` });
  const settings = await reloadAndCheckSchedule(page, name);
  expect(messagesSent).toBe(0);
  await expect(skill(settings, "Tipsredaktör")).toBeChecked();
  await expect(skill(settings, "Nyhetsredaktör")).toBeChecked();
  await expect(skill(settings, "Grävande reporter")).not.toBeChecked();
  const id = new URL(page.url()).pathname.split("/").pop();
  await skill(settings, "Tipsredaktör").uncheck();
  const updated = page.waitForResponse((response) =>
    response.request().method() === "PATCH" && new URL(response.url()).pathname === `/api/bots/${id}/scan`);
  await settings.getByRole("button", { name: "Spara bevakning" }).click();
  const saved = await updated;
  expect(saved.ok()).toBe(true);
  expect((await saved.json()).scan).toMatchObject({ enabled: false, watch: { role: "editor" } });
  await expect(skill(settings, "Tipsredaktör")).not.toBeChecked();
  await expect(skill(settings, "Nyhetsredaktör")).toBeChecked();
  const result = await page.request.get(`/api/bots/${id}`);
  expect((await result.json()).bot).toMatchObject({ instructions, scanEnabled: false, browserEnabled: false });
});

test("cancel resets the preset and custom bots can be created without any skills", async ({ page }) => {
  await signIn(page, "Kristoffer");
  const initial = await newBotDialog(page);
  await template(initial, "Grävande reporter").click();
  await expect(skill(initial, "Grävande reporter")).toBeChecked();
  await initial.getByRole("button", { name: "Avbryt" }).click();
  const dialog = await newBotDialog(page);
  await expect(dialog.getByLabel("Namn")).toHaveValue("");
  const name = unique("Egen kollega");
  await submit(page, dialog, name);
  const settings = await reloadAndCheckSchedule(page, name);
  for (const role of skills) await expect(skill(settings, role)).toBeChecked({ checked: false });
});

test("phone: a custom bot keeps multiple independently selected skills", async ({ browser }) => {
  const { page, context } = await newSignedInPage(browser, "Fredrik", PHONE);
  try {
    await page.getByTestId("open-sidebar").click();
    const dialog = await newBotDialog(page);
    if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/egen-bot-start.png` });
    await skill(dialog, "Nyhetsbevakare").click();
    await skill(dialog, "Grävande reporter").click();
    await expect(skill(dialog, "Nyhetsbevakare")).toBeChecked();
    await expect(skill(dialog, "Grävande reporter")).toBeChecked();
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/egen-bot-mobil.png` });
    const name = unique("Kommunbevakning");
    await submit(page, dialog, name);
    const settings = await reloadAndCheckSchedule(page, name);
    await expect(skill(settings, "Nyhetsbevakare")).toBeChecked();
    await expect(skill(settings, "Grävande reporter")).toBeChecked();
    await expect(skill(settings, "Tipsredaktör")).not.toBeChecked();
  } finally {
    await context.close();
  }
});
