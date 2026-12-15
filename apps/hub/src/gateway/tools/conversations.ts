import { sql } from "drizzle-orm";
import { z } from "zod";
import { MIRRORED_STATUSES } from "../../collab/exchanges.js";
import { defineTool, type ToolOutput } from "../types.js";

/**
 * M3: search the bot's own earlier conversations with its owner (private threads only: never group chats
 * or other people's threads). Swedish full text with a plain substring fallback, so names and numbers that
 * the stemmer does not know are found too. Messages from the current run are left out: they are already in
 * the context.
 *
 * Also the bot's ended questions to and from other bots (ask_bot), from the exchange itself: the question and
 * the answer, which both owners see anyway — never anything else from either side's threads. Only while the
 * run's owner is the one on this bot's side of the exchange. The question comes from another bot, so a result
 * with such hits counts as outside content (as ask_bot's answer does).
 */

const MAX_EXCERPT = 280;

const when = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Stockholm",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

/** The part of the text around the first hit, on word boundaries. */
export function excerpt(text: string, terms: string[]): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= MAX_EXCERPT) return flat;
  const lower = flat.toLowerCase();
  const at = terms.map((t) => lower.indexOf(t.toLowerCase())).filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? 0;
  let start = Math.max(0, at - 80);
  if (start > 0) start = flat.indexOf(" ", start) + 1 || start;
  let end = Math.min(flat.length, start + MAX_EXCERPT);
  if (end < flat.length) end = flat.lastIndexOf(" ", end) > start ? flat.lastIndexOf(" ", end) : end;
  return `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? " …" : ""}`;
}

export const searchConversationsTool = defineTool({
  name: "search_conversations",
  description:
    "Sök i era tidigare samtal och frågor mellan bots när ägaren syftar på något som inte finns i tråden. Ger utdrag med datum.",
  schema: z.object({
    query: z.string().trim().min(2).max(200),
    antal: z.number().int().min(1).max(20).default(8),
  }),
  toolClass: "read",
  categories: [],
  ownerPrivate: true,
  statusLine: (a) => `Söker i tidigare samtal: ${a.query.slice(0, 50)} …`,
  summarize: (a) => `Sök i tidigare samtal efter "${a.query}"`,
  execute: async (args, ctx) => {
    const terms = args.query.split(/\s+/).filter((t) => t.length >= 2).slice(0, 8);
    const like = terms.map((t) => `%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    const likeAll = sql.join(
      like.map((p) => sql`m.text ilike ${p}`),
      sql` and `,
    );
    const rows = (
      await ctx.app.db.execute(sql`
        select m.text, m.sender_type, m.created_at, t.title,
               ts_rank(to_tsvector('swedish', m.text), websearch_to_tsquery('swedish', ${args.query})) as rank
          from messages m
          join threads t on t.id = m.thread_id
         where t.type = 'private'
           and exists (select 1 from thread_participants p where p.thread_id = t.id and p.bot_id = ${ctx.botId})
           and exists (select 1 from thread_participants p where p.thread_id = t.id and p.user_id = ${ctx.ownerId})
           and m.status = 'complete'
           and m.kind <> 'ack'
           and m.superseded = false
           and (m.run_id is null or m.run_id <> ${ctx.runId})
           and ((m.sender_type = 'user' and m.sender_user_id = ${ctx.ownerId})
             or (m.sender_type = 'bot' and m.sender_bot_id = ${ctx.botId}))
           and (to_tsvector('swedish', m.text) @@ websearch_to_tsquery('swedish', ${args.query}) or (${likeAll}))
         order by rank desc, m.created_at desc
         limit ${args.antal}
      `)
    ).rows as { text: string; sender_type: string; created_at: Date | string; title: string | null; rank: number | string }[];

    // Questions between bots: the exchange row (question and answer), this bot on either side.
    const exText = sql`(e.question || ' ' || coalesce(e.answer, ''))`;
    const exLikeAll = sql.join(
      like.map((p) => sql`${exText} ilike ${p}`),
      sql` and `,
    );
    const statuses = sql.join(
      MIRRORED_STATUSES.map((s) => sql`${s}`),
      sql`, `,
    );
    const exRows = (
      await ctx.app.db.execute(sql`
        select e.question, e.answer, e.status, e.created_at, e.asker_bot_id,
               ab.name as asker_name, au.name as asker_owner, au.id as asker_owner_id,
               tb.name as target_name, tu.name as target_owner, tu.id as target_owner_id,
               ts_rank(to_tsvector('swedish', ${exText}), websearch_to_tsquery('swedish', ${args.query})) as rank
          from exchanges e
          join bots ab on ab.id = e.asker_bot_id
          join users au on au.id = e.asker_owner_id
          join bots tb on tb.id = e.target_bot_id
          join users tu on tu.id = e.target_owner_id
         where e.kind = 'ask'
           and e.status in (${statuses})
           and e.finished_at is not null
           and ((e.asker_bot_id = ${ctx.botId} and e.asker_owner_id = ${ctx.ownerId})
             or (e.target_bot_id = ${ctx.botId} and e.target_owner_id = ${ctx.ownerId}))
           and e.asker_run_id is distinct from ${ctx.runId}
           and e.target_run_id is distinct from ${ctx.runId}
           and (to_tsvector('swedish', ${exText}) @@ websearch_to_tsquery('swedish', ${args.query}) or (${exLikeAll}))
         order by rank desc, e.created_at desc
         limit ${args.antal}
      `)
    ).rows as {
      question: string;
      answer: string | null;
      status: string;
      created_at: Date | string;
      asker_bot_id: string;
      asker_name: string;
      asker_owner: string;
      asker_owner_id: string;
      target_name: string;
      target_owner: string;
      target_owner_id: string;
      rank: number | string;
    }[];

    const bot = (name: string, ownerName: string, ownerId: string) => (ownerId === ctx.ownerId ? name : `${name} (${ownerName}s bot)`);
    const hits = [
      ...rows.map((r) => ({
        rank: Number(r.rank),
        at: new Date(r.created_at),
        head: `${r.sender_type === "user" ? "Ägaren" : "Du"}${r.title ? ` (tråd: ${r.title})` : ""}`,
        text: r.text,
        fromBot: false,
      })),
      ...exRows.map((r) => {
        const asked = r.asker_bot_id === ctx.botId;
        const outcome =
          r.status === "answered" ? `Svar: ${r.answer ?? ""}` : r.status === "declined" ? "(Ägaren sa nej till frågan.)" : "(Inget svar: uppdraget misslyckades.)";
        return {
          rank: Number(r.rank),
          at: new Date(r.created_at),
          head: asked
            ? `Din fråga till ${bot(r.target_name, r.target_owner, r.target_owner_id)}`
            : `Fråga från ${bot(r.asker_name, r.asker_owner, r.asker_owner_id)}`,
          text: `Fråga: ${r.question} ${outcome}`,
          fromBot: true,
        };
      }),
    ]
      .sort((a, b) => b.rank - a.rank || b.at.getTime() - a.at.getTime())
      .slice(0, args.antal);
    if (hits.length === 0) return `Inga tidigare samtal med "${args.query}".`;
    const lines = hits.map((h, i) => `${i + 1}. ${when.format(h.at)}, ${h.head}:\n   ${excerpt(h.text, terms)}`);
    const text = `Tidigare samtal om "${args.query}" (${hits.length} träffar, bäst först):\n\n${lines.join("\n\n")}`;
    // Words from another bot (its question or its answer): outside content, as ask_bot's answer.
    return hits.some((h) => h.fromBot) ? ({ text, imageIds: [], external: true } satisfies ToolOutput) : text;
  },
});
