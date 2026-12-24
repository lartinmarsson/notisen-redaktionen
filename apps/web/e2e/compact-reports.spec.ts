import { expect, test, type Page } from "@playwright/test";
import type { RunReview, ToolCall } from "@redaktionen/shared";
import { signIn } from "./helpers";

const link = "https://notisen.example/ekonomi/arbetsmarknaden-vantas-starkas-under-nasta-ar";
const report = "Artikeln är publicerad på " + link + "\n\nSidan är inte verifierad än.\n\n" +
  "Detaljer om källan och prognosen.\n\n".repeat(26) + "Slut på rapporten.";
const handoff = {
  kind: "handoff",
  asker: { botName: "Nyhetsbevakaren", ownerName: "Martin" },
  question: "Nytt rikstips för bearbetning och publicering på Notisen.se.\n\nArbetsförmedlingens nya prognos.\n\n" + "Källunderlag. ".repeat(80),
  remaining: "Kontrollera den publicerade artikeln.", files: ["prognos.pdf"],
};

async function show(page: Page, entries: {
  trigger: string; text?: string; decision?: boolean; manual?: boolean; incoming?: boolean; steered?: boolean;
  review?: RunReview; steps?: number; failure?: string; runError?: string; createdAt?: string; toolsAt?: string;
  calls?: Partial<ToolCall>[]; fallbackNotice?: string; answer?: "missing" | "streaming" | "stopped" | "failed" | "superseded";
}[]) {
  const threadId = crypto.randomUUID();
  const messages = entries.map((entry, index) => ({
    id: crypto.randomUUID(), threadId, runId: crypto.randomUUID(), senderType: "bot", senderBotId: "",
    kind: entry.incoming ? "handoff" : "chat", status: "complete", files: [], replyToId: null, feedback: null,
    exchangeId: entry.incoming ? crypto.randomUUID() : null, text: entry.text ?? report, slack: null,
    createdAt: entry.createdAt ?? new Date(Date.now() - 15000 + index * 1000).toISOString(),
    reportDecision: entry.decision ? {
      question: "Hur går vi vidare?",
      options: [{ id: "apply", label: "Rätta" }, { id: "draft", label: "Förbered mejl" }],
    } : null,
  }));
  const runs = messages.map((message, index) => ({
    id: message.runId, threadId, status: entries[index]!.failure ? "failed" : "completed",
    exchangeId: message.exchangeId, createdAt: message.createdAt, startedAt: message.createdAt,
    triggerMessageId: message.exchangeId ? message.id : undefined, error: entries[index]!.runError ?? null,
    trigger: entries[index]!.trigger, manual: !!entries[index]!.manual,
    review: entries[index]!.review ?? null,
    ...(entries[index]!.fallbackNotice ? { fallbackFromModelName: "Modell A", modelName: "Modell B" } : {}),
  }));
  await page.routeWebSocket("**/ws", () => {});
  for (const [index, run] of runs.entries()) {
    if (!run.exchangeId) continue;
    const exchange = { ...handoff, id: run.exchangeId, status: run.status, question: messages[index]!.text };
    await page.route("**/api/exchanges/" + run.exchangeId, route => route.fulfill({ json: { exchange } }));
  }
  await page.route("**/api/bots/*/messages?*", route => {
    const botId = new URL(route.request().url()).pathname.split("/")[3]!;
    return route.fulfill({ json: {
      messages: messages.flatMap<object>((message, index) => {
        const answer = { ...message, senderBotId: botId };
        const entry = entries[index]!;
        if (entry.fallbackNotice) {
          const notice = { ...message, id: crypto.randomUUID(), senderType: "system", senderBotId: null,
            text: entry.fallbackNotice, createdAt: new Date(Date.parse(message.createdAt) - 100).toISOString() };
          if (entry.answer === "missing") return [notice];
          return [notice, { ...answer, status: entry.answer === "superseded" ? "complete" : entry.answer ?? "complete",
            superseded: entry.answer === "superseded" }];
        }
        if (!entries[index]?.steered) return [answer];
        const request = {
          ...message, id: crypto.randomUUID(), senderType: "user", steered: true, text: "Visa hela rapporten.",
          createdAt: new Date(Date.parse(message.createdAt) - 100).toISOString(),
        };
        return [request, answer];
      }),
      runs: runs.map(run => ({ ...run, botId })), approvals: [], nextBefore: null, nextAfter: null,
      toolCalls: messages.flatMap((message, index) => {
        const { calls, steps: count = calls?.length ?? 0, failure, toolsAt } = entries[index]!;
        return Array.from({ length: count }, (_, i) => ({
          id: crypto.randomUUID(), botId, runId: message.runId, tool: "web_search", toolClass: "read",
          categories: [], arguments: {}, outcome: failure && i === count - 1 ? "error" : "ok",
          error: i === count - 1 ? failure ?? null : null, errorCode: null, durationMs: 50,
          approvalId: null, connectorId: null, connectorName: null, exchangeId: null, code: null,
          createdAt: new Date(Date.parse(toolsAt ?? message.createdAt) + (i + 1) * 100).toISOString(),
          finishedAt: new Date(Date.parse(toolsAt ?? message.createdAt) + (i + 1) * 100 + 50).toISOString(),
          ...calls?.[i],
        }));
      }).sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    } });
  });
  await signIn(page, "Martin");
}

test("folds only exact fallback notices with their own completed answer present", async ({ page }) => {
  const cooldown = "Modell A är tillfälligt spärrad. Jag fortsätter med reservmodellen Modell B.";
  const http = "Modell A svarade inte (HTTP 503), så jag fortsätter med reservmodellen Modell B.";
  const offline = "Modell A svarade inte (kunde inte nås), så jag fortsätter med reservmodellen Modell B.";
  const ok = { trigger: "message", text: "Här är svaret.", fallbackNotice: cooldown };
  await show(page, [
    ok, { ...ok, fallbackNotice: http }, { ...ok, fallbackNotice: offline },
    { ...ok, answer: "missing" }, { ...ok, answer: "streaming" }, { ...ok, answer: "stopped" },
    { ...ok, answer: "failed" }, { ...ok, answer: "superseded" }, { ...ok, text: "" },
    { ...ok, fallbackNotice: http, failure: "Misslyckades" },
    { ...ok, fallbackNotice: http + " Kontrollera svaret." },
    { ...ok, fallbackNotice: offline.replace("Modell B", "Modell C") },
  ]);
  await expect(page.getByTestId("system-message")).toHaveText([
    cooldown, cooldown, cooldown, cooldown, cooldown, cooldown, http,
    http + " Kontrollera svaret.", offline.replace("Modell B", "Modell C"),
  ]);
});

test("only successful exact retries of finished reads clear the collapsed counter, keeping every row", async ({ page }) => {
  const fail: Partial<ToolCall> = { outcome: "error", errorCode: "tool_failed", error: "Läsningen misslyckades." };
  const search = { arguments: { query: "prognos", sida: 1 } };
  const fetch = { tool: "web_fetch", arguments: { url: link } };
  const write: Partial<ToolCall> = { tool: "hub__update_article", toolClass: "write", arguments: { id: "227193" } };
  const hidden = { tool: "web_fetch", arguments: { url: link + "?id=[dold]" } };
  const claimedRead: Partial<ToolCall> = { ...write, toolClass: "read", connectorId: crypto.randomUUID() };
  const base = { trigger: "handoff", incoming: true, text: "Granska källan." };
  const recovered = [
    { ...search, ...fail }, { arguments: { sida: 1, query: "prognos" } },
    { ...fetch, ...fail }, fetch,
  ];
  await show(page, [
    { ...base, calls: recovered, createdAt: "2026-12-17T11:50:00.000Z" },
    { ...base, createdAt: "2026-12-17T11:51:00.000Z", calls: [
      { ...search, ...fail }, { arguments: { query: "prognos", sida: 2 } },
      { ...fetch, ...fail, outcome: "refused", errorCode: "tool_blocked" }, fetch,
      { ...hidden, ...fail }, hidden,
      { ...write, ...fail }, write,
      { ...claimedRead, ...fail }, claimedRead,
      { ...fetch, ...fail, finishedAt: "2026-12-17T11:51:02.000Z" }, fetch,
      { ...fetch, ...fail },
    ] },
    { ...base, calls: [...recovered, search], failure: "Avbrutet", createdAt: "2026-12-17T11:52:00.000Z" },
  ]);
  const groups = page.getByTestId("tool-group");
  await expect(groups).toHaveCount(3);
  const first = groups.first();
  await expect(first).toContainText("4 steg");
  await expect(first).not.toContainText("fel");
  await expect(groups.nth(1)).toContainText("13 steg · 7 fel");
  await expect(groups.last()).toContainText("5 steg · 3 fel");
  await first.getByRole("button").click();
  await expect(first).toContainText("4 steg · 2 fel");
  await expect(first.getByTestId("tool-row")).toHaveCount(4);
});

test("a failed handoff without a final answer shows failed steps instead of perpetual activity", async ({ page }) => {
  await show(page, [{ trigger: "handoff", incoming: true, text: handoff.question, steps: 6, failure: "Sökningen misslyckades" }]);
  await expect(page.getByTestId("handoff-message").getByTestId("exchange-status")).toContainText("Misslyckades");
  const group = page.getByTestId("transcript").getByTestId("tool-group");
  await expect(group).toHaveAttribute("data-working", "false");
  await expect(group).toContainText("Misslyckades · 6 steg · 1 fel");
  await group.getByRole("button").click();
  await expect(group.getByTestId("tool-row")).toHaveCount(6);
  await expect(group).not.toContainText("Arbetar");
});

test("parallel handoffs from the same bot identify the failed run when tool groups arrive in reverse order", async ({ page }) => {
  // Both tasks came from Nyhetsbevakaren before either group started. The later
  // handoff finishes first, so sender and timeline order cannot identify the task.
  await show(page, [
    { trigger: "handoff", incoming: true, text: "Kontrollera prognosen.",
      createdAt: "2026-12-17T11:56:00.000Z", toolsAt: "2026-12-17T11:59:00.000Z", steps: 19,
      failure: "Sökningen misslyckades", runError: "Nyhetsuppdraget blev inte klart. Skapa utkast – mandatet är inaktuellt." },
    { trigger: "handoff", incoming: true, text: "Kontrollera artikelbilden.",
      createdAt: "2026-12-17T11:57:00.000Z", toolsAt: "2026-12-17T11:58:00.000Z", steps: 5 },
  ]);
  const transcript = page.getByTestId("transcript");
  const cards = transcript.getByTestId("handoff-message");
  await expect(cards).toHaveCount(2);
  await expect(cards.getByTestId("handoff-message-sender")).toContainText(["Nyhetsbevakaren", "Nyhetsbevakaren"]);
  await expect(cards.first().getByTestId("exchange-status")).toContainText("Misslyckades");
  await expect(cards.last().getByTestId("exchange-status")).toContainText("Klar");
  const groups = transcript.getByTestId("tool-group");
  await expect(groups).toHaveCount(2);
  const done = groups.first(), failed = groups.last();
  await expect(done).toContainText("Klar · 5 steg");
  await expect(done.getByTestId("tool-group-origin")).toContainText("Kontrollera artikelbilden");
  await expect(done.getByTestId("tool-group-origin")).toContainText("12:57");
  await expect(done.getByTestId("tool-group-error")).toHaveCount(0);
  await expect(failed).toContainText("Misslyckades · 19 steg · 1 fel");
  await expect(failed.getByTestId("tool-group-origin")).toContainText("Kontrollera prognosen");
  await expect(failed.getByTestId("tool-group-origin")).toContainText("12:56");
  await expect(failed.getByTestId("tool-group-error")).toBeVisible();
  await expect(failed.getByTestId("tool-group-error")).toContainText("Kunde inte skapa utkast. Stringer kunde inte bekräfta uppdraget.");
  await expect(groups.getByTestId("tool-row")).toHaveCount(0);
  await failed.getByRole("button").click();
  await expect(failed.getByTestId("tool-row")).toHaveCount(19);
  await expect(done.getByTestId("tool-row")).toHaveCount(0);
});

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

test("keeps a model interruption visible and the technical diagnosis available without folding write warnings", async ({ page }) => {
  const reason = "Uppdraget misslyckades: Modellen är tillfälligt spärrad hos leverantören (HTTP 429).";
  const uncertain = "Uppdraget misslyckades: Ändringen skickades men kunde inte bekräftas.";
  await show(page, [reason, uncertain].map(fallbackNotice => ({ trigger: "message", fallbackNotice, answer: "missing" as const })));
  const notice = page.getByText("Uppdraget avbröts.", { exact: false });
  await expect(notice).toBeVisible();
  await expect(page.getByText(reason)).toBeHidden();
  await expect(page.getByText(uncertain)).toBeVisible();
  await notice.click();
  await expect(page.getByText(reason)).toBeVisible();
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

test("news links give the local site and a short topic, including in a folded report", async ({ page }) => {
  const post = "https://www.facebook.com/LommaNytt/posts/123456789?ref=page";
  const article = "https://bodennytt.se/ekonomi/stegra-varslar-123456?ref=relay&test=a%2Fb#nyhet";
  const links = "Texten i [LommaNytts FB-inlägg](" + post + ") är rättad.\n\n" +
    "Läs [Stegra varslar](" + article + ").\n\n" +
    "[MalmöDirekt.se – Ny rubrik](https://malmodirekt.se/nyheter/gammal-rubrik-234567)";
  await show(page, [
    { trigger: "message", text: links },
    { trigger: "routine", text: post + "\n\n" + article + "\n\n" + "Detaljer. ".repeat(55) },
  ]);
  const bubbles = page.getByTestId("bot-bubble");
  for (const bubble of [bubbles.first(), bubbles.last()]) {
    await expect(bubble.getByRole("link", { name: "LommaNytts FB-inlägg", exact: true })).toHaveAttribute("href", post);
    const news = bubble.getByRole("link", { name: "BodenNytt.se – Stegra varslar", exact: true });
    await expect(news).toHaveAttribute("href", article);
    await expect(news.locator('[data-link-icon="local"]')).toBeVisible();
  }
  await expect(bubbles.first().getByRole("link").last()).toHaveText("MalmöDirekt.se – Ny rubrik");
  await bubbles.last().getByRole("button", { name: "Visa hela rapporten" }).click();
  await expect(bubbles.last().getByRole("link").last()).toHaveAttribute("href", article);
});

test("generic Facebook links use only an unambiguous page name beside the post", async ({ page }) => {
  const url = "https://www.facebook.com/123/posts/456?ref=page&key=a%2Fb";
  const generic = "[Sidans FB-inlägg](" + url + ")";
  const intro = "Rånartikeln är delad på Notisens sida med bild och sakligt referat, och länken ligger i första kommentaren.";
  await show(page, [
    { trigger: "message", text: intro + " " + generic },
    { trigger: "message", text: "Publicerat på **BodenNytts Facebooksida**.\n\n" + generic },
    { trigger: "message", text: "På Notisens sida och MalmöDirekts sida. " + generic },
    { trigger: "message", text: generic },
    { trigger: "message", text: intro + " [Läs referatet](" + url + ")" },
    { trigger: "message", text: intro + " " + generic.replace("/123/", "/LommaNytt/") },
    { trigger: "message", text: intro + " " + generic.replace("facebook.com", "facebook.com.example.org") },
    { trigger: "message", text: intro + " " + generic.replace("?ref=", "?comment_id=1&ref=") },
  ]);
  const links = page.getByTestId("bot-bubble").getByRole("link");
  await expect(links).toHaveText([
    "Notisen.se – FB-inlägg", "BodenNytt.se – FB-inlägg", "Facebook-inlägg", "Facebook-inlägg",
    "Läs referatet", "LommaNytt.se – FB-inlägg", "Sidans FB-inlägg", "Facebook-kommentar",
  ]);
  const post = links.first();
  await expect(post).toHaveAttribute("href", url);
  await expect(post).toHaveAttribute("title", url);
  await expect(post.locator('[data-link-icon="facebook"]')).toHaveAttribute("aria-hidden", "true");
  await expect(links.nth(6).locator('[data-link-icon="facebook"]')).toHaveCount(0);
});

test("chat uses local link icons and keeps names, destinations and narrow screens intact", async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const external: string[] = [];
  await page.route(url => /^https?:$/.test(url.protocol) && url.origin !== origin, route => {
    external.push(route.request().url());
    return route.abort();
  });
  const facebook = "https://www.facebook.com/123/posts/456";
  const bare = "https://www.facebook.com/123/posts/pfbid" + "A".repeat(90);
  const slack = "https://app.slack.com/archives/C0123456789/p1234567890123456";
  const text = [
    "[LommaNytts FB-inlägg](" + facebook + ")", bare,
    "[Felanmälan i Slack](" + slack + ")",
    "[Arbetsförmedlingens prognos](" + link + ")",
    "[Annan domän](https://facebook.com.example.org/123/posts/456)",
    "[Användarnamn](https://facebook.com@evil.example/123/posts/456)",
  ].join("\n\n");
  await show(page, [{ trigger: "message", text }]);
  await page.setViewportSize({ width: 360, height: 800 });
  const bubble = page.getByTestId("bot-bubble");
  const named = (name: string) => bubble.getByRole("link", { name, exact: true });
  const fbIcon = '[data-link-icon="facebook"]';
  const post = named("LommaNytts FB-inlägg");
  await expect(post).toHaveAttribute("href", facebook);
  await expect(post.locator(fbIcon)).toHaveAttribute("aria-hidden", "true");
  const shortened = named("Facebook-inlägg");
  await expect(shortened).toHaveAttribute("href", bare);
  await expect(shortened).toHaveAttribute("title", bare);
  await expect(shortened.locator(fbIcon)).toBeVisible();
  await expect(named("Felanmälan i Slack")).toHaveAttribute("href", slack);
  await expect(named("Felanmälan i Slack").locator('[data-link-icon="slack"]')).toHaveAttribute("aria-hidden", "true");
  const source = named("Arbetsförmedlingens prognos");
  await expect(source).toHaveAttribute("href", link);
  await expect(source.locator('[data-link-icon]:not([data-link-icon="facebook"], [data-link-icon="slack"])')).toBeVisible();
  for (const name of ["Annan domän", "Användarnamn"]) {
    await expect(named(name)).toBeVisible();
    await expect(named(name).locator(fbIcon)).toHaveCount(0);
  }
  await expect(bubble.locator(fbIcon)).toHaveCount(2);
  expect(await bubble.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth)).toBe(true);
  expect(external).toEqual([]);
});

test("a long HTTP 429 review stays readable without sideways scrolling on desktop or mobile", async ({ page }) => {
  const note = "Granskning misslyckades med HTTP 429. Försök igen senare. Referens " + "x".repeat(360) + ". Slut på felet.";
  const reviewerModelName = "Granskare-" + "m".repeat(250);
  const review: RunReview = {
    status: "error", note, reviewerModelId: crypto.randomUUID(), reviewerModelName, reviewerProviderName: "Test",
    answerProviderName: "Test", independence: "vendor", answerVendor: "A", reviewerVendor: "B",
    remarks: [], corrected: false, costUsd: 0,
  };
  await show(page, [{ trigger: "message", text: "Artikeln är uppdaterad.", review }]);
  const toggle = page.getByTestId("review-line-toggle");
  const label = page.getByTestId("review-line-text");
  const facts = page.getByTestId("review-facts");
  const assertNoHorizontalScroll = async () => {
    const sizes = await page.getByTestId("transcript").evaluate(transcript => {
      function measure(el: Element) {
        el.scrollLeft = 100;
        const moved = el.scrollLeft;
        el.scrollLeft = 0;
        return { overflow: el.scrollWidth - el.clientWidth, moved };
      }
      return { transcript: measure(transcript), document: measure(document.scrollingElement!) };
    });
    expect(sizes).toEqual({ transcript: { overflow: 0, moved: 0 }, document: { overflow: 0, moved: 0 } });
  };
  for (const width of [1366, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(label).toHaveText(/^Kunde inte granskas/);
    expect((await label.innerText()).length).toBeLessThan(60);
    await expect(facts).toBeHidden();
    await assertNoHorizontalScroll();
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(facts).toBeVisible();
    await expect(facts).toContainText(note);
    await expect(facts.getByTestId("review-reviewer")).toContainText(reviewerModelName);
    for (const text of [note, reviewerModelName]) {
      const paragraph = facts.getByText(text);
      await expect(paragraph).toBeVisible();
      expect(await paragraph.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true);
    }
    await assertNoHorizontalScroll();
    await toggle.click();
  }
});
