import { RoutineScheduleSchema, type AutomationRunStatus } from "@redaktionen/shared";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "../db/client.js";
import { bots, routineRuns, routines, toolCalls } from "../db/schema.js";
import { imageStep, routineSteps } from "./routine-steps.js";
import { slackWatchTarget } from "./slack-preflight.js";
import { STOCKHOLM } from "../lib/time.js";
import { describeSchedule } from "./schedule.js";

/** Only owner questions about existing automation, including colloquial follow-ups without '?'. */
export function routineQuestion(text: string): boolean {
  const q = text.toLocaleLowerCase("sv").replace(/[^\p{L}\d]+/gu, " ").trim();
  if (!q || /^(?:(?:kan|ska|vill) du |du ska |snälla )?(?:skapa|lägg|sätt|pausa|stoppa|starta|avbryt|aktivera|inaktivera|ändra|ta bort) /.test(q)) return false;
  const scheduled = /\b(?:rutin(?:en|er|erna)?|rutien|bildgranskning(?:en)?|schema(?:t|n|lag[dt][ae]?)?|körning(?:en|ar|arna)?|schemaläggning(?:en)?)\b/.test(q);
  if (/(?:bild|foto)/u.test(q) && /(?:fångade du|plockade du|bevakning|bevakade du|enligt dina regler)/u.test(q)) return true;
  if (scheduled && (text.includes("?") || /(?:^| )(?:du|vad|vilka|hur|när|varför|status|visa|lista|kolla|aktiv[at]?|pausad[et]?|igång|körs)(?: |$)/.test(q))) return true;
  if (/\b(?:varför|hur kommer det sig)\b/.test(q) && /\bnyheter(?:na)?\b/.test(q) &&
      /\b(?:körs?|leverera\w*|publicera\w*|skicka\w*|kommer)\b/.test(q)) return true;
  const inquiry = /(?:^| )(?:hur ofta|när|varför|fortfarande|brukar|har du|du (?:har|ska|brukar)|är (?:din|dina|båda))(?: |$)/.test(q);
  const watch = /\b(?:bevaka\w*|bevakning\w*|automatiskt|var(?:je|annan) (?:minut|kvart|timm[ae]|dag)|var \d+ ?e minut)\b/.test(q);
  const check = /\b(?:kolla|kontrollera|läs|sök|kör|letar)\w* (?:du|ni) (?:av |i |efter )?(?:mejl|mail|inkorg|redaktion|slack|nyhet|tips|felanmäl|kommentar)[a-zåäö]*\b/.test(q);
  return inquiry && (watch || check || /\bkör(?:s| du) nästa gång\b/.test(q));
}

const clock = new Intl.DateTimeFormat("sv-SE", { timeZone: STOCKHOLM, dateStyle: "short", timeStyle: "short" });
const statusText: Record<AutomationRunStatus, string> = {
  queued: "i kö", running: "pågår", waiting: "väntar", completed: "slutförd", failed: "misslyckad",
  stopped: "stoppad", skipped: "överhoppad",
};

/** One read-only snapshot. Never put free-form names, tasks, results or errors in a trusted prompt. */
export async function routineFacts(db: DbOrTx, ownerId: string, botId: string, text: string): Promise<string | null> {
  if (!routineQuestion(text)) return null;
  const latest = db.select({
    status: routineRuns.status, trigger: routineRuns.trigger, started: routineRuns.startedAt,
    created: routineRuns.createdAt, reason: routineRuns.skipReason, incomplete: routineRuns.slackWindowIncomplete,
    runId: routineRuns.runId,
  }).from(routineRuns).where(and(eq(routineRuns.routineId, routines.id), eq(routineRuns.botId, botId)))
    .orderBy(desc(routineRuns.createdAt), desc(routineRuns.id)).limit(1).as("latest_check");
  const rows = await db.select({
    schedule: routines.schedule, status: routines.status, pausedReason: routines.pausedReason,
    // Parse locally. Only fixed labels may reach the trusted prompt.
    watch: sql<string | null>`case when ${routines.task} ilike '%#facebook-comments%' then ${routines.task} end`,
    imageSearch: sql<boolean>`exists (select 1 from ${toolCalls}
      where ${toolCalls.runId} = ${latest.runId} and ${toolCalls.botId} = ${routines.botId}
      and ${toolCalls.tool} = 'bildhantering__search_images' and ${toolCalls.outcome} = 'ok')`,
    next: routines.nextRunAt, pausedBot: bots.paused, delivery: routines.delivery,
    slack: sql<boolean>`${routines.slackWatchId} is not null`,
    category: sql<string | null>`case when ${routines.newsMandate}->>'ownerId' = ${routines.ownerId}::text
      and ${routines.newsMandate}->>'sourceBotId' = ${routines.botId}::text
      and ${routines.newsMandate}->>'routineId' = ${routines.id}::text then ${routines.newsMandate}->>'category' end`,
    runStatus: latest.status, trigger: latest.trigger, started: latest.started, created: latest.created,
    reason: latest.reason, incomplete: latest.incomplete,
  }).from(routines)
    .innerJoin(bots, and(eq(bots.id, routines.botId), eq(bots.ownerId, ownerId), eq(bots.archived, false)))
    .leftJoinLateral(latest, sql`true`)
    .where(and(eq(routines.ownerId, ownerId), eq(routines.botId, botId), sql`${routines.schedule}->>'kind' <> 'once'`))
    .orderBy(asc(routines.status), asc(routines.nextRunAt), desc(routines.createdAt));

  const saved = rows.filter(r => r.schedule.kind !== "once");
  const active = saved.filter(r => r.status === "active").length;
  const paused = saved.filter(r => r.status === "paused").length;
  const lines = [
    `Stringer, dina återkommande rutiner (${STOCKHOLM}): ${active} ${active === 1 ? "aktiv" : "aktiva"}, ${paused} ${paused === 1 ? "pausad" : "pausade"}.`,
    "Använd detta före äldre chatt. En statusfråga medför ingen ändring. Engångsuppföljningar är separata. Använd aldrig cancel_followup för att kontrollera status.",
    "En körning bevisar varken publicering eller leverans. Kontrollera utfallet separat vid behov. Gissa inte orsaken till uteblivna nyheter.",
  ];
  if (saved[0]?.pausedBot) lines.push("Själva boten är pausad.");
  for (const row of saved) {
    if (!row.watch || slackWatchTarget(row.watch)?.label !== "#facebook-comments" ||
        !routineSteps(row.watch).extra.some(imageStep)) continue;
    const activeWatch = row.status === "active" && !row.pausedBot;
    lines.push("Bildgranskning i #facebook-comments är redan sparad (" + (activeWatch ? "aktiv" : "pausad") +
      "). Den omfattar kontroll vid bildklagomål, sökning i Bildnotisen och knappval vid bättre alternativ. " +
      "Inget automatiskt bildbyte. Lägg inte till samma steg igen och be inte om lov att söka. " +
      "Skilj ett misslyckat bildval från rutinens status. Äldre chatt kan vara inaktuell." +
      (row.imageSearch ? " Senaste körningen sökte i Bildnotisen. Det bevisar inte vilken kommentar som behandlades." : ""));
  }
  for (const [i, row] of saved.slice(0, 10).entries()) {
    const category = row.category === "sverige" ? "Sverige" : row.category === "varlden" ? "Världen" : `Rutin ${i + 1}`;
    const schedule = RoutineScheduleSchema.safeParse(row.schedule);
    const cadence = schedule.success ? describeSchedule(schedule.data) : "okänt intervall";
    const state = row.status === "active" ? "aktiv" : row.pausedReason === "failures" ? "pausad efter fel" : "pausad";
    const next = row.status === "active" && row.next ? clock.format(row.next) : "ingen tid";
    const when = row.started ?? row.created;
    const trigger = row.trigger === "manual" ? " manuell" : row.trigger === "slack" ? " via Slack" : "";
    const last = when && row.runStatus && Object.hasOwn(statusText, row.runStatus)
      ? `${clock.format(when)} ${statusText[row.runStatus]}${trigger}` : "saknar historik";
    const extra = [
      row.reason === "previous_active" && "föregående körning pågick",
      row.incomplete && "ofullständig Slack-kontroll",
      row.slack && "Slack-händelser kopplade",
      row.delivery === "decision" && "tyst bevakning vid normal drift",
    ].filter(Boolean);
    lines.push([`${category} · ${state}`, cadence, `nästa ${next}`, `senaste ${last}`, ...extra].join(" · "));
  }
  if (saved.length > 10) lines.push(`Ytterligare ${saved.length - 10} rutiner ingår i antalen men visas inte här.`);
  return lines.join("\n");
}
