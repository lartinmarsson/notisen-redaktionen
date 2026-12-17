import { and, eq, gte, inArray, isNull, ne, notExists, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { DbOrTx } from "../db/client.js";
import { messages, runs, threads } from "../db/schema.js";

export const CHECKLIST_PREFIX = "Slutkontroll för artiklar: ";

// Only a complete, standing instruction can introduce a list. Never search for a
// heading inside pasted material or carry arbitrary introductory prose forward.
const preamble = /^hur ska vi få dig att förstå (?:detta|det här) så (?:det alltid granska[rs] och analyseras|du alltid granskar och analyserar)\?$/iu;
const headings = [
  /^när du (?:skapar|skriver) en artikel (?:så )?ska (?:ju )?(?:sista saken|det sista) du kontrolle{1,2}rar alltid vara[.:]?$/iu,
  /^(?:(?:när du (?:skapar|skriver)|innan du publicerar) en artikel|inför publicering) (?:så )?ska du alltid (?:kontrollera|kolla)(?: följande)?[.:]?$/iu,
  /^kontrollera alltid (?:följande )?(?:innan du publicerar en artikel|inför publicering)[.:]?$/iu,
];

// Match every item in full, once per topic. "Just nu" is a front-page label
// and the duration limits the placement, not how long to remember the checks.
const checks = [
  /^har jag valt (?:rätt|en relevant) (?:huvud)?bild[?.]$/iu,
  /^ska (?:denna|den|artikeln) (?:läggas upp|ligga|visas) som just nu eller toppnyhet\?(?: \(vi vill aldrig ha (?:en )?toppnyhet liggandes? längre än (?:[1-9]\d? ?h|(?:1|en) timme|[2-9] timmar)(?: tills vi byter)?\)\.?)?$/iu,
  /^har jag valt (?:rätt rubrik|en rubrik som får (?:folk|läsarna) att vilja (?:klicka in och )?läsa)[?.]$/iu,
  /^har jag (?:kontrollerat|verifierat) (?:källorna|originalkällan|uppgifterna mot originalkällan)[?.]$/iu,
  /^har jag (?:kontrollerat|verifierat) (?:bildrättigheterna|fotografens namn|bildtexten)[?.]$/iu,
  /^har jag (?:kontrollerat ingressen|skrivit en tydlig ingress)[?.]$/iu,
];

export function editorialChecklist(raw: string): string | undefined {
  if (raw.length > 1000 || !raw.includes("\n")) return;
  const lines = raw.normalize("NFC").split(/\r?\n/).map(line => line.replace(/\p{Zs}+/gu, " ").replace(/^ | $/g, "")).filter(Boolean);
  if (preamble.test(lines[0] ?? "")) lines.shift();
  const heading = lines.shift() ?? "";
  if (!headings.some(re => re.test(heading)) || lines.length < 2 || lines.length > checks.length) return;
  const seen = new Set<number>();
  for (const [i, line] of lines.entries()) {
    const item = /^([1-9])[.)] (.+)$/u.exec(line);
    if (!item || Number(item[1]) !== i + 1) return;
    const topic = checks.findIndex(re => re.test(item[2]!));
    if (topic < 0 || seen.has(topic)) return;
    seen.add(topic);
  }
  return CHECKLIST_PREFIX + lines.join(" ");
}

const later = alias(messages, "later_owner_text");

// Check the source both on write and before giving a note priority. A prefix,
// an import or a model-supplied tool argument is not proof of an owner order.
// Compare within one run so later conversations do not revoke prior rules.
export async function ownerChecklists(db: DbOrTx, ownerId: string, botId: string, ids: string[]) {
  const verified = new Map<string, string>();
  if (!ids.length) return verified;
  const sources = await db.select({ id: messages.id, text: messages.text }).from(messages)
    .innerJoin(threads, and(eq(threads.id, messages.threadId), eq(threads.type, "private")))
    .innerJoin(runs, and(eq(runs.id, messages.runId), eq(runs.threadId, threads.id), eq(runs.botId, botId),
      eq(runs.trigger, "message"), isNull(runs.groupId), isNull(runs.exchangeId), isNull(runs.slackThreadId)))
    .where(and(inArray(messages.id, ids), eq(messages.senderType, "user"), eq(messages.senderUserId, ownerId),
      eq(messages.kind, "chat"), eq(messages.status, "complete"), eq(messages.superseded, false), isNull(messages.slack),
      or(eq(messages.id, runs.triggerMessageId), eq(messages.steered, true)),
      notExists(db.select({ id: later.id }).from(later).where(and(eq(later.runId, messages.runId),
        eq(later.senderType, "user"), ne(later.id, messages.id), gte(later.createdAt, messages.createdAt))))));
  for (const source of sources) {
    const text = editorialChecklist(source.text.trim());
    if (text) verified.set(source.id, text);
  }
  return verified;
}
