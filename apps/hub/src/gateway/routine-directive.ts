import { and, desc, eq, isNull } from "drizzle-orm";
import { parseRoutineText } from "../automation/parse.js";
import { routineAddition } from "../automation/routine-steps.js";
import type { DbOrTx } from "../db/client.js";
import { messages } from "../db/schema.js";
import { editorialOrigin } from "./editorial-origin.js";
import type { Invocation } from "./gateway.js";

// A model may select a schedule the owner requested. It must never supply
// the instructions, destination or name of a recurring unattended job.
const request = /^(?:(?:jag (?:vill|skulle vilja|hade velat) att du (?:kan )?|(?:kan|skulle) du (?:kunna )?|vänligen ))?(?:sätt(?: upp|a(?: upp)?)?|skapa|lägg(?:a)? (?:upp|in|till)|starta|schemalägg)\s+(?:(?:en|ett|två|följande|dessa)\s+)?(?:återkommande\s+)?(?:rutin(?:er)?|schema|bevakning)(?![\p{L}\d_])(?:\s+(?:för att|som ska|som|att|för))?\s*[:–-]?\s*/iu;
// Keep the name out of the schedule scanner and the unattended task.
// Only an explicit creation with one fixed time can supply a name here.
const named = /^(?:(?:kan du|vänligen) )?skapa rutinen ([\p{L}\d][\p{L}\d ._–-]{0,39}), ((?:varje (?:dag|måndag|tisdag|onsdag|torsdag|fredag|lördag|söndag)|vardagar|helger|dagligen) (?:(?:kl\.?|klockan) ?\d{1,2}(?:[.:]\d{2})?|\d{1,2}[.:]\d{2}))[,:] (.+)$/iu;
const threadDelivery = /, leverans i tråden[.!]?$/iu;
const verb = /^(?:kolla|kontrollera|läs|bevaka|granska|sök|sammanfatta|sammanställ|jämför|rapportera|följ upp|påminn|hämta|gå igenom|övervaka|leta|tipsa)\s+\S/iu;
const frequency = /(?:^|\s)(?:varje|var|varannan|en gång (?:i|per)|vardagar|[a-zåäö]+dagar)\s+/giu;
const stop = /(?:^|\s)(?:inte (?:skapa|sätta|lägga|starta|schemalägg|än)|avbryt|stoppa|vänta|pausa|ångra\w*|kanske|eventuellt|möjligen|exempelvis|istället för|eller)\b/iu;

function readRequest(source: string, proposal: string) {
  const selected = parseRoutineText(proposal);
  if (!selected.ok || source.length > 4000 || /[<>“”"»\x60]|^(?:från|ämne|from|subject):/imu.test(source)) return null;
  const raw = source.trim().replace(/\s+/g, " ");
  if (/^(?:kolla|kontrollera|läs|bevaka|granska|sök|följ upp|påminn|hämta|övervaka|leta|tipsa) (?:inte|aldrig|ej|om (?:vi|du|jag) kan)\b/iu.test(raw.replace(/^kan du /iu, ""))) return null;
  if (/\?$/u.test(raw) && !/^(?:kan du|skulle du) /iu.test(raw)) return null;
  const fixed = named.exec(raw);
  if (fixed) {
    const task = fixed[3]!.replace(threadDelivery, "");
    if (stop.test(fixed[1]!) || /^(?:inte|aldrig|ej)\b/iu.test(fixed[1]!) ||
        (!verb.test(task) && !/^skriv \S/iu.test(task)) ||
        /^(?:\S+ (?:inte|aldrig|ej|om (?:vi|du|jag) kan)\b|(?:skriv|rapportera) (?:alltid )?i (?:den här )?tråden[.!]?$)/iu.test(task) ||
        /\bleverans\b|\bkl(?:\.|ockan)? ?\d|\d[.:]\d\d\b|[?]/iu.test(task)) return null;
  }
  const explicit = !!fixed || request.test(raw);
  const body = fixed ? fixed[2] + ": " + fixed[3] : raw.replace(request, "").replace(/^kan du /iu, "").replace(/\?$/, "");
  if (/^(?:inte|aldrig|ej|ingen|inget)\b/iu.test(body)) return null;
  if (!explicit && !verb.test(body) && !/^(?:varje|var|varannan|vardagar)\s+[^:]{1,60}:\s*/iu.test(body)) return null;
  // Split distinct recurring tasks, retaining subsequent instructions and
  // restrictions verbatim. Never drop a cancellation or silently pick one
  // of two frequencies within an ambiguous instruction.
  if (/(?:^|\s)(?:avbryt|stoppa|pausa|ångra|vänta med|gör inte|ändrat mig|skapa inte)\b/iu.test(body)) return null;
  const parts = body.replace(/\bt\.ex\.\s*/giu, "").split(/(?<=[.!;])\s+(?=(?:sedan |sen )?(?:kanske )?(?:kolla|kontrollera|läs|granska|tipsa|bevaka|sammanfatta|rapportera)[^.!;]*(?:varje |var |varannan ))/iu);
  // If a second request is only a tentative idea, keep the owner's
  // subsequent instructions with the first concrete job.
  if (parts.length === 2 && /^(?:sedan |sen )?kanske /iu.test(parts[1]!)) {
    const tail = parts.pop()!.replace(/^[^.!;]+[.!;]?/u, "").trim();
    parts[0] += tail ? " " + tail : "";
  }
  const options = [];
  for (const part of parts) {
    const text = part.replace(/^(?:sedan|sen)\s+/iu, "").trim();
    if (stop.test(text) || (text.match(frequency)?.length ?? 0) > 1 || /(?:i dag|idag|imorgon|i morgon|endast(?! (?:när|om|vid) )|bara i|till och med|fram till|mellan kl)\b/iu.test(text)) continue;
    const parsed = parseRoutineText(text);
    if (!parsed.ok || parsed.task.length < 4 || (!explicit && !verb.test(parsed.task))) continue;
    if (!explicit && !text.match(frequency)) continue;
    if (JSON.stringify(parsed.schedule) === JSON.stringify(selected.schedule)) options.push(text);
  }
  if (options.length !== 1 || (fixed && options[0] !== body)) return null;
  return { text: options[0]!, ...(fixed ? { name: fixed[1]!.trim() } : {}) };
}

export function requestedRoutine(source: string, proposal: string): string | null {
  return readRequest(source, proposal)?.text ?? null;
}

// An existing watch is changed only on an explicit order, never by a
// model-selected id or a retry of an ordinary creation request.
const edit = /^(?:(?:kan du|vänligen)\s+)?(?:ändra|uppdatera)\s+(?:den\s+)?(?:befintliga\s+)?(?:bevakningen|rutinen)\s*(?::|–|-|till(?:\s+att)?\b)\s*/iu;

export function routineChange(text: unknown): boolean {
  return typeof text === "string" && edit.test(text.trim());
}

export function routineBody(text: string): string {
  return text.trim().replace(edit, "");
}

// Only a complete, unambiguous trailing clause selects a quiet mode. A source
// named "Slack" is never a request to deliver there. Keep all other task text.
const decisions = /(?:\s+och\s+|[.!;,]\s*)(?:meddela mig|säg till(?: mig)?|hör av dig|skriv(?: till mig)?|rapportera)\s+(?:bara|endast|enbart)\s+(?:när|om|vid)\s+(?:jag (?:behöver|måste|ska) (?:fatta|ta) (?:ett )?beslut|(?:ett )?beslut (?:behövs|krävs)|behov av beslut)[.!]?$/iu;
const updates = /(?:\s+och\s+|[.!;,]\s*)(?:sammanfatta(?: kort)?|ge mig en (?:kort )?sammanfattning|meddela mig|säg till(?: mig)?)\s+(?:(?:bara|endast|enbart)\s+)?(?:(?:när|om) (?:det (?:kommer|finns|dyker upp|har kommit) (?:något nytt|något nytt att rapportera|nya (?:meddelanden|kommentarer|inlägg))|något (?:nytt händer|ändras))|vid (?:nyheter|ändringar|nya (?:meddelanden|kommentarer|inlägg)))[.!]?$/iu;
const thread = /(?:\s+och\s+|[.!;,]\s*)(?:rapportera|svara|skriv)\s+(?:alltid\s+)?i (?:den här )?tråden[.!]?$/iu;
const slackWatch = /^(?:kolla|kontrollera|läs|bevaka|granska|följ upp|övervaka) Slack(?:-kanalen)? #[\p{L}\d_-]+$/iu;
const slackSummary = /(?:\s+och\s+|[.!;,]\s*)meddela mig vad som (?:har )?sagts[.!]?$/iu;
const formats = [
  { pattern: decisions, mode: "decision" },
  { pattern: updates, mode: "updates" },
  { pattern: thread, mode: "thread" },
  { pattern: slackSummary, mode: "updates" },
] as const;

export function routineInstruction(source: string, proposal: string, delivery: unknown, action: unknown) {
  if (routineAddition(source) || action === "append") {
    if (action !== "append" || delivery !== undefined || !routineAddition(source)) return null;
    return { action: "append", text: source.trim(), delivery: undefined };
  }
  const change = routineChange(source);
  if (!change && (action === "update" || routineChange(proposal))) return null;
  if (delivery !== undefined && delivery !== "thread" && delivery !== "decision" && delivery !== "updates") return null;
  const order = readRequest(routineBody(source), routineBody(proposal));
  if (!order || (order.name && change)) return null;
  const { text } = order;
  const report = order.name && threadDelivery.test(text) ? { pattern: threadDelivery, mode: "thread" }
    : formats.find(({ pattern }) => pattern.test(text));
  const task = report ? text.replace(report.pattern, "").trim() : text;
  if (formats.some(({ pattern }) => pattern.test(task))) return null;
  if (/(?:meddela|rapportera|sammanfatta|skriv|säg till|hör av dig)(?: mig| till mig)? (?:bara|endast|enbart)\b/iu.test(task)) return null;
  const parsed = parseRoutineText(task);
  if (!parsed.ok || parsed.task.length < 4) return null;
  // Default only a plain watch of one named Slack channel to updates. A
  // general Slack task or an explicit request for every report stays as is.
  const watch = slackWatch.test(parsed.task);
  if ((change && !report) || (report?.pattern === slackSummary && !watch)) return null;
  const mode = report?.mode ?? (watch ? "updates" : "thread");
  if (delivery && delivery !== "thread" && delivery !== mode) return null;
  return { text: task, delivery: mode, ...(change ? { action: "update" } : {}), ...(order.name ? { name: order.name } : {}) };
}

export async function ownerRoutine(db: DbOrTx, inv: Invocation, args: Record<string, unknown>) {
  if (!inv.humanSourceMessageId || inv.exchange ||
    typeof args.text !== "string" || await editorialOrigin(db, inv) !== "owner") return null;
  const [last] = await db.select({ id: messages.id, text: messages.text, files: messages.files, reply: messages.replyToId }).from(messages)
    .where(and(eq(messages.threadId, inv.threadId), eq(messages.runId, inv.runId),
      eq(messages.senderType, "user"), eq(messages.senderUserId, inv.ownerId), eq(messages.kind, "chat"),
      eq(messages.status, "complete"), isNull(messages.slack), eq(messages.superseded, false)))
    .orderBy(desc(messages.createdAt), desc(messages.id)).limit(1);
  if (!last || last.id !== inv.humanSourceMessageId) return null;
  if (args.action === "append" && (last.files.length || last.reply || inv.untrustedMail || inv.skill)) return null;
  return routineInstruction(last.text, args.text, args.delivery, args.action);
}
