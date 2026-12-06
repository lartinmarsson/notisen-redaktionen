import { type APIRequestContext, type Browser, expect, type Page } from "@playwright/test";
import { newSignedInPage } from "./helpers";

/**
 * Setup for the milestone 6 tests (self-improvement): the bot cap raised once by an admin (the
 * suite makes many bots per person), and small API shortcuts.
 */
export async function raiseBotCap(browser: Browser): Promise<void> {
  const { context, page } = await newSignedInPage(browser, "Martin");
  const res = await page.request.patch("/api/admin/settings", { data: { botCapPerUser: 200 } });
  expect(res.status(), await res.text()).toBe(200);
  await context.close();
}

/** The bot's instructions over the API. */
export async function setInstructions(request: APIRequestContext, botId: string, instructions: string): Promise<void> {
  const res = await request.patch(`/api/bots/${botId}`, { data: { instructions } });
  expect(res.status(), await res.text()).toBe(200);
}

/** A reflection run from the API ("Kör nu"), waited for until it has ended. */
export async function runReflection(request: APIRequestContext, botId: string): Promise<{ id: string; status: string; proposalCount: number }> {
  const res = await request.post(`/api/bots/${botId}/reflection/run`);
  expect(res.status(), await res.text()).toBe(202);
  const { reflection } = (await res.json()) as { reflection: { id: string; status: string } };
  let latest = { id: reflection.id, status: reflection.status, proposalCount: 0 };
  await expect
    .poll(
      async () => {
        const list = (await (await request.get(`/api/bots/${botId}/reflections`)).json()) as {
          reflections: { id: string; status: string; proposalCount: number }[];
        };
        latest = list.reflections.find((r) => r.id === reflection.id) ?? latest;
        return latest.status;
      },
      { timeout: 30_000 },
    )
    .not.toBe("running");
  return latest;
}

/** The bot's förslag over the API. */
export async function proposalsOf(request: APIRequestContext, botId: string): Promise<{ id: string; kind: string; status: string; title: string }[]> {
  const res = await request.get(`/api/bots/${botId}/improvements`);
  expect(res.status(), await res.text()).toBe(200);
  return ((await res.json()) as { proposals: { id: string; kind: string; status: string; title: string }[] }).proposals;
}

/** A förslag card in Väntar på dig (opening the bot's group when they are collapsed). */
export async function proposalCard(page: Page, kind: string) {
  const list = page.getByTestId("pending-list");
  const group = list.locator('[data-testid="inbox-group"][data-kind="improvement"]');
  const cards = list.locator(`[data-testid="improvement-card"][data-kind="${kind}"]`);
  // Wait until the list shows either the group or the card itself.
  await expect(group.or(cards).first()).toBeVisible();
  if ((await group.count()) > 0 && (await group.first().getByTestId("inbox-group-toggle").getAttribute("aria-expanded")) !== "true") {
    await group.first().getByTestId("inbox-group-toggle").click();
  }
  return cards.first();
}
