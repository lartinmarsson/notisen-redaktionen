import { type Browser, expect, type Page, test } from "@playwright/test";
import { apiBot, askCard, idle, lastExchangeRow } from "./collab-helpers";
import { explainFailure, recordTraffic } from "./diagnose";
import { lastBotMessage, newSignedInPage, openBotSettings, send, sidebarBot } from "./helpers";

test.setTimeout(120_000);

async function twoPeople(browser: Browser) {
  const martin = await newSignedInPage(browser, "Martin");
  const fredrik = await newSignedInPage(browser, "Fredrik");
  const asker = await apiBot(martin.page.request, "Ekonomi");
  const target = await apiBot(fredrik.page.request, "Sälj");
  return { martin, fredrik, asker, target };
}

async function openPending(page: Page) {
  await page.getByTestId("pending-link").click();
  await expect(page.getByTestId("pending-list")).toBeVisible();
}

/** S-03: a colleague's bot gets a card in the owner's Väntar på dig; Tillåt en gång lets it answer. */
type RunLite = { id: string; status: string; statusLine: string | null; updatedAt: string; trigger?: string; groupId?: string | null };
const runText = (r: RunLite) => `${r.id.slice(0, 8)} ${r.status} "${r.statusLine ?? ""}" ${r.updatedAt}`;

test("a colleague's bot: a card for its owner, Tillåt en gång, the answer reaches the asker live", async ({ browser }, testInfo) => {
  const { martin, fredrik, asker, target } = await twoPeople(browser);
  try {
    const traffic = recordTraffic(
      martin.page,
      new RegExp(`/api/bots/${asker.id}/(runs|messages)`),
      (_path, body) => {
        const b = body as { runs?: RunLite[]; toolCalls?: { tool: string }[] };
        const calls = b.toolCalls ? ` toolCalls=[${b.toolCalls.map((t) => t.tool).join(",")}]` : "";
        return (b.runs ?? []).slice(0, 3).map(runText).join(" | ") + calls;
      },
      (e) =>
        e.type === "run.updated"
          ? runText(e.run as RunLite)
          : e.type === "exchange.updated"
            ? `status=${(e.exchange as { status: string }).status}`
            : e.type === "tool_call.started" || e.type === "tool_call.finished"
              ? (e.toolCall as { tool: string }).tool
              : e.type === "bot.updated"
              ? `${(e.bot as { name: string }).name} status=${(e.bot as { status: string }).status}`
              : e.type === "hello"
                ? ""
                : null,
    );
    await martin.page.goto(`/bot/${asker.id}`);
    const question = "Hur många kunder har ni i Luleå?";
    await send(martin.page, `fråga ${target.name}: ${question}`);

    // The asker waits for Fredrik: shown as working, not as something Martin must act on.
    const row = lastExchangeRow(martin.page);
    const hubRuns = async () =>
      ((await (await martin.page.request.get(`/api/bots/${asker.id}/runs`)).json()) as { runs: RunLite[] }).runs.slice(0, 3).map(runText).join("\n");
    await explainFailure(testInfo, traffic, hubRuns, () =>
      expect(row).toHaveAttribute("data-status", "awaiting_permission", { timeout: 20_000 }),
    );
    await expect(row.getByTestId("exchange-title")).toHaveText(`${asker.name} frågar ${target.name} (Fredriks bot)`);
    await expect(row.getByTestId("exchange-status")).toHaveText("Väntar på tillstånd");
    await explainFailure(
      testInfo,
      traffic,
      hubRuns,
      () => expect(martin.page.getByTestId("status-line")).toHaveText("Väntar på Fredrik"),
    );
    await expect(martin.page.getByTestId("status-line")).not.toContainText("godkännande");
    await expect(sidebarBot(martin.page, asker.name).getByTestId("needs-you")).toHaveCount(0);

    // Fredrik: the counter follows inbox.updated, the card shows who asks, the question and that a bot wrote it.
    await expect(fredrik.page.getByTestId("pending-count")).not.toHaveText("0");
    await openPending(fredrik.page);
    const card = askCard(fredrik.page, question);
    await expect(card).toBeVisible();
    await expect(card).toContainText(`${asker.name} (Martins bot) vill fråga ${target.name}`);
    await expect(card).toContainText("inte av en person");
    await expect(card.getByTestId("ask-question")).toHaveText(question);
    await card.getByRole("button", { name: "Tillåt en gång" }).click();
    await expect(card).toHaveCount(0);

    // Martin sees the answer without reloading.
    await expect(row).toHaveAttribute("data-status", "answered", { timeout: 20_000 });
    await expect(lastBotMessage(martin.page)).toContainText(`Hej ${asker.name}!`);
    await idle(martin.page);

    // Allow once saved nothing.
    await fredrik.page.goto(`/bot/${target.id}`);
    const panel = await openBotSettings(fredrik.page, "Samarbete");
    await expect(panel.getByTestId("ask-entries-empty")).toBeVisible();

    // The asker's owner sees the question, status, answer and cost in the exchange view — not the steps.
    await row.getByRole("button", { name: /frågade/ }).click();
    await row.getByTestId("exchange-open").click();
    await expect(martin.page.getByTestId("exchange-question-card")).toContainText(question);
    await expect(martin.page.getByTestId("exchange-outcome")).toContainText(`Hej ${asker.name}!`);
    await expect(martin.page.getByTestId("exchange-meta")).toContainText("Kostnad");
    await expect(martin.page.getByTestId("exchange-meta")).toContainText("Fredrik ser stegen");
    await expect(martin.page.getByTestId("exchange-steps")).toHaveCount(0);
    await expect(martin.page.getByTestId("composer-input")).toHaveCount(0);
    // …and the hub agrees: no detail for the asker's owner.
    const id = martin.page.url().split("/").pop()!;
    const asSeenByMartin = (await (await martin.page.request.get(`/api/exchanges/${id}`)).json()) as { detail: unknown };
    expect(asSeenByMartin.detail).toBeNull();

    // Fredrik (the recipient's owner) opens the same address and sees Sälj's steps.
    await fredrik.page.goto(`/fraga/${id}`);
    await expect(fredrik.page.getByTestId("exchange-steps").getByTestId("bot-message")).toContainText(`Hej ${asker.name}!`);
    await expect(fredrik.page.getByTestId("exchange-question-card")).toContainText("skrivet av en bot");
  } finally {
    await martin.context.close();
    await fredrik.context.close();
  }
});

test("Tillåt alltid saves an entry; the next question goes through without a card", async ({ browser }) => {
  const { martin, fredrik, asker, target } = await twoPeople(browser);
  try {
    await martin.page.goto(`/bot/${asker.id}`);
    await send(martin.page, `fråga ${target.name}: Första frågan`);
    await openPending(fredrik.page);
    await askCard(fredrik.page, "Första frågan").getByRole("button", { name: "Tillåt alltid" }).click();
    await expect(askCard(fredrik.page, "Första frågan")).toHaveCount(0);
    await expect(lastExchangeRow(martin.page)).toHaveAttribute("data-status", "answered", { timeout: 20_000 });
    await idle(martin.page);

    // The entry is in Sälj's list, for Martin's bot, with the rule Tillåt.
    await fredrik.page.goto(`/bot/${target.id}`);
    const panel = await openBotSettings(fredrik.page, "Samarbete");
    const entry = panel.getByTestId("ask-entry").filter({ hasText: asker.name });
    await expect(entry).toContainText(`${asker.name} (Martins bot)`);
    await expect(entry.getByTestId("ask-entry-rule-select")).toHaveValue("allow");

    // The next question: straight through, no new card for Fredrik.
    await send(martin.page, `fråga ${target.name}: Andra frågan`);
    await expect(lastExchangeRow(martin.page)).toHaveAttribute("data-status", "answered", { timeout: 20_000 });
    await expect(martin.page.getByTestId("exchange-row")).toHaveCount(2);
    await fredrik.page.goto("/vantar");
    await expect(fredrik.page.getByTestId("pending-list")).toBeVisible();
    await expect(askCard(fredrik.page, "Andra frågan")).toHaveCount(0);
  } finally {
    await martin.context.close();
    await fredrik.context.close();
  }
});

test("Neka with a reason: the asker sees the reason", async ({ browser }) => {
  const { martin, fredrik, asker, target } = await twoPeople(browser);
  try {
    await martin.page.goto(`/bot/${asker.id}`);
    await send(martin.page, `fråga ${target.name}: Får jag se offerten?`);
    await openPending(fredrik.page);
    const card = askCard(fredrik.page, "Får jag se offerten?");
    await card.getByRole("button", { name: "Neka", exact: true }).click();
    await card.getByLabel(/Varför\?/).fill("Inte under bokslutet.");
    await card.getByRole("button", { name: "Neka frågan" }).click();
    await expect(card).toHaveCount(0);

    const row = lastExchangeRow(martin.page);
    await expect(row).toHaveAttribute("data-status", "declined", { timeout: 20_000 });
    await expect(row.getByTestId("exchange-status")).toHaveText("Avböjde");
    await expect(row.getByTestId("exchange-reason")).toHaveText("Fredrik sa nej: ”Inte under bokslutet.”");
    await expect(lastBotMessage(martin.page)).toContainText("Inte under bokslutet.", { timeout: 20_000 });
  } finally {
    await martin.context.close();
    await fredrik.context.close();
  }
});

test("policy Tar inte emot frågor: the colleague's bot is refused at once, with the reason", async ({ browser }) => {
  const { martin, fredrik, asker, target } = await twoPeople(browser);
  try {
    await fredrik.page.goto(`/bot/${target.id}`);
    const panel = await openBotSettings(fredrik.page, "Samarbete");
    await expect(panel.getByTestId("ask-explainer")).toContainText("dina verktyg och behörigheter");
    const none = panel.getByRole("radio", { name: /Tar inte emot frågor/ });
    await none.check();
    await expect(none).toBeChecked();
    // Stored: still chosen after a reload.
    await fredrik.page.reload();
    await expect(fredrik.page.getByTestId("chat-title")).toHaveText(target.name);
    await expect((await openBotSettings(fredrik.page, "Samarbete")).getByRole("radio", { name: /Tar inte emot frågor/ })).toBeChecked();

    await martin.page.goto(`/bot/${asker.id}`);
    await send(martin.page, `fråga ${target.name}: Hej?`);
    const row = lastExchangeRow(martin.page);
    await expect(row).toHaveAttribute("data-status", "refused", { timeout: 20_000 });
    await expect(row.getByTestId("exchange-status")).toHaveText("Nekades");
    await expect(row.getByTestId("exchange-reason")).toHaveText(`${target.name} (Fredriks bot) tar inte emot frågor från kollegors bots.`);
    await fredrik.page.goto("/vantar");
    await expect(fredrik.page.getByTestId("pending-list")).toBeVisible();
    await expect(askCard(fredrik.page, "Hej?")).toHaveCount(0);
  } finally {
    await martin.context.close();
    await fredrik.context.close();
  }
});

test("the list: add a colleague and a bot, change a rule, remove", async ({ browser }) => {
  const { martin, fredrik, asker, target } = await twoPeople(browser);
  try {
    await fredrik.page.goto(`/bot/${target.id}`);
    const panel = await openBotSettings(fredrik.page, "Samarbete");
    const form = panel.getByTestId("ask-entry-form");

    // Martin, all his bots, asked each time.
    await form.getByTestId("ask-entry-subject").selectOption({ label: "Martin – alla bots" });
    await form.getByTestId("ask-entry-rule").selectOption("ask_each");
    await form.getByTestId("ask-entry-add").click();
    const person = panel.getByTestId("ask-entry").filter({ hasText: "Martin – alla bots" });
    await expect(person.getByTestId("ask-entry-rule-select")).toHaveValue("ask_each");

    // One specific bot, allowed.
    await form.getByTestId("ask-entry-subject").selectOption({ label: `${asker.name} (Martins bot)` });
    await form.getByTestId("ask-entry-rule").selectOption("allow");
    await form.getByTestId("ask-entry-add").click();
    const bot = panel.getByTestId("ask-entry").filter({ hasText: asker.name });
    await expect(bot.getByTestId("ask-entry-rule-select")).toHaveValue("allow");
    await expect(panel.getByTestId("ask-entry")).toHaveCount(2);

    // Change the person's rule, then remove the bot entry; the hub has the same.
    await person.getByTestId("ask-entry-rule-select").selectOption("allow");
    await expect(person.getByTestId("ask-entry-rule-select")).toHaveValue("allow");
    await bot.getByTestId("ask-entry-remove").click();
    await expect(panel.getByTestId("ask-entry")).toHaveCount(1);
    const res = await fredrik.page.request.get(`/api/bots/${target.id}/ask-access`);
    const { access } = (await res.json()) as { access: { entries: { subject: { type: string }; rule: string }[] } };
    expect(access.entries).toEqual([expect.objectContaining({ subject: expect.objectContaining({ type: "user" }), rule: "allow" })]);

    // Policy Bara de i listan: Martin is listed (all bots, Tillåt), so his bot goes straight through.
    await panel.getByRole("radio", { name: /Bara de i listan/ }).check();
    await expect(panel.getByRole("radio", { name: /Bara de i listan/ })).toBeChecked();
    await martin.page.goto(`/bot/${asker.id}`);
    await send(martin.page, `fråga ${target.name}: Listad fråga`);
    await expect(lastExchangeRow(martin.page)).toHaveAttribute("data-status", "answered", { timeout: 20_000 });

    // Removing the last entry under Bara de i listan: refused at once.
    await idle(martin.page);
    await person.getByTestId("ask-entry-remove").click();
    await expect(panel.getByTestId("ask-entries-empty")).toBeVisible();
    await send(martin.page, `fråga ${target.name}: Olistad fråga`);
    const row = lastExchangeRow(martin.page);
    await expect(row).toHaveAttribute("data-status", "refused", { timeout: 20_000 });
    await expect(row.getByTestId("exchange-reason")).toHaveText(`${target.name} (Fredriks bot) tar bara emot frågor från bots som Fredrik har lagt till.`);
  } finally {
    await martin.context.close();
    await fredrik.context.close();
  }
});
