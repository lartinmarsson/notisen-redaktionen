import { expect, test, type Locator, type Page } from "@playwright/test";
import { newSignedInPage, openDetails, openProfile, PHONE, signIn, unique } from "./helpers";

const presets = [
  ["Nyhetsredaktör", "Glasögon"],
  ["Grävande reporter", "Förstoringsglas"],
  ["Tipsredaktör", "Headset"],
  ["Operativ chef", "Slips"],
  ["Nyhetsbevakare", "Antenn"],
] as const;
const skill = (scope: Locator, name: string) => scope.getByRole("checkbox", { name, exact: true });
const radio = (scope: Locator, name: string) => scope.getByRole("radio", { name, exact: true });
const menu = (scope: Locator) => scope.getByRole("button", { name: "Urval", exact: true });
const competencies = (scope: Locator) => scope.getByRole("button", { name: "Kompetenser", exact: true });
const shots = process.env.SHOTS_DIR;

async function newBotDialog(page: Page) {
  await page.getByRole("button", { name: "Ny bot", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Ny bot" });
  await expect(radio(dialog, "Egen bot")).toBeChecked();
  await expect(menu(dialog)).toBeVisible();
  await expect(competencies(dialog)).toBeVisible();
  for (const [name] of presets) {
    await expect(radio(dialog, name)).toBeHidden();
    await expect(skill(dialog, name)).toBeHidden();
  }
  return dialog;
}

async function chooseTemplate(dialog: Locator, name: string) {
  await menu(dialog).click();
  await radio(dialog, name).click();
  await expect(radio(dialog, name)).toBeHidden();
  await expect(menu(dialog)).toContainText(name);
  await expect(skill(dialog, name)).toBeChecked();
}

async function openCustomSkills(dialog: Locator) {
  await competencies(dialog).click();
  for (const [name] of presets) await expect(skill(dialog, name)).toBeChecked({ checked: false });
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
  if (shots) {
    await page.goto("/logga-in");
    await expect(page.getByTestId("dev-user-Martin")).toBeVisible();
    await page.screenshot({ path: `${shots}/inloggning.png` });
  }
  await signIn(page, "Martin");
  if (shots) await page.locator("aside").first().screenshot({ path: `${shots}/sidopanel.png` });
  const dialog = await newBotDialog(page);
  if (shots) await dialog.screenshot({ path: `${shots}/ny-bot.png` });
  await chooseTemplate(dialog, "Tipsredaktör");
  await expect(dialog.getByLabel("Namn")).toHaveValue("Tipsredaktör");
  await expect(radio(dialog, "Headset")).toBeChecked();
  const task = dialog.getByLabel("Uppdrag");
  await expect(task).toHaveValue(/\S/);
  if (shots) await dialog.screenshot({ path: `${shots}/tipsredaktor.png` });
  const instructions = "Sammanställ lokala tips och motivera nyhetsvärdet.";
  await task.fill(instructions);
  await skill(dialog, "Nyhetsredaktör").click();
  await radio(dialog, "Egen bot").click();
  await expect(task).toHaveValue("");
  await openCustomSkills(dialog);
  await chooseTemplate(dialog, "Tipsredaktör");
  await expect(skill(dialog, "Nyhetsredaktör")).toBeChecked();
  await expect(task).toHaveValue(instructions);
  if (shots) await dialog.screenshot({ path: `${shots}/mall-tipsredaktor.png` });

  const name = unique("Tipsjouren");
  let messagesSent = 0;
  page.on("request", (req) => {
    if (req.method() === "POST" && new URL(req.url()).pathname.endsWith("/messages")) messagesSent++;
  });
  await submit(page, dialog, name);
  await page.getByRole("button", { name: "Bedöm ett tips" }).click();
  await expect(page.getByTestId("composer-input")).toHaveValue(/^Bedöm nyhetsvärdet/);
  await expect(page.getByTestId("user-message")).toHaveCount(0);
  if (shots) await page.screenshot({ path: `${shots}/forsta-uppdrag.png` });
  const settings = await reloadAndCheckSchedule(page, name);
  expect(messagesSent).toBe(0);
  await expect(page.getByTestId("chat-header").locator('[data-avatar-accessory="headset"]')).toBeVisible();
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
  await chooseTemplate(initial, "Grävande reporter");
  await initial.getByRole("button", { name: "Avbryt" }).click();
  const dialog = await newBotDialog(page);
  await expect(dialog.getByLabel("Namn")).toHaveValue("");
  const name = unique("Egen kollega");
  await submit(page, dialog, name);
  const settings = await reloadAndCheckSchedule(page, name);
  for (const [role] of presets) await expect(skill(settings, role)).toBeChecked({ checked: false });
});

test("each preset offers a distinct avatar and a customised draft keeps its figure", async ({ page }) => {
  await signIn(page, "Kristoffer");
  const dialog = await newBotDialog(page);
  await menu(dialog).click();
  for (const [name] of presets) await expect(radio(dialog, name)).toBeVisible();
  if (shots) await dialog.screenshot({ path: `${shots}/urval.png` });
  await menu(dialog).click();
  for (const [name, accessory] of presets) {
    await chooseTemplate(dialog, name);
    await expect(radio(dialog, accessory)).toBeChecked();
  }
  await chooseTemplate(dialog, "Tipsredaktör");
  await radio(dialog, "Kamera").click();
  await radio(dialog, "Färg #FFD276").click();
  await radio(dialog, "Egen bot").click();
  await expect(radio(dialog, "Kamera")).not.toBeChecked();
  await chooseTemplate(dialog, "Tipsredaktör");
  await expect(radio(dialog, "Kamera")).toBeChecked();
  await expect(radio(dialog, "Färg #FFD276")).toBeChecked();
  const name = unique("Bildjour");
  await submit(page, dialog, name);
  await page.reload();
  await expect(page.getByTestId("chat-title")).toHaveText(name);
  await expect(page.getByTestId("chat-header").locator('[data-avatar-accessory="camera"]')).toBeVisible();
  const profile = await openProfile(page);
  await expect(radio(profile, "Kamera")).toBeChecked();
  await expect(radio(profile, "Färg #FFD276")).toBeChecked();
});

test("a bot initially using initials can change to an occupational avatar in its profile", async ({ page }) => {
  await signIn(page, "Fredrik");
  const dialog = await newBotDialog(page);
  await radio(dialog, "Initial").click();
  const name = unique("Byggbevakaren");
  await submit(page, dialog, name);
  const panel = await openProfile(page);
  await expect(radio(panel, "Initial")).toBeChecked();
  await radio(panel, "Skyddshjälm").click();
  await expect(radio(panel, "Skyddshjälm")).toBeChecked();
  if (shots) await page.screenshot({ path: `${shots}/profil-hjalm.png` });
  await panel.getByTestId("save-profile").click();
  await expect(panel.getByTestId("profile-form")).toBeHidden();
  await page.reload();
  await expect(page.getByTestId("chat-title")).toHaveText(name);
  await expect(page.getByTestId("chat-header").locator('[data-avatar-accessory="hardhat"]')).toBeVisible();
  await expect(radio(await openProfile(page), "Skyddshjälm")).toBeChecked();
});

test("small phone: the final template and last avatar can be selected by touch", async ({ browser }) => {
  const { page, context } = await newSignedInPage(browser, "Kristoffer", {
    ...PHONE, viewport: { width: 320, height: 640 }, deviceScaleFactor: 1,
  });
  try {
    await page.getByTestId("open-sidebar").tap();
    const dialog = await newBotDialog(page);
    if (shots) await page.screenshot({ path: `${shots}/ny-bot-320.png` });
    await menu(dialog).tap();
    const last = radio(dialog, "Operativ chef");
    await expect(last).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/urval-320.png` });
    await last.tap();
    await expect(menu(dialog)).toContainText("Operativ chef");
    await expect(skill(dialog, "Operativ chef")).toBeChecked();
    await expect(radio(dialog, "Slips")).toBeChecked();
    if (shots) await page.screenshot({ path: `${shots}/chef-320.png` });
    const name = unique("Jourchef");
    await dialog.getByLabel("Namn").fill(name);
    await radio(dialog, "Antenn").tap();
    await expect(radio(dialog, "Antenn")).toBeChecked();
    await radio(dialog, "Slips").tap();
    await expect(radio(dialog, "Slips")).toBeChecked();
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    if (shots) await page.screenshot({ path: `${shots}/avatarer-320.png` });
    await dialog.getByRole("button", { name: "Skapa", exact: true }).tap();
    await expect(page.getByTestId("chat-title")).toHaveText(name);
    await expect(page.getByTestId("chat-header").locator('[data-avatar-accessory="tie"]')).toBeVisible();
  } finally {
    await context.close();
  }
});

test("phone: a custom bot keeps multiple independently selected skills", async ({ browser }) => {
  const { page, context } = await newSignedInPage(browser, "Fredrik", PHONE);
  try {
    await page.getByTestId("open-sidebar").click();
    if (shots) {
      await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
      await expect(page.getByRole("dialog", { name: "Sidopanel" })).toBeVisible();
      await page.screenshot({ path: `${shots}/mobilmeny-mork.png`, animations: "disabled" });
      await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
    }
    const dialog = await newBotDialog(page);
    if (shots) await page.screenshot({ path: `${shots}/egen-bot-start.png` });
    await menu(dialog).click();
    for (const [preset] of presets) await expect(radio(dialog, preset)).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/urval-mobil.png` });
    await menu(dialog).click();
    await expect(radio(dialog, "Tipsredaktör")).toBeHidden();
    await openCustomSkills(dialog);
    await skill(dialog, "Nyhetsbevakare").click();
    await skill(dialog, "Grävande reporter").click();
    await expect(skill(dialog, "Nyhetsbevakare")).toBeChecked();
    await expect(skill(dialog, "Grävande reporter")).toBeChecked();
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    if (shots) await page.screenshot({ path: `${shots}/egen-bot-mobil.png` });
    await competencies(dialog).click();
    await expect(skill(dialog, "Grävande reporter")).toBeHidden();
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
