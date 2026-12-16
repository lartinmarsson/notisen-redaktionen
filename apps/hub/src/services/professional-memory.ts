import { sql } from "drizzle-orm";
import type { DbOrTx } from "../db/client.js";
import type { BotRow } from "./serialize.js";

// Recompute from the current bot's own records. No generated instructions, message
// text, arguments, URLs, names or persistent shadow copies of deleted feedback.
type Sample = {
  id: string;
  corrected: boolean;
  vote: "up" | "down" | null;
  done: boolean;
  incoming: boolean;
  delivered: boolean;
  blocked: boolean;
  read: boolean;
  unreadable: boolean;
};
type Focus = "handoff" | "research" | "quality";
type Lesson = { focus: Focus; text: string; examples: string[] };

export function professionalLessons(samples: Sample[]): Lesson[] {
  const lessons: Lesson[] = [];
  function add(focus: Focus, matches: Sample[], text: string) {
    // Retries or multiple handoffs from one task are never independent evidence.
    const distinct = new Set(matches.map(r => r.id));
    if (distinct.size < 2) return;
    lessons.push({ focus, text, examples: [...distinct].slice(0, 2) });
  }
  const rows = [...new Map(samples.map(s => [s.id, s])).values()];
  const clean = rows.filter(s => s.done && !s.corrected && s.vote !== "down");
  const blocked = rows.filter(s => s.blocked);
  const incoming = rows.filter(s => s.incoming && (s.corrected || s.vote === "down" || !s.done));
  const sources = rows.filter(s => s.unreadable);
  const corrected = rows.filter(s => s.corrected || s.vote === "down");
  add("handoff", blocked, `Överlämningar gick inte i mål i ${blocked.length} uppdrag. Skilj skickat från kvitterat och slutfört. Kontrollera status före ett nytt försök.`);
  add("handoff", incoming, `${incoming.length} mottagna uppdrag behövde rättas, fick kritik eller misslyckades. Kontrollera underlag och vad som återstår innan du kvitterar resultatet.`);
  add("research", sources, `Källor gick inte att läsa i ${sources.length} uppdrag. Pröva en alternativ primärkälla inom uppdraget och ange om något inte gick att belägga.`);
  add("quality", corrected, `${corrected.length} uppdrag fick en rättelse eller kritik. Jämför resultatet med uppdraget och originalunderlaget före leverans.`);
  // Absence of criticism is not a positive review. Cite associations, not causes.
  const praised = clean.filter(s => s.vote === "up" && s.read && !s.unreadable);
  add("research", praised, `I ${praised.length} uppskattade svar lästes webbkällor direkt. Kontrollera originalet när det är relevant.`);
  const completed = clean.filter(s => s.delivered && !s.blocked);
  add("handoff", completed, `I ${completed.length} uppdrag slutförde en kollega överlämnat arbete. Vid en beställd överlämning, skilj kontrollerade fakta från det som återstår.`);
  return lessons;
}

type Bot = Pick<BotRow, "id" | "ownerId" | "smartMemory" | "autoMemory">;

// One bounded read per job. A transfer invalidates old signals even when the
// receiving owner later re-enables smart memory. Status comes from the hub,
// never the wording of an answer or a message from the other bot.
export async function professionalMemory(db: DbOrTx, bot: Bot, listed?: string[]): Promise<Lesson[]> {
  if (!bot.smartMemory || !bot.autoMemory || (listed && listed.length < 2)) return [];
  const result = await db.execute<Sample>(sql`
    with recent as (
      select r.id, r.status, r.trigger,
        (r.check_status = 'corrected' or r.review_status = 'remarks' or r.review_corrected) is true as corrected
      from runs r join bots b on b.id = r.bot_id
      where b.id = ${bot.id} and b.owner_id = ${bot.ownerId} and b.smart_memory and b.auto_memory and not b.archived
        and r.status in ('completed','failed') and r.group_id is null
        and r.created_at >= now() - interval '30 days'
        and r.created_at > coalesce((select max(created_at) from events
          where bot_id = ${bot.id} and type = 'bot.transferred'), '-infinity'::timestamptz)
        ${listed ? sql`and r.id in (${sql.join(listed.map(id => sql`${id}`), sql`,`)})` : sql``}
        and (
          (r.trigger = 'message' and r.exchange_id is null and exists (
            select 1 from messages m where m.id = r.trigger_message_id and m.run_id = r.id
              and m.sender_type = 'user' and m.sender_user_id = b.owner_id and m.kind = 'chat'
              and m.slack is null and not m.superseded))
          or (r.trigger = 'routine' and exists (
            select 1 from routine_runs rr join routines rt on rt.id = rr.routine_id
            where rr.id = r.routine_run_id and rr.run_id = r.id and rt.id = r.routine_id
              and rt.bot_id = b.id and rt.owner_id = b.owner_id and rr.bot_id = b.id
              and rr.trigger <> 'slack' and (r.status = 'failed' or r.steps > 0)))
          or (r.trigger = 'handoff' and exists (
            select 1 from exchanges e where e.id = r.exchange_id and e.target_run_id = r.id
              and e.target_bot_id = b.id and e.kind = 'handoff' and not e.cross_owner
              and e.target_owner_id = b.owner_id and e.asker_owner_id = b.owner_id)))
      order by r.created_at desc, r.id desc limit 100
    ), transfers as (
      select e.asker_run_id as id, bool_or(e.status = 'completed') as delivered,
        bool_or(e.status in ('declined','failed','expired','refused')) as blocked
      from exchanges e join recent r on e.asker_run_id = r.id
      where e.asker_bot_id = ${bot.id} and e.kind = 'handoff' and not e.cross_owner
        and e.target_owner_id = ${bot.ownerId} and e.asker_owner_id = ${bot.ownerId}
      group by e.asker_run_id
    ), sources as (
      select t.run_id as id, bool_or(t.outcome = 'ok') as read, bool_or(t.outcome = 'error') as unreadable
      from tool_calls t join recent r on t.run_id = r.id
      where t.bot_id = ${bot.id} and t.connector_id is null and t.tool = 'web_fetch'
      group by t.run_id
    )
    select r.id, r.status = 'completed' as done, r.trigger = 'handoff' as incoming,
      r.corrected, f.rating as vote, coalesce(t.delivered,false) as delivered, coalesce(t.blocked,false) as blocked,
      coalesce(s.read,false) as read, coalesce(s.unreadable,false) as unreadable
    from recent r
    left join transfers t on t.id = r.id left join sources s on s.id = r.id
    left join message_feedback f on f.user_id = ${bot.ownerId} and f.message_id = (
      select m.id from messages m where m.run_id = r.id and m.sender_type = 'bot'
        and m.sender_bot_id = ${bot.id} and m.kind = 'chat' and m.status = 'complete' and not m.superseded
      order by m.created_at desc, m.id desc limit 1)
  `);
  return professionalLessons(result.rows);
}

export function relevantExperience(lessons: Lesson[], task: string, receiving: boolean): string | null {
  const handoff = receiving || /överlämn|lämna över|skicka (?:vidare|till)|kollega|delegera/iu.test(task);
  const research = /källa|källor|sök |nyhet|granska|kontrollera|bevaka|artikel|research|verifiera|kolla /iu.test(task);
  const found = lessons.find(l => l.focus === "handoff" && handoff)
    ?? lessons.find(l => l.focus === "research" && research)
    ?? lessons.find(l => l.focus === "quality" && (handoff || research));
  return found?.text ?? null;
}
