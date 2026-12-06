import { type APIRequestContext, expect, test } from "@playwright/test";
import { apiBot } from "./collab-helpers";
import { apiWebhook } from "./automation-helpers";
import { send, signIn, unique } from "./helpers";
import { proposalCard, raiseBotCap, runReflection } from "./m6-helpers";
import { sendAndWait } from "./proactive-helpers";

/**
 * Follow-ups to milestone 6 with the hub's step E: Viktigt in a group (Message.important), the review's
 * and self-check's own rows kept out of the thread (Message.systemKind), the outside-content note said
 * once per reflection, and Ångra available as soon as a förslag is accepted (improvement.updated).
 */

test.beforeAll(async ({ browser }) => raiseBotCap(browser));

type Msg = { id: string; text: string; senderType: string; important: boolean; systemKind: string | null };

async function groupOf(request: APIRequestContext, botIds: string[]): Promise<string> {
  const res = await request.post("/api/groups", { data: { botIds } });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { group: { id: string } }).group.id;
}

test("Viktigt in a group: the toggle in the group's composer, the mark on the message from the hub, and the answer reviewed", async ({ page }) => {
  await signIn(page, "Martin");
  const [anna, bo] = [await apiBot(page.request, "Anna"), await apiBot(page.request, "Bo")];
  const id = await groupOf(page.request, [anna.id, bo.id]);
  await page.goto(`/grupp/${id}`);
  const toggle = page.getByTestId("composer-important");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  const text = unique("Vad betyder ordet redaktion");
  await send(page, `@${anna.name} ${text}?`);
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  const mine = page.getByTestId("group-view").getByTestId("user-message").filter({ hasText: text });
  await expect(mine.getByTestId("important-mark")).toHaveText("Viktigt");
  // The mark comes from the message itself: it stays after a reload.
  await page.reload();
  await expect(page.getByTestId("group-view").getByTestId("user-message").filter({ hasText: text }).getByTestId("important-mark")).toHaveText("Viktigt");
  await expect(page.getByTestId("group-view").getByTestId("review-line").first()).toHaveAttribute("data-status", "approved", { timeout: 30_000 });
  const messages = ((await (await page.request.get(`/api/groups/${id}/messages`)).json()) as { messages: Msg[] }).messages;
  expect(messages.find((m) => m.text.includes(text))?.important).toBe(true);

  // Without Viktigt: no mark.
  const plain = unique("Och ordet notis");
  await send(page, `@${anna.name} ${plain}?`);
  await expect(page.getByTestId("group-view").getByTestId("user-message").filter({ hasText: plain }).getByTestId("important-mark")).toHaveCount(0);
});

test("the review's and the self-check's own rows are not shown in the thread; what they say is on the answer's review line", async ({ page }) => {
  await signIn(page, "Fredrik");
  const bot = await apiBot(page.request, "Rättad");
  await page.goto(`/bot/${bot.id}`);
  await page.getByTestId("composer-important").click();
  await sendAndWait(page, "Skriv en mening med en anmärkning");
  const line = page.getByTestId("review-line").last();
  await expect(line).toHaveAttribute("data-status", "remarks");
  await expect(line.getByTestId("review-line-text")).toHaveText("Rättad efter granskning");
  const messages = ((await (await page.request.get(`/api/bots/${bot.id}/messages`)).json()) as { messages: Msg[] }).messages;
  const rows = messages.filter((m) => m.systemKind !== null);
  expect(rows.length).toBeGreaterThan(0);
  for (const r of rows) await expect(page.getByTestId("transcript").getByText(r.text.split("\n")[0]!, { exact: false })).toHaveCount(0);
  await expect(page.getByTestId("system-message")).toHaveCount(0);
  await line.getByTestId("review-line-toggle").click();
  await expect(line.getByTestId("review-remark")).toHaveCount(2);
});

test("förslag from a week with outside content: the note once above them, not on each card; a clean week has none; Ångra at once after Godta", async ({ page }) => {
  await signIn(page, "Kristoffer");
  // A webhook's test event: the run reads content from outside.
  const marked = await apiBot(page.request, "Utifrånbot");
  const hook = await apiWebhook(page.request, marked.id, unique("Händelser"));
  expect((await page.request.post(`/api/webhooks/${hook}/test`, { data: {} })).status()).toBeLessThan(300);
  await expect
    .poll(async () => ((await (await page.request.get(`/api/webhooks/${hook}/events`)).json()) as { events: { status: string }[] }).events[0]?.status, {
      timeout: 30_000,
    })
    .toBe("completed");
  expect((await runReflection(page.request, marked.id)).proposalCount).toBe(4);

  await page.goto(`/vantar?bot=${marked.id}`);
  await proposalCard(page, "routine");
  const list = page.getByTestId("pending-list");
  await expect(list.getByTestId("improvement-outside-shared")).toHaveCount(1);
  await expect(list.getByTestId("improvement-outside")).toHaveCount(1);
  await expect(list.getByTestId("improvement-card")).toHaveCount(4);

  // Ångra right after Godta, with no reload or retry.
  const routine = await proposalCard(page, "routine");
  await routine.getByTestId("improvement-accept").click();
  await expect(routine).toHaveAttribute("data-status", "accepted");
  await expect(routine.getByTestId("improvement-undo")).toBeEnabled();
  await routine.getByTestId("improvement-undo").click();
  await expect(routine).toHaveAttribute("data-status", "undone");

  // A week without outside content: no note at all.
  const clean = await apiBot(page.request, "Rentbot");
  await page.goto(`/bot/${clean.id}`);
  await sendAndWait(page, "Sammanfatta dagens läge");
  expect((await runReflection(page.request, clean.id)).proposalCount).toBe(4);
  await page.goto(`/vantar?bot=${clean.id}`);
  await proposalCard(page, "routine");
  await expect(page.getByTestId("pending-list").getByTestId("improvement-card")).toHaveCount(4);
  await expect(page.getByTestId("pending-list").getByTestId("improvement-outside")).toHaveCount(0);
  await expect(page.getByTestId("pending-list").getByTestId("improvement-outside-shared")).toHaveCount(0);
});
