import { sql } from "drizzle-orm";
import { z } from "zod";
import { defineTool } from "../types.js";

/**
 * M3: search the bot's own earlier conversations with its owner (private threads only: never group chats,
 * other people's threads or bot-to-bot exchanges). Swedish full text with a plain substring fallback, so
 * names and numbers that the stemmer does not know are found too. Messages from the current run are left
 * out: they are already in the context.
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
    "Sök i dina tidigare samtal med ägaren (bara era privata trådar). Använd när ägaren syftar på något ni pratat om förut som inte finns i tråden nu, t.ex. \"listan vi gjorde i förra veckan\". Ger korta utdrag med datum.",
  schema: z.object({
    query: z.string().trim().min(2).max(200).describe("Sökord, t.ex. ett namn, ett ämne eller ett ord ur samtalet"),
    antal: z.number().int().min(1).max(20).default(8).describe("Högst så många träffar"),
  }),
  toolClass: "read",
  categories: [],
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
           and m.superseded = false
           and (m.run_id is null or m.run_id <> ${ctx.runId})
           and ((m.sender_type = 'user' and m.sender_user_id = ${ctx.ownerId})
             or (m.sender_type = 'bot' and m.sender_bot_id = ${ctx.botId}))
           and (to_tsvector('swedish', m.text) @@ websearch_to_tsquery('swedish', ${args.query}) or (${likeAll}))
         order by rank desc, m.created_at desc
         limit ${args.antal}
      `)
    ).rows as { text: string; sender_type: string; created_at: Date | string; title: string | null }[];
    if (rows.length === 0) return `Inga tidigare samtal med "${args.query}".`;
    const lines = rows.map((r, i) => {
      const who = r.sender_type === "user" ? "Ägaren" : "Du";
      return `${i + 1}. ${when.format(new Date(r.created_at))}, ${who}${r.title ? ` (tråd: ${r.title})` : ""}:\n   ${excerpt(r.text, terms)}`;
    });
    return `Tidigare samtal om "${args.query}" (${rows.length} träffar, bäst först):\n\n${lines.join("\n\n")}`;
  },
});
