import { and, eq, isNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import type { DbOrTx } from "../db/client.js";
import { bots, messages, reportCases, runs, threads } from "../db/schema.js";
import { sha256 } from "../lib/crypto.js";

// Only complete, unconditional commands can take the shortcut. Anything
// containing a condition, a quote, another target or a question stays in chat.
export function reportTakedown(text: string) {
  const command = text.normalize("NFC").trim().toLowerCase().replace(/ +/g, " ").replace(/[.!]+$/u, "");
  const match = /^(?:avpublicera|(?:ta|plocka) (?:ner|ned|bort)) (?:den här )?artikeln(?: (?:direkt|nu|omgående|genast|snabbt))?(.*)$/u.exec(command);
  if (!match) return null;
  if (!match[1]) return "article";
  if (/^ och be (?:rille|relay) (?:att )?(?:avpublicera|ta (?:bort|ned|ner))(?: (?:det|(?:(?:facebook|fb)[ -]?)?(?:inlägget|posten)))?(?: också)?$/u.test(match[1]) ||
      /^(?: och| även) (?:på |från )?(?:facebook|fb)(?:[ -]?(?:inlägget|posten))?$/u.test(match[1])) return "both";
  return null;
}

// Only the run created in the transaction which accepted Other can use the
// snapshot. Repeating the message, even in reply to the card, is not a decision.
export async function reportContext(db: DbOrTx, runId: string) {
  const card = alias(messages, "report_decision_card");
  const [entry] = await db.select({
    ownerId: reportCases.ownerId, botId: reportCases.botId, articleId: reportCases.articleId,
    reportId: reportCases.reportId, payload: reportCases.payload, decision: card.reportDecision,
    text: messages.text, reviewRunId: reportCases.runId,
  }).from(runs)
    .innerJoin(threads, and(eq(threads.id, runs.threadId), eq(threads.type, "private")))
    .innerJoin(bots, and(eq(bots.id, runs.botId), eq(bots.archived, false)))
    .innerJoin(messages, and(eq(messages.id, runs.triggerMessageId), eq(messages.runId, runs.id),
      eq(messages.threadId, runs.threadId), eq(messages.senderUserId, bots.ownerId)))
    .innerJoin(card, and(eq(card.id, messages.replyToId), eq(card.threadId, runs.threadId),
      eq(card.senderBotId, runs.botId), eq(card.senderType, "bot")))
    .innerJoin(reportCases, and(eq(reportCases.messageId, card.id), eq(reportCases.runId, card.runId),
      eq(reportCases.ownerId, bots.ownerId), eq(reportCases.botId, runs.botId)))
    .where(and(eq(runs.id, runId), eq(runs.trigger, "message"), isNull(runs.groupId),
      eq(messages.senderType, "user"), eq(messages.kind, "chat"), eq(messages.superseded, false),
      isNull(messages.slack), eq(reportCases.phase, "done")));
  if (!entry?.reportId || entry.decision?.selected !== "other") return null;
  const { payload, reportId, ownerId, botId } = entry;
  const a = payload.snapshot?.article;
  if (!payload.reviewOnly || payload.choice !== "other" || payload.decisionRunId !== runId ||
      payload.instructionHash !== sha256(entry.text) || !a || a.id !== entry.articleId ||
      !/^\d+$/u.test(a.externalId) || !z.string().datetime({ offset: true }).safeParse(a.updatedAt).success) return null;
  return { ownerId, botId, reportId, version: a.updatedAt, article: { id: a.id, url: a.url, externalId: a.externalId },
    reviewRunId: entry.reviewRunId, order: reportTakedown(entry.text) };
}

export function reportContextPrompt(c: NonNullable<Awaited<ReturnType<typeof reportContext>>>) {
  return [
    `[Ärendekoppling från Stringer, Övrigt. HUB-anmälan ${c.reportId}, artikel ${c.article.id} (${c.article.externalId}), version ${c.version}.`,
    "Läs anmälan och artikeln i HUB. Kontrollera identitet, version och aktuell status. Ändra inget vid fel artikel eller ny version.",
    "Följ ägarens ord nedan, även villkor och avgränsningar. Frågor och förslag är inga order.",
    "En uttrycklig order att ta ned artikeln är ett publiceringsbeslut. Avpublicera med hub__article_publish (artikelns id, published=false) och läs tillbaka även om sakfrågan är oklar. Kräv belägg för ändrade sakuppgifter.",
    "Om ägaren också beställt borttagning på Facebook, be Relay-kollegan via ask_bot efter verifierad avpublicering att ta bort enbart artikelns Facebookinlägg. Kontrollera utfallet. Redovisa kort vad som är bekräftat per kanal.]",
    "Ägarens meddelande följer.",
    "",
  ].join("\n");
}
