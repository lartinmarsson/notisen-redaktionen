import { type APIRequestContext, expect, type Locator, type Page } from "@playwright/test";
import { openFromSettings } from "./helpers";

/** Setup for the Automationer page and the bot's Automatik tab: things that run, made over the API. */

type Schedule =
  | { kind: "weekly"; days: number[]; times: string[] }
  | { kind: "monthly"; day: number; times: string[] }
  | { kind: "interval"; minutes: number };

/** Every day at the given times. */
export const daily = (...times: string[]): Schedule => ({ kind: "weekly", days: [1, 2, 3, 4, 5, 6, 7], times });

export async function apiRoutine(request: APIRequestContext, botId: string, name: string, schedule: Schedule, task = "Sammanställ läget"): Promise<{ id: string; nextRunAt: string | null }> {
  const res = await request.post(`/api/bots/${botId}/routines`, { data: { name, task, schedule } });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { routine: { id: string; nextRunAt: string | null } }).routine;
}

export async function apiWebhook(request: APIRequestContext, botId: string, name: string, task = "Läs händelsen och sammanfatta den"): Promise<string> {
  const res = await request.post(`/api/bots/${botId}/webhooks`, { data: { name, task } });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { webhook: { id: string } }).webhook.id;
}

export async function apiBoardTrigger(request: APIRequestContext, botId: string, name: string, task = "Svara på inlägget om det gäller annonser"): Promise<string> {
  const res = await request.post(`/api/bots/${botId}/board-triggers`, { data: { name, task } });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { trigger: { id: string } }).trigger.id;
}

export async function setArea(request: APIRequestContext, botId: string, area: string): Promise<void> {
  const res = await request.patch(`/api/bots/${botId}`, { data: { area } });
  expect(res.status(), await res.text()).toBe(200);
}

/** The day (YYYY-MM-DD) of an instant in Swedish time. */
export function stockholmDayOf(iso: string | Date): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

/** The row of one automation by name, in a list or a section. */
export function automationRow(scope: Page | Locator, name: string): Locator {
  const page = "goto" in scope ? scope : scope.page();
  return scope.getByTestId("automation-row").filter({ has: page.getByTestId("automation-name").getByText(name, { exact: true }) });
}

export async function openAutomations(page: Page): Promise<Locator> {
  await openFromSettings(page, "automations-link");
  await expect(page.getByTestId("automations-page")).toBeVisible();
  return page.getByTestId("automation-list");
}

/** The bot's details panel on a tab (the four tabs). */
export async function openBotTab(page: Page, tab: "Översikt" | "Automatik" | "Kunskap" | "Inställningar"): Promise<Locator> {
  const panel = page.getByTestId("details-panel");
  const header = page.getByTestId("chat-header");
  await expect(header).toBeVisible();
  if ((await header.getAttribute("aria-expanded")) !== "true") await header.click();
  await expect(panel).toBeVisible();
  await panel.getByRole("tab", { name: tab }).click();
  return panel;
}
