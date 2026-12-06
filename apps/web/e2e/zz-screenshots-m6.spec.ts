import { type Browser, expect, type Page, test } from "@playwright/test";
import { openBotTab, setArea } from "./automation-helpers";
import { signIn } from "./helpers";
import { proposalsOf, runReflection, setInstructions } from "./m6-helpers";
import { sendAndWait } from "./proactive-helpers";
import { APP_URL } from "./env";

/**
 * Not a test: renders the screenshots of milestone 6 (from 100) for design review: the independent
 * review, förslag in Väntar på dig, Översikt with förslag and Mätetal, the instructions' history,
 * Veckoreflektion, Granskning, the admin's model and önskade verktyg, a card closed by a message
 * and a failed code run. Runs only with SHOTS_DIR=/some/dir pnpm test:e2e zz-screenshots-m6
 */
const dir = process.env.SHOTS_DIR;
test.skip(!dir, "SHOTS_DIR is not set");
test.setTimeout(600_000);

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 };

const ids = { review: "", reflect: "", code: "" };

async function bot(page: Page, name: string, area: string, label: string, color: string): Promise<string> {
  const res = await page.request.post("/api/bots", { data: { name, label, avatar: { kind: "initial", initial: name[0], color } } });
  expect(res.status(), await res.text()).toBe(201);
  const id = ((await res.json()) as { bot: { id: string } }).bot.id;
  await setArea(page.request, id, area);
  return id;
}

async function setUp(page: Page) {
  await signIn(page, "Martin");
  const cap = await page.request.patch("/api/admin/settings", { data: { botCapPerUser: 200 } });
  expect(cap.status(), await cap.text()).toBe(200);
  ids.review = await bot(page, "Faktagranskaren", "Siffror och påståenden i dagens artiklar.", "Faktakoll", "#B45309");
  ids.reflect = await bot(page, "Kommunbevakaren", "Kommunfullmäktige och nämnderna i Luleå och Piteå.", "Bevakning", "#2F55D4");
  ids.code = await bot(page, "Siffermakaren", "Tabeller och uträkningar till grafiken.", "Data", "#0F766E");

  // The review: an approved answer, then one corrected after remarks.
  await page.goto(`/bot/${ids.review}`);
  await page.getByTestId("composer-important").click();
  await sendAndWait(page, "Hur många invånare har Luleå kommun?");
  await page.getByTestId("composer-important").click();
  await sendAndWait(page, "Skriv en ingress om befolkningen, med en anmärkning om källan");

  // A week to reflect on, instructions changed once, then the reflection; the instruction förslag
  // is accepted, so the history has its version.
  await setInstructions(page.request, ids.reflect, "Svara kort och sakligt. Ange vilket protokoll uppgiften kommer från.");
  await page.goto(`/bot/${ids.reflect}`);
  await sendAndWait(page, "Vad beslutade kommunstyrelsen i Luleå i måndags?");
  await sendAndWait(page, "Sammanfatta byggnadsnämndens ärenden");
  const answer = page.getByTestId("bot-message").nth((await page.getByTestId("bot-message").count()) - 1);
  await answer.hover();
  await answer.getByRole("button", { name: "Dåligt svar" }).click();
  await answer.getByRole("button", { name: "Skicka omdöme" }).click();
  await runReflection(page.request, ids.reflect);
  const instruction = (await proposalsOf(page.request, ids.reflect)).find((p) => p.kind === "instruction")!;
  const accepted = await page.request.post(`/api/improvements/${instruction.id}/accept`, { data: {} });
  expect(accepted.status(), await accepted.text()).toBe(200);

  // A failed code run and a card closed by a new message.
  await page.goto(`/bot/${ids.code}`);
  await sendAndWait(page, "kör kod: const rader = 12;\nconst snitt = rader / 4;\nsnitt.tabell.summa");
  await page.getByTestId("composer-input").fill("mejla grafik@example.com hej");
  await page.getByTestId("composer-input").press("Enter");
  await expect(page.getByTestId("approval-card").last()).toHaveAttribute("data-status", "pending");
  await sendAndWait(page, "Vänta med mejlet, jag kollar siffrorna först");
}

async function shoot(browser: Browser, scheme: "light" | "dark", device: "desktop" | "phone") {
  const context = await browser.newContext({
    baseURL: APP_URL,
    ...(device === "phone" ? PHONE : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }),
    colorScheme: scheme,
    locale: "sv-SE",
    timezoneId: "Europe/Stockholm",
  });
  const page = await context.newPage();
  const shot = async (n: string, fullPage = false) => {
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${dir}/${n}-${device}-${scheme}.png`, fullPage });
  };
  const closePanel = async () => {
    if (device === "phone") await page.keyboard.press("Escape");
  };
  try {
    await signIn(page, "Martin");

    // The review in the chat: Viktigt on, the line under each reviewed answer, one opened.
    await page.goto(`/bot/${ids.review}`);
    await expect(page.getByTestId("review-line")).toHaveCount(2);
    await page.getByTestId("composer-important").click();
    await shot("100-granskning-chatt");
    await page.getByTestId("review-line").last().getByTestId("review-line-toggle").click();
    await page.getByTestId("review-line").last().scrollIntoViewIfNeeded();
    await shot("101-granskning-detaljer");

    // Väntar på dig: the förslag, grouped by bot and opened.
    await page.goto(`/vantar?bot=${ids.reflect}`);
    const group = page.locator('[data-testid="inbox-group"][data-kind="improvement"]');
    const cards = page.getByTestId("pending-list").getByTestId("improvement-card");
    await expect(group.or(cards).first()).toBeVisible();
    if ((await group.count()) > 0) await group.first().getByTestId("inbox-group-toggle").click();
    await expect(cards.first()).toBeVisible();
    await shot("102-vantar-forslag", device === "phone");
    const skill = page.getByTestId("pending-list").locator('[data-testid="improvement-card"][data-kind="skill"]').first();
    await skill.scrollIntoViewIfNeeded();
    await shot("103-forslag-fardighet");

    // Översikt: förslag waiting, Mätetal, the instructions' history.
    await page.goto(`/bot/${ids.reflect}`);
    let panel = await openBotTab(page, "Översikt");
    await expect(panel.getByTestId("overview-metrics")).toBeVisible();
    await shot("104-oversikt-forslag-matetal", device === "phone");
    await panel.getByTestId("metrics-more").click();
    await expect(page.getByTestId("metrics-sheet")).toBeVisible();
    await shot("105-matetal");
    await page.getByTestId("metrics-sheet-close").click();
    await panel.getByTestId("instructions-history").click();
    const history = page.getByTestId("instruction-history");
    await history.getByTestId("instruction-version-toggle").first().click();
    await expect(history.getByTestId("instruction-version-diff").first()).toBeVisible();
    await shot("106-instruktioner-historik");
    await page.getByTestId("instruction-history-close").click();
    await closePanel();

    // Inställningar → Veckoreflektion, with the week's förslag opened.
    panel = await openBotTab(page, "Inställningar");
    const reflection = panel.getByTestId("group-reflection");
    await reflection.getByTestId("group-reflection-toggle").click();
    await reflection.getByTestId("reflection-row-toggle").first().click();
    await expect(reflection.getByTestId("reflection-proposal").first()).toBeVisible();
    await reflection.scrollIntoViewIfNeeded();
    await shot("107-veckoreflektion");
    await closePanel();

    // A card closed by a new message, and a failed code run with its line.
    await page.goto(`/bot/${ids.code}`);
    const closed = page.locator('[data-testid="approval-card"][data-closed-by-message="true"]');
    await closed.scrollIntoViewIfNeeded();
    await shot("108-stangt-kort");
    const code = page.getByTestId("code-run").first();
    await expect(code.getByTestId("code-run-error-line")).toBeVisible();
    await code.scrollIntoViewIfNeeded();
    await shot("109-kod-fel");

    // Settings: Granskning (Allmänt), the admin's model Avancerat and önskade verktyg.
    await page.goto("/?installningar=allmant");
    const settings = page.getByTestId("settings-dialog");
    await settings.getByTestId("review-settings").scrollIntoViewIfNeeded();
    await shot("110-installningar-granskning");
    await page.keyboard.press("Escape");
    await page.goto("/?installningar=admin");
    const model = page.getByTestId("admin-model").first();
    await model.getByTestId("model-advanced-toggle").click();
    await model.scrollIntoViewIfNeeded();
    await shot("111-admin-modell-avancerat");
    await page.getByTestId("tool-wishes-admin").scrollIntoViewIfNeeded();
    await shot("112-admin-onskade-verktyg");
  } finally {
    await context.close();
  }
}

test("screenshots: milestone 6", async ({ page, browser }) => {
  await setUp(page);
  for (const scheme of ["light", "dark"] as const) {
    for (const device of ["desktop", "phone"] as const) await shoot(browser, scheme, device);
  }
});
