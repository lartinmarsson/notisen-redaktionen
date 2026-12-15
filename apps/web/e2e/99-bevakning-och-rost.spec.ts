import { expect, test } from "@playwright/test";
import { createBot, openDetails, sidebarBot, signIn, unique } from "./helpers";
import { coveredMs } from "../src/lib/run-metrics";

test("simultaneous work counts once even when events arrive out of order", () => {
  expect(coveredMs([[100,370], [0,150], [40,50], [450,500], [0,150]])).toBe(420);
  expect(coveredMs([])).toBe(0);
});

test("dictation stays a draft and cancelling or changing bot releases the mic", async ({ page }) => {
  let uploads = 0;
  await page.addInitScript(() => {
    const stopped = () => document.documentElement.dataset.mic = "off";
    Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia: async () => {
      document.documentElement.dataset.mic = "on";
      return { getTracks: () => [{ stop: stopped }] };
    } } });
    class Recorder {
      static isTypeSupported() { return true; }
      state = "inactive";
      onstop = () => {};
      ondataavailable = (_e: {data: Blob}) => {};
      start() { this.state = "recording"; }
      stop() {
        this.state = "inactive";
        queueMicrotask(() => { this.ondataavailable({ data: new Blob(["sample"]) }); this.onstop(); });
      }
    }
    Object.defineProperty(window, "MediaRecorder", {value: Recorder});
  });
  await page.route("**/api/voice", (route) => route.fulfill({ json: { host: "test.invalid" } }));
  await page.route("**/api/voice/transcribe**", (route) => {
    uploads++;
    expect(route.request().url()).toContain("language=en");
    return route.fulfill({ json: { text: "Draft only." } });
  });
  await signIn(page, "Martin");
  const a = unique("Reporter");
  await createBot(page, a);
  await createBot(page, unique("Redaktör"));
  const text = page.getByTestId("composer-input");
  await text.fill("Utgångsläge");
  const record = async () => {
    await page.getByRole("button", { name: "Diktera", exact: true }).click();
    await page.getByLabel("Språk för diktering").selectOption("en");
    await page.getByRole("button", { name: "Spela in", exact: true }).click();
    await expect(page.getByTestId("send-button")).toBeDisabled();
    await expect(page.locator("html")).toHaveAttribute("data-mic","on");
  };
  await record();
  await page.getByRole("button", { name: "Klar", exact: true }).click();
  await expect(text).toHaveValue("Utgångsläge Draft only.");
  await record();
  await page.getByRole("button", {name: "Avbryt diktering"}).click();
  await expect(page.locator("html")).toHaveAttribute("data-mic", "off");
  await record();
  await sidebarBot(page, a).getByRole("link").click();
  await expect(page.getByTestId("chat-title")).toHaveText(a);
  await expect(page.locator("html")).toHaveAttribute("data-mic", "off");
  await expect(text).toHaveValue("");
  expect(uploads).toBe(1);
});

test("monitor settings persist without activating a schedule or fetching a source", async ({ page }) => {
  await signIn(page, "Martin");
  await createBot(page, unique("Nyhetsjour"));
  const panel = await openDetails(page, "Automatik");
  await panel.locator('[data-testid="automation-row"][data-kind="scan"]').getByTestId("automation-open").click();
  const settings = page.getByTestId("scan-settings");
  const enabled = await settings.getAttribute("data-enabled");
  await settings.getByRole("checkbox", { name: "Grävande reporter" }).check();
  await settings.getByText("Analysera bara vid ändring", { exact: false }).first().click();
  const save = settings.getByRole("button", { name: "Spara bevakning" });
  await save.click();
  await expect(settings.getByRole("alert")).toHaveText("Lägg till minst en källa.");
  await settings.locator('textarea[id^="watch-urls"]').fill("https://kommun.example/nyheter");
  await save.click();
  await expect(save).toBeDisabled();
  await expect(settings).toHaveAttribute("data-enabled", enabled!);
  const id = page.url().split("/").pop()!.split("?")[0];
  const result = await page.request.get("/api/bots/" + id + "/scan");
  expect((await result.json()).scan.watch).toMatchObject({ role: "reporter", changesOnly: true, sources: ["https://kommun.example/nyheter"] });
});
