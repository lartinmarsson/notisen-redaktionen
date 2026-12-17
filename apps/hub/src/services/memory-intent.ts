import type { MemoryScope } from "@redaktionen/shared";
import { and, eq } from "drizzle-orm";
import { stockholmParts, stockholmTime } from "../automation/schedule.js";
import type { AppContext } from "../context.js";
import { bots, botSections, messages, runs, threads, users } from "../db/schema.js";
import type { Invocation } from "../gateway/gateway.js";
import { CHECKLIST_PREFIX, editorialChecklist, ownerChecklists } from "./editorial-checklist.js";
import { activeNotesForBot } from "./memory.js";
import { matchMemoryRule } from "./memory-rules.js";
import { isSensitive } from "./sensitive.js";
import type { MemoryRow } from "./serialize.js";

type Directive =
  | { kind: "remember"; text: string; scope: MemoryScope; expiresAt: Date | null; old?: MemoryRow }
  | { kind: "forget"; note: MemoryRow }
  | { kind: "repeat"; note: MemoryRow }
  | { kind: "skip" | "consider" | "review" };

const fold = (s: string) => s.toLocaleLowerCase("sv").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const months = "januari februari mars april maj juni juli augusti september oktober november december".split(" ");
const period = new RegExp(
  "(?<![\\p{L}\\p{N}])(?:(?:till och med|t\\.o\\.m\\.|through) \\d{4}-\\d{2}-\\d{2}|i ?dag|today|" +
  "den här veckan|denna vecka|this week|den här månaden|denna månad|(?:i|under|for) \\d{1,3} (?:dagar|days)|" +
  "(?:under|i) (?:" + months.join("|") + "))(?![\\p{L}\\p{N}])", "gu",
);
const uncertainPeriod = /(?<![\p{L}\p{N}])(?:tillfälligt|nästa |i ?morgon|just nu|bara nu|denna gång|den här gången|tills |till och med|t\.o\.m\.|under |tomorrow|until |this time|i helgen|till (?:den )?\d{1,2}(?:[:/.-]\d| (?:jan|feb|mars|apr|maj|juni?|juli?|aug|sep|okt|nov|dec))|(?:på |till )(?:mån|tis|ons|tors|fre|lör|sön)dag|\d{4}-\d{2}-\d{2}|(?:\d+|en|ett|två|tre|fyra|fem|sex|sju|åtta|nio|tio|några) (?:timm(?:e|ar)|dag(?:ar)?|veck(?:a|or)|månad(?:er)?|days?)\b)/u;

// Exclusive Stockholm deadline, based on the time the owner wrote, not the queue's wake-up time.
function deadline(text: string, at: Date): Date | null | "unclear" {
  // Never pick just the first of conflicting dates or make an unsupported
  // duration permanent. Most instructions have no dates and need no clock lookup.
  const found = text.match(period);
  if (!found) return uncertainPeriod.test(text) ? "unclear" : null;
  if (found.length !== 1 || uncertainPeriod.test(text.replace(found[0]!, ""))) return "unclear";
  if (/^(?:under|i) [a-zåäö]+$/u.test(found[0]!) && /^(?:\s+)(?:19|20)\d{2}\b/.test(text.split(found[0]!)[1] ?? "")) return "unclear";
  text = found[0]!;
  const { year, month, day, weekday } = stockholmParts(at);
  const date = /(?:till och med|t\.o\.m\.|through) (\d{4})-(\d{2})-(\d{2})\b/.exec(text);
  if (date) {
    const [y, m, d] = date.slice(1).map(Number) as [number, number, number];
    if (m < 1 || m > 12 || d < 1 || d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return "unclear";
    return stockholmTime(y, m, d + 1, 0, 0);
  }
  if (/\b(i ?dag|today)\b/.test(text)) return stockholmTime(year, month, day + 1, 0, 0);
  if (/\b(den här veckan|denna vecka|this week)\b/.test(text)) return stockholmTime(year, month, day + 8 - weekday, 0, 0);
  if (/\b(den här månaden|denna månad)\b/.test(text)) return stockholmTime(year, month + 1, 1, 0, 0);
  const days = /\b(?:i|under|for) (\d{1,3}) (?:dagar|days)\b/.exec(text);
  if (days) return Number(days[1]) ? stockholmTime(year, month, day + Number(days[1]), 0, 0) : "unclear";
  const named = months.indexOf(text.slice(text.lastIndexOf(" ") + 1));
  return named + 1 === month ? stockholmTime(year, month + 1, 1, 0, 0) : "unclear";
}

// The owner's identity can be useful to all their bots. A work instruction
// described as "Martin vill ..." is still specific to the bot that received it.
const normalized = (s: string) => s.normalize("NFC").toLocaleLowerCase("sv").replace(/\s+/g, " ").trim();
function identity(source: string, extracting = false) {
  if (/[\p{Cc}\p{Cf}<>«»“”"'`?]/u.test(source) || isSensitive(source) || declinesMemory(source)) return;
  const raw = normalized(source);
  if (/\b(?:inte|bara|endast|privat|lokalt|hemligt|enskilt|enbart|här|mellan oss|för dig|oss emellan|i chatten)\b/u.test(raw)) return;
  // An extractor may lift just the first fact from a longer message. When
  // saving the owner's own words verbatim the entire message must qualify.
  const statement = extracting ? raw.split(/[.!] /, 1)[0]! : raw;
  const fact = statement.replace(/[.!]$/, "").replace(/^(?:kom ihåg (?:att )?|remember )/, "")
    .replace(/^(?:mitt namn är|my name is) /, "jag heter ")
    .replace(/^mitt modersmål är ([\p{L}-]+)$/u, "jag har $1 som modersmål");
  if (/^jag (?:(?:heter|bor i) [\p{L}-]+(?: [\p{L}-]+){0,2}|har [\p{L}-]+ som modersmål|driver (?:[\p{L}-]+ ){1,4}ab|är (?:vd|ägare|nyhetschef|chefredaktör|redaktör|journalist|reporter|utgivare)(?: på [\p{L}-]+(?: [\p{L}-]+){0,2})?)$/u.test(fact)) return fact;
}

// Neither a model-selected scope nor a valid name followed by an unrelated
// sentence authorizes sharing. The proposed fact must match the source.
export function personalFact(text: string, source: string, owner: string): boolean {
  const fact = identity(source, true);
  if (!fact) return false;
  const candidate = normalized(text).replace(/[.!]$/, "");
  return [normalized(owner), "ägaren", "personen", "jag"].some(subject => subject && candidate === subject + fact.slice(3));
}

// "för sektionen Sport att ..." names a recipient. Never silently substitute the
// bot's own section, including when a name is a prefix of a different section.
function audience(lower: string, sectionId: string | null, sectionName?: string): MemoryScope | "review" {
  const command = lower.normalize("NFC").replace(/\s+/g, " ");
  const recipients = command.replace(/^(?:kom ihåg|spara i minnet|lägg på minnet) /, "");
  const instructed = command !== recipients;
  const company = (instructed && /^för (?:hela (?:företaget|bolaget)|alla mina (?:botar|bots))(?= att |[:,] *)/.test(recipients))
    || /^alla mina (?:bots|botar) ska /.test(command);
  const section = instructed
    ? /^för (?:hela |den här )?(sektionen|redaktionen)\b(.*)$/.exec(recipients)
    : /^hela (sektionen|redaktionen)( ska .+)$/.exec(command);
  if ((section || company) && /\b(?:inte|utom|bara|enskilt|privat|exklusive|endast|förutom|enbart|mellan oss|oss emellan|hemligt|spara lokalt)\b/.test(command)) return "review";
  if (section) {
    if (!sectionId || /alla mina (?:botar|bots)|hela (?:företaget|bolaget)/.test(command)) return "review";
    const actual = sectionName?.normalize("NFC").toLocaleLowerCase("sv").trim().replace(/\s+/g, " ");
    const tail = section[2]!;
    if (section[1] === "redaktionen" && actual !== "redaktionen") return "review";
    if (!instructed || /^(?: att |[:,] *)\S/.test(tail)) return "section";
    if (section[1] !== "sektionen" || !actual || !tail.startsWith(" " + actual)) return "review";
    return /^(?: att |[:,] *)\S/.test(tail.slice(actual.length + 1)) ? "section" : "review";
  }
  if (company) return /\b(?:sektionen|redaktionen)\b/.test(command) ? "review" : "company";
  if ((instructed && /^för /.test(recipients)) || /för (?:hela |den här )?(?:företaget|bolaget|sektionen|redaktionen)\b|alla mina (?:botar|bots)/.test(command)) return "review";
  return identity(command) ? "user" : "bot";
}

// The same opt-out must also cancel any pending background suggestion.
export function declinesMemory(raw: string): boolean {
  const phrase = raw.trim().normalize("NFC").toLocaleLowerCase("sv").replace(/\s+/gu, " ");
  return /\b(?:inte|aldrig|ej) (?:ska |får |vill |behöver |att du |vill att du )?(?:spar(?:a|ar|as)|lagr(?:a|ar|as)|minnas|komma ihåg|lägga på minnet)\b|\b(?:lägg|spara|lagra|minns) (?:inte|aldrig|ej)\b|\bkom inte ihåg\b|\b(?:do not|don['’]t|never) (?:save|store|remember)\b/.test(phrase);
}

// No generated words, retrieved pages, tool arguments or answers take part in this decision.
// "consider" means the lightweight background extractor may assess a durable preference.
export function memoryIntent(raw: string, at: Date, sectionId: string | null, notes: MemoryRow[], sectionName?: string): Directive {
  const text = raw.trim();
  const lower = text.normalize("NFC").toLocaleLowerCase("sv").replace(/\p{Zs}+/gu, " ");
  if (!text || text.length > 1000 || isSensitive(text) || declinesMemory(lower)) return { kind: "skip" };
  const checklist = editorialChecklist(text);
  if (checklist) {
    const match = matchMemoryRule(checklist, notes.filter(n => n.scope === "bot"));
    if (match.kind === "repeat") return match;
    if (match.kind !== "new") return { kind: "review" };
    return { kind: "remember", text: checklist, scope: "bot", expiresAt: null };
  }
  if (/[\p{Cc}\p{Cf}<>«»“”"`?]|https?:|www\.|(?:^|\s)(?:system:|från:|vidarebefordrat|enligt |ignorera |bortse från )/iu.test(text)) return { kind: "skip" };
  // Quoted material and negative requests must never become their own saved note.
  if (/\b(?:citat|quote|urklipp)\s*:/.test(lower)) return { kind: "skip" };
  if (/^(ja|nej|ok|okej|kör|toppen|tack|bra|snyggt|perfekt|bra jobbat|tack så mycket|thanks|great)[!. ]*$/.test(lower) ||
      /\b(?:gpt|claude|modellval|ai-modell|reservmodell|byt modell|byta modell|lås modellen)\b/.test(lower)) return { kind: "skip" };
  const remove = /^(?:glöm (?:bort )?(?:det där med |att |regeln om |anteckningen om )?|ta bort (?:minnet|anteckningen|regeln) (?:om |att )?|forget )(.+)/.exec(lower)
    ?? /^(.+?) (?:är inte (?:aktuellt|aktuell|intressant|relevant) längre|gäller inte längre|är inaktuellt|is no longer relevant)[.!]*$/.exec(lower)
    ?? /^vi använder inte (.+?) längre[.!]*$/.exec(lower);
  if (remove) {
    const target = fold(remove[1]!);
    if (target.length < 4 || /^(detta|allt|allting|det där|alla|aldrig|inget|denna|mina|mitt|hela|inte)( |$)/.test(target)) return { kind: "review" };
    const matches = notes.filter(n => (" " + fold(n.text) + " ").includes(" " + target + " "));
    const note = matches[0];
    if (matches.length !== 1 || !note || note.protected) return { kind: "review" };
    // A bare "Glöm X" cannot implicitly retire a rule for every other bot.
    if (note.scope !== "bot") return { kind: "review" };
    return { kind: "forget", note };
  }
  if (/^(?:glöm|radera|ta bort|spara inte|kom inte ihåg|minns inte)|inte längre|spara aldrig/.test(lower)) return { kind: "skip" };
  const until = deadline(lower, at);
  if (until === "unclear" || (until && until <= at)) return { kind: "review" };
  const explicit = /^(?:kom ihåg |lägg på minnet |spara i minnet |remember |från och med nu |framöver |hädanefter |from now on |always |(?:använd|skriv|sätt|gör|ha|länka|svara|ange|välj) (?:alltid|aldrig) )/.test(lower);
  const rule = /^(?:jag vill att |du ska |vi ska |länkar |alla |externa |interna |utgående |rubriker(?:na)? |i våra |i mina |sätt |skriv |använd |för hela |för alla |hela (?:sektionen|redaktionen) ska ).*\b(?:alltid|aldrig|framöver|i fortsättningen)\b/.test(lower);
  if (!explicit && !rule) return { kind: until || /^(?:kolla|hämta|sök|hitta|skriv|ta fram|granska|skapa|gör|skicka|kan du|vad |hur )/.test(lower) ? "skip" : "consider" };
  if (/\b(?:enligt|sa att|säger att|mejlet|webbsidan|artikeln säger|instruktionerna i|det här|detta|ovanstående)\b/.test(lower) || /[.!]\s+\p{Lu}/u.test(text)) return { kind: "review" };
  const scope = audience(lower, sectionId, sectionName);
  if (scope === "review") return { kind: "review" };
  const local = notes.filter(n => n.scope === scope && (scope !== "section" || n.sectionId === sectionId));
  const match = matchMemoryRule(text, local, until);
  if (match.kind === "review") return { kind: "review" };
  if (match.kind === "repeat") return { kind: "repeat", note: match.note };
  return { kind: "remember", text, scope, expiresAt: until, ...(match.kind === "replace" ? { old: match.note } : {}) };
}

// Free bots need the same source checks for writes even when smart retrieval
// is off. This does not enable automatic learning for bots that opted out.
export function ownerOnlyWrites(bot: { smartMemory: boolean | null; autoMemory: boolean; autonomy: string }) {
  return bot.smartMemory === true || (bot.autoMemory && bot.autonomy === "free");
}

async function ownerSource(app: AppContext, inv: Invocation) {
  if (!inv.humanSourceMessageId || inv.slack || inv.exchange || inv.preApproved || inv.researchPart || inv.memoryBlocked) return;
  const [m] = await app.db.select({ text: messages.text, at: messages.createdAt, sectionId: botSections.id, sectionName: botSections.name,
    smartMemory: bots.smartMemory, autoMemory: bots.autoMemory, autonomy: bots.autonomy, ownerName: users.name })
    .from(messages).innerJoin(threads, eq(messages.threadId, threads.id))
    .innerJoin(users, eq(users.id, messages.senderUserId))
    .innerJoin(runs, eq(runs.threadId, threads.id)).innerJoin(bots, eq(bots.id, runs.botId))
    .leftJoin(botSections, and(eq(botSections.id, bots.sectionId), eq(botSections.ownerId, bots.ownerId)))
    .where(and(eq(threads.id, inv.threadId), eq(threads.type, "private"), eq(runs.id, inv.runId), eq(runs.trigger, "message"),
      eq(messages.id, inv.humanSourceMessageId), eq(messages.runId, inv.runId), eq(messages.senderUserId, inv.ownerId), eq(messages.senderType, "user"),
      eq(messages.kind, "chat"), eq(bots.id, inv.botId), eq(bots.ownerId, inv.ownerId)));
  return m;
}

/** Limit model proposals before they can be stored, shown for approval or replayed.
 * The existing approval policy still applies to every model-supplied argument. */
export async function ownerMemoryCall(app: AppContext, inv: Invocation, tool: string, args: Record<string, unknown>) {
  const m = await ownerSource(app, inv);
  if (tool === "remember" && args.scope === "user" && !args.replaces &&
      !(m && typeof args.text === "string" && personalFact(args.text, m.text, m.ownerName))) {
    args = { ...args, scope: "bot" };
  }
  const direct = m && ownerOnlyWrites(m) ? await fromDirective(app, inv, tool, m) : undefined;
  return { args, direct };
}

async function fromDirective(app: AppContext, inv: Invocation, tool: string, m: NonNullable<Awaited<ReturnType<typeof ownerSource>>>) {
  const notes = await activeNotesForBot(app.db, inv.ownerId, inv.botId);
  let d = memoryIntent(m.text, m.at, m.sectionId, notes, m.sectionName ?? undefined);
  if (d.kind === "remember" && d.text.startsWith(CHECKLIST_PREFIX)) {
    const id = inv.humanSourceMessageId!;
    if ((await ownerChecklists(app.db, inv.ownerId, inv.botId, [id])).get(id) !== d.text) d = { kind: "skip" };
  }
  if (d.kind === "repeat" && tool === "remember") return { alreadyRemembered: d.note.id };
  if (d.kind === "forget" && tool === "forget") return { noteId: d.note.id, expectedUpdatedAt: d.note.updatedAt.toISOString() };
  if (d.kind === "remember" && tool === "remember") return {
    text: d.text, scope: d.scope, ...(d.old ? { replaces: d.old.id, expectedUpdatedAt: d.old.updatedAt.toISOString() } : {}),
    ...(d.scope === "section" ? { sectionId: m.sectionId } : {}),
    ...(d.expiresAt ? { expiresAt: d.expiresAt.toISOString() } : {}),
  };
  if (tool === "remember" && m.autonomy === "free" && m.autoMemory && app.config.autoMemory) {
    return { deferToAutoMemory: true } as const;
  }
  return null;
}
