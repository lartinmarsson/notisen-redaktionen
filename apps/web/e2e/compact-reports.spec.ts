import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./helpers";

const link = "https://notisen.example/ekonomi/arbetsmarknaden-vantas-starkas-under-nasta-ar";
const report = "Artikeln är publicerad på " + link + "\n\nSidan är inte verifierad än.\n\n" +
  "Detaljer om källan och prognosen.\n\n".repeat(26) + "Slut på rapporten.";
const handoff = {
  id: crypto.randomUUID(), status: "completed", kind: "handoff",
  asker: { botName: "Nyhetsbevakaren", ownerName: "Martin" },
  question: "Nytt rikstips för bearbetning och publicering på Notisen.se.\n\nArbetsförmedlingens nya prognos.\n\n" + "Källunderlag. ".repeat(80),
  remaining: "Kontrollera den publicerade artikeln.", files: ["prognos.pdf"],
};

async function show(page: Page, entries: {
  trigger: string; text?: string; decision?: boolean; manual?: boolean; incoming?: boolean; steered?: boolean;
}[]) {
  const threadId = crypto.randomUUID();
  const messages = entries.map((entry, index) => ({
    id: crypto.randomUUID(), threadId, runId: crypto.randomUUID(), senderType: "bot", senderBotId: "",
    kind: entry.incoming ? "handoff" : "chat", status: "complete", files: [], replyToId: null, feedback: null,
    exchangeId: entry.incoming ? handoff.id : null, text: entry.text ?? report, slack: null,
    createdAt: new Date(Date.now() - 15000 + index * 1000).toISOString(),
    reportDecision: entry.decision ? {
      question: "Hur går vi vidare?",
      options: [{ id: "apply", label: "Rätta" }, { id: "draft", label: "Förbered mejl" }],
    } : null,
  }));
  const runs = messages.map((message, index) => ({
    id: message.runId, threadId, status: "completed", trigger: entries[index]!.trigger, manual: !!entries[index]!.manual,
  }));
  await page.routeWebSocket("**/ws", () => {});
  await page.route("**/api/exchanges/" + handoff.id, route => route.fulfill({ json: { exchange: handoff } }));
  await page.route("**/api/bots/*/messages?*", route => {
    const botId = new URL(route.request().url()).pathname.split("/")[3]!;
    return route.fulfill({ json: {
      messages: messages.flatMap((message, index) => {
        const answer = { ...message, senderBotId: botId };
        if (!entries[index]?.steered) return [answer];
        const request = {
          ...message, id: crypto.randomUUID(), senderType: "user", steered: true, text: "Visa hela rapporten.",
          createdAt: new Date(Date.parse(message.createdAt) - 100).toISOString(),
        };
        return [request, answer];
      }),
      runs: runs.map(run => ({ ...run, botId })), toolCalls: [], approvals: [], nextBefore: null, nextAfter: null,
    } });
  });
  await signIn(page, "Martin");
}

test("the handoff and result open independently, with the original link and files intact", async ({ page }) => {
  await show(page, [{ trigger: "handoff", incoming: true, text: handoff.question }, { trigger: "handoff" }]);
  await page.setViewportSize({ width: 360, height: 800 });
  const card = page.getByTestId("handoff-message");
  await expect(card).toContainText("Nyhetsbevakaren");
  await expect(card.getByTestId("exchange-status")).toContainText("Klar");
  await expect(card.getByTestId("work-preview")).toContainText("Arbetsförmedlingens nya prognos.");
  await expect(card.getByTestId("work-preview")).not.toContainText("för bearbetning");
  await expect(card.getByTestId("handoff-message-summary")).toHaveCount(0);
  const bubble = page.getByTestId("bot-bubble");
  await expect(bubble.getByRole("link", { name: "notisen.example" })).toHaveAttribute("href", link);
  await expect(bubble).toContainText("Sidan är inte verifierad än.");
  await expect(bubble).not.toContainText("Slut på rapporten.");
  expect(await bubble.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);

  const toggle = bubble.getByRole("button");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(toggle).toBeInViewport();
  await expect(bubble).toContainText("Slut på rapporten.");
  await expect(bubble.getByRole("link")).toHaveText(link);
  await toggle.click();
  await card.getByRole("button", { name: "Visa hela underlaget" }).click();
  await expect(card.getByTestId("handoff-message-summary")).toHaveText(handoff.question);
  await expect(card.getByTestId("handoff-message-remaining")).toHaveText(handoff.remaining);
  await expect(card.getByTestId("handoff-files")).toContainText("prognos.pdf");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
});

test("only long automatic answers are folded, leaving manual answers and owner decisions visible", async ({ page }) => {
  await show(page, [
    { trigger: "routine" }, { trigger: "routine", manual: true }, { trigger: "message" },
    { trigger: "handoff", text: "Publicerat." }, { trigger: "routine", decision: true },
    { trigger: "handoff", steered: true },
  ]);
  const bubbles = page.getByTestId("bot-bubble");
  await expect(page.getByRole("button", { name: "Visa hela rapporten" })).toHaveCount(1);
  await expect(bubbles.nth(0)).not.toContainText("Slut på rapporten.");
  for (const index of [1, 2, 4, 5]) await expect(bubbles.nth(index)).toContainText("Slut på rapporten.");
  await expect(bubbles.nth(3)).toHaveText("Publicerat.");
  await expect(page.getByTestId("report-decision").getByRole("button")).toHaveCount(2);
});
