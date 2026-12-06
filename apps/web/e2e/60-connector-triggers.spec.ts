import { expect, type Locator, type Page, test } from "@playwright/test";
import { apiBot } from "./collab-helpers";
import { addConnector, addToolModel, adminConnector, connectNoAuth, connectorName, reviewTool, setAccess } from "./connector-helpers";
import { type FakeMail, startFakeMcp } from "./fake-mcp";
import { startFakeOpenAI } from "./fake-openai";
import { openDetails, signIn, unique } from "./helpers";
import { automationRow } from "./automation-helpers";

/**
 * Milestone 7 step C: "Nytt mejl" (R-08) against the fake MCP's list_mail, set up as in the hub README's worked
 * example. The admin's "Källa för triggers" with Testa; the owner's form (and what it says without a source);
 * the first poll only notes what is there ("Bevakar från"); Kör nu fires a new matching mail into the thread
 * as outside data; the history, the poll log, pause and resume; three failures pause it; a removed source
 * pauses it as not pollable.
 */

test.setTimeout(150_000);

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

function mail(id: string, subject: string, from: [string, string], date: string): FakeMail {
  return { id, subject, from: { name: from[0], email: from[1] }, date, snippet: `Hej! Det gäller ${subject.toLowerCase()}.`, folder: "INBOX", webLink: `https://mail.example.com/${id}` };
}

const ANNA: [string, string] = ["Anna Andersson", "anna@leverantor.se"];

async function openNewMail(page: Page, panel: Locator): Promise<Locator> {
  await panel.getByTestId("automation-list").getByTestId("new-event").click();
  await page.getByTestId("new-mail-trigger").click();
  return page.getByRole("dialog", { name: "Nytt mejl" });
}

test("mail trigger: admin source with Testa, owner creates it, baseline, a new mail fires, polls, pause, failures, not pollable", async ({ page }) => {
  const mcp = await startFakeMcp({ triggerTools: true });
  // A plain answering model (the demo model acts on words in the hub's own run text).
  const openai = await startFakeOpenAI();
  mcp.mailbox.push(mail("m1", "Faktura 1001", ANNA, minutesAgo(120)), mail("m2", "Lunch på fredag", ["Kalle Kollega", "kalle@notisen.se"], minutesAgo(90)));
  try {
    await signIn(page, "Martin");
    const name = connectorName("Mejlen");
    const { id: connectorId } = await addConnector(page.request, { name, url: mcp.mcpUrl });
    await connectNoAuth(page.request, connectorId);
    await reviewTool(page.request, connectorId, "list_mail", "read");
    const bot = await apiBot(page.request, "Fakturavakten", await addToolModel(page.request, openai.baseUrl));
    await setAccess(page.request, bot.id, connectorId, "read");
    await page.goto(`/bot/${bot.id}`);

    // No source yet: the owner is told plainly; an admin gets the way there.
    let panel = await openDetails(page, "Automatik");
    let dialog = await openNewMail(page, panel);
    await expect(dialog.getByTestId("connector-trigger-no-source")).toContainText("En admin behöver först ställa in en källa för mejl");
    await dialog.getByTestId("connector-trigger-setup-link").click();

    // Admin: Kopplingar → Källa för triggers, the README's mapping; Testa shows what it finds.
    const settings = page.getByTestId("settings-dialog");
    await expect(settings.getByTestId("connectors-admin")).toBeVisible();
    const card = adminConnector(settings, name);
    await card.getByTestId("trigger-sources-toggle").click();
    const form = card.getByTestId("trigger-source-form");
    await expect(card.getByTestId("trigger-source-help")).toContainText("{{since}}");
    await form.getByTestId("trigger-source-tool").selectOption("list_mail");
    await form.getByTestId("trigger-source-args").fill('{"since": "{{since}}", "folder": "{{folder}}"}');
    // A wrong list path first: the hub's error, in Swedish.
    await form.getByTestId("trigger-source-path-items").fill("mejlen");
    await form.getByTestId("trigger-source-path-id").fill("id");
    await form.getByTestId("trigger-source-test").click();
    await expect(form.getByTestId("trigger-source-test-error")).toBeVisible();
    await expect(form.getByTestId("trigger-source-test-error")).toHaveAttribute("data-code", "no_items");
    const paths: Record<string, string> = { items: "messages", title: "subject", from: "from", time: "date", snippet: "snippet", folder: "folder", link: "webLink" };
    for (const [key, value] of Object.entries(paths)) await form.getByTestId(`trigger-source-path-${key}`).fill(value);
    await form.getByTestId("trigger-source-test").click();
    await expect(form.getByTestId("trigger-source-test-summary")).toHaveText("2 poster hittades.");
    const rows = form.getByTestId("trigger-source-test-item");
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: "Faktura 1001" })).toContainText("Anna Andersson <anna@leverantor.se>");
    await expect(rows.filter({ hasText: "Faktura 1001" })).toContainText("INBOX");
    await form.getByTestId("trigger-source-save").click();
    await expect(form.getByTestId("trigger-source-ok")).toHaveText("Källan sparades.");
    await expect(card.getByTestId("trigger-sources-summary")).toContainText("nytt mejl via list_mail");

    // The owner: Nytt mejl, with the README's filter.
    await page.goto(`/bot/${bot.id}`);
    panel = await openDetails(page, "Automatik");
    dialog = await openNewMail(page, panel);
    const triggerName = unique("Leverantörsfakturor");
    await expect(dialog.getByTestId("connector-trigger-connector")).toHaveValue(connectorId);
    await dialog.getByTestId("connector-trigger-name").fill(triggerName);
    await dialog.getByTestId("connector-trigger-task").fill("Sammanfatta nya fakturor och föreslå nästa steg.");
    await dialog.getByTestId("connector-trigger-from").fill("leverantor.se");
    await dialog.getByTestId("connector-trigger-subject").fill("faktura");
    await expect(dialog.getByTestId("connector-trigger-interval")).toHaveValue("15");
    await expect(dialog.getByTestId("connector-trigger-mode-hint")).toContainText("i en körning");
    await dialog.getByTestId("connector-trigger-mode").getByRole("radio", { name: "En körning per mejl" }).click();
    await expect(dialog.getByTestId("connector-trigger-mode-hint")).toContainText("En körning per mejl");
    await dialog.getByTestId("connector-trigger-mode").getByRole("radio", { name: "Alla i en körning" }).click();
    await dialog.getByTestId("connector-trigger-save").click();
    await expect(dialog).toBeHidden();
    const listRow = automationRow(panel.getByTestId("automation-list"), triggerName);
    await expect(listRow.getByTestId("automation-when")).toContainText(`Nytt mejl i ${name} från ”leverantor.se”, med ”faktura” i ämnet (kollar var 15:e minut)`);

    // The first poll (the hub's own, right after creating) only notes what is there.
    await listRow.getByTestId("automation-open").click();
    const detail = page.getByTestId("automation-detail");
    await expect(detail.getByTestId("connector-last-poll")).toHaveAttribute("data-outcome", "baseline", { timeout: 30_000 });
    await expect(detail.getByTestId("connector-watching-since")).not.toContainText("Första kontrollen");
    await expect(detail.getByTestId("connector-trigger-history")).toHaveCount(0);

    // A new invoice and a newsletter: Kör nu fires the invoice only, into the thread as outside data.
    mcp.mailbox.push(mail("m3", "Faktura 1002 från Leverantören", ANNA, new Date().toISOString()), mail("m4", "Nyhetsbrev december", ["Nyheter", "info@nyheter.se"], new Date().toISOString()));
    await detail.getByTestId("detail-run-now").click();
    await expect(page.getByRole("status").filter({ hasText: "1 nytt mejl – boten börjar arbeta." })).toBeVisible();
    const event = detail.getByTestId("connector-trigger-event-row").first();
    await expect(event.getByTestId("connector-item")).toHaveCount(1);
    await expect(event.getByTestId("connector-item")).toContainText("Faktura 1002 från Leverantören");
    await expect(event).toHaveAttribute("data-status", "completed", { timeout: 20_000 });
    const message = page.getByTestId("connector-trigger-message").last();
    await expect(message).toContainText(`Nytt mejl · ${triggerName}`);
    await expect(message.getByTestId("tainted")).toHaveText("Innehåll utifrån");
    await expect(message.getByTestId("connector-item")).toContainText("Från Anna Andersson <anna@leverantor.se>");
    // Behind the open sheet (aria-hidden): by element, not role.
    await expect(message.getByTestId("connector-item").locator("a")).toHaveAttribute("href", "https://mail.example.com/m3");

    // Visa kontroller: counts and codes, newest first.
    await detail.getByTestId("connector-polls-toggle").click();
    const polls = detail.getByTestId("connector-poll-row");
    await expect(polls.first()).toHaveAttribute("data-outcome", "ok");
    await expect(polls.first()).toContainText("Kör nu");
    await expect(polls.first()).toContainText("1 startade");
    await expect(polls.first()).toContainText("1 matchade inte");
    await expect(polls.last()).toHaveAttribute("data-outcome", "baseline");

    // Pause and resume.
    await detail.getByTestId("detail-toggle").click();
    await expect(detail.getByTestId("status")).toHaveText("Pausad");
    await expect(detail.getByTestId("detail-run-now")).toHaveCount(0);
    await expect(detail.getByTestId("connector-next-poll")).toHaveText("Ingen – bevakningen är pausad");
    await expect(detail.getByTestId("automation-attention-reason")).toHaveCount(0);
    await detail.getByTestId("detail-toggle").click();
    await expect(detail.getByTestId("status")).toHaveText("Aktiv");
    // Resuming polls again right away (the hub's own poll): wait for it, so what follows is ours.
    const ownPoll = async () => {
      await expect(polls.first()).not.toContainText("Kör nu", { timeout: 30_000 });
      await expect(polls.first()).toHaveAttribute("data-outcome", "ok");
    };
    await ownPoll();

    // The service fails three times in a row: paused, with the reason; its own text is never shown.
    mcp.listMode = "error";
    const failed = detail.locator('[data-testid="connector-poll-row"][data-outcome="failed"]');
    for (let i = 1; i <= 3; i++) {
      await detail.getByTestId("detail-run-now").click();
      await expect(failed).toHaveCount(i);
    }
    await expect(detail.getByTestId("status")).toHaveText("Pausad");
    await expect(detail.getByTestId("automation-attention-reason")).toContainText("Pausad efter tre misslyckade försök i rad.");
    await expect(failed.first().getByTestId("connector-poll-error")).toBeVisible();
    await expect(page.locator("body")).not.toContainText("Tjänsten är nere");

    // Väntar på dig: the paused watch, with the hub's reason; Återuppta there once the service is back.
    mcp.listMode = "structured";
    await page.goto("/vantar");
    const inbox = page.getByTestId("pending-list").getByTestId("inbox-trigger-paused").filter({ hasText: triggerName });
    await expect(inbox).toHaveAttribute("data-reason", "failures");
    await expect(inbox).toContainText(`Nytt mejl: ”${triggerName}” pausades`);
    await expect(inbox.getByTestId("inbox-trigger-reason")).not.toBeEmpty();
    await expect(inbox.getByTestId("inbox-trigger-open")).toHaveAttribute("href", `/bot/${bot.id}?flik=automatik`);
    await inbox.getByTestId("inbox-trigger-resume").click();
    await expect(inbox).toHaveCount(0);

    // Resumed; then the admin removes the source: Kör nu pauses it as not pollable.
    await page.goto(`/bot/${bot.id}`);
    panel = await openDetails(page, "Automatik");
    await automationRow(panel.getByTestId("automation-list"), triggerName).getByTestId("automation-open").click();
    await expect(detail.getByTestId("status")).toHaveText("Aktiv");
    await expect(detail.getByTestId("automation-attention-reason")).toHaveCount(0);
    await detail.getByTestId("connector-polls-toggle").click();
    await ownPoll();
    expect((await page.request.delete(`/api/admin/connectors/${connectorId}/trigger-sources/mail`)).status()).toBe(200);
    await detail.getByTestId("detail-run-now").click();
    await expect(detail.getByTestId("automation-attention-reason")).toContainText(`Pausad: ${name} går inte att kontrollera just nu.`);
    await expect(detail.getByTestId("status")).toHaveText("Pausad");
    await expect(polls.first()).toHaveAttribute("data-outcome", "refused");
    await expect(polls.first().getByTestId("connector-poll-error")).toContainText("kopplingen har ingen källa för triggers");
  } finally {
    await mcp.stop();
    await openai.close();
  }
});

test("file trigger: Ny fil with a name pattern, baseline, a new PDF fires into the thread", async ({ page }) => {
  const mcp = await startFakeMcp({ triggerTools: true });
  const openai = await startFakeOpenAI();
  const file = (fileId: string, name: string, modifiedTime: string) => ({
    fileId,
    name,
    modifiedTime,
    owner: "Anna Andersson",
    folder: "Avtal",
    url: `https://drive.example.com/${fileId}`,
  });
  mcp.files.push(file("f1", "Hyresavtal 2025.pdf", minutesAgo(120)), file("f2", "Anteckningar.txt", minutesAgo(60)));
  try {
    await signIn(page, "Martin");
    const name = connectorName("Filerna");
    const { id: connectorId } = await addConnector(page.request, { name, url: mcp.mcpUrl });
    await connectNoAuth(page.request, connectorId);
    await reviewTool(page.request, connectorId, "list_files", "read");
    // The source over the API (the admin UI is covered above): {{sinceUnix}} alone becomes a number.
    const put = await page.request.put(`/api/admin/connectors/${connectorId}/trigger-sources/file`, {
      data: {
        tool: "list_files",
        arguments: { modifiedAfter: "{{sinceUnix}}" },
        paths: { items: "files", id: "fileId", title: "name", from: "owner", time: "modifiedTime", folder: "folder", link: "url" },
      },
    });
    expect(put.status(), await put.text()).toBe(200);
    const bot = await apiBot(page.request, "Avtalsvakten", await addToolModel(page.request, openai.baseUrl));
    await setAccess(page.request, bot.id, connectorId, "read");
    await page.goto(`/bot/${bot.id}`);

    const panel = await openDetails(page, "Automatik");
    await panel.getByTestId("automation-list").getByTestId("new-event").click();
    await page.getByTestId("new-file-trigger").click();
    const dialog = page.getByRole("dialog", { name: "Ny fil" });
    const triggerName = unique("Nya avtal");
    await dialog.getByTestId("connector-trigger-name").fill(triggerName);
    await dialog.getByTestId("connector-trigger-task").fill("Sammanfatta avtalet.");
    await dialog.getByTestId("connector-trigger-pattern").fill("*.pdf");
    await dialog.getByTestId("connector-trigger-folder").fill("Avtal");
    await dialog.getByTestId("connector-trigger-save").click();
    await expect(dialog).toBeHidden();
    const listRow = automationRow(panel.getByTestId("automation-list"), triggerName);
    await expect(listRow.getByTestId("automation-when")).toContainText(`Ny fil i ${name} i ”Avtal”, som heter ”*.pdf”`);

    await listRow.getByTestId("automation-open").click();
    const detail = page.getByTestId("automation-detail");
    await expect(detail.getByTestId("connector-last-poll")).toHaveAttribute("data-outcome", "baseline", { timeout: 30_000 });

    // A new PDF and a new text file: only the PDF fires.
    mcp.files.push(file("f3", "Leasingavtal bil.pdf", new Date().toISOString()), file("f4", "Inköpslista.txt", new Date().toISOString()));
    await detail.getByTestId("detail-run-now").click();
    await expect(page.getByRole("status").filter({ hasText: "1 ny fil – boten börjar arbeta." })).toBeVisible();
    const event = detail.getByTestId("connector-trigger-event-row").first();
    await expect(event.getByTestId("connector-item")).toHaveCount(1);
    await expect(event.getByTestId("connector-item")).toContainText("Leasingavtal bil.pdf");
    await expect(event).toHaveAttribute("data-status", "completed", { timeout: 20_000 });
    const message = page.getByTestId("connector-trigger-message").last();
    await expect(message).toContainText(`Ny fil · ${triggerName}`);
    await expect(message).toContainText("En ny fil matchade bevakningen.");
    await expect(message.getByTestId("tainted")).toHaveText("Innehåll utifrån");
    await expect(message.getByTestId("connector-item").locator("a")).toHaveAttribute("href", "https://drive.example.com/f3");
  } finally {
    await mcp.stop();
    await openai.close();
  }
});
