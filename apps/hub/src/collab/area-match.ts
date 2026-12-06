/**
 * S-08 (milestone 8 step B): a cheap, deterministic check of whether a task in a bot's DM clearly belongs to
 * another bot's area. No model call: the task's words and each bot's label and area are cut to short stems and
 * counted. The engine adds the top one or two bots to the prompt only when another bot covers the task much
 * better than the bot itself; the bot may then suggest them in its reply. It never hands over on its own.
 */

/** Common Swedish words that say nothing about an area. */
const STOP = new Set(
  (
    "alla allt andra annan annat att av bara bli blir bör dag de dem den denna dess det detta din dina ditt du där efter eller en ett får för från " +
    "gör göra har hela hon hur här idag i in inte jag kan kanske kommer kunna med men mer mig min mina mitt måste ni nu när och om oss på samma sig " +
    "sin sina själv ska skulle som sedan till upp ut utan var vad vara vi vid vill våra vår ännu även över också gärna hjälp hjälpa snälla tack fixa " +
    "ordna kolla titta skriv skicka göra fram finns några något någon ber dig mej dej"
  ).split(" "),
);

const STEM = 5;

/** Distinct stems of the meaningful words in a text. */
export function stems(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of text.toLowerCase().split(/[^a-z0-9åäöéü]+/)) {
    if (w.length < 4 || STOP.has(w) || /^\d+$/.test(w)) continue;
    out.add(w.slice(0, STEM));
  }
  return out;
}

/** How many of the task's stems the area covers. */
export function areaScore(task: Set<string>, area: string | null | undefined, label?: string | null): number {
  if (!area && !label) return 0;
  const covered = stems(`${area ?? ""} ${label ?? ""}`);
  let n = 0;
  for (const s of task) if (covered.has(s)) n++;
  return n;
}

export interface AreaCandidate {
  id: string;
  name: string;
  label: string | null;
  area: string | null;
  ownerId: string;
  ownerName: string;
}

export interface AreaHint extends AreaCandidate {
  /** One of the bot's owner's own bots (else a colleague's). */
  own: boolean;
  score: number;
}

/** Another bot needs this many of the task's words in its area … */
export const HINT_MIN_SCORE = 2;

/**
 * The top 1–2 bots whose area matches the task much better than this bot's own: at least HINT_MIN_SCORE
 * matching words and more than twice the bot's own score. Empty when the bot has no area (nothing to be
 * outside of) or nothing stands out. Ties: the owner's own bots first, then by name.
 */
export function areaHints(
  bot: { id: string; ownerId: string; area: string | null; label: string | null },
  task: string,
  candidates: AreaCandidate[],
): AreaHint[] {
  if (!bot.area?.trim()) return [];
  const words = stems(task);
  if (words.size === 0) return [];
  const own = areaScore(words, bot.area, bot.label);
  return candidates
    .filter((c) => c.id !== bot.id && c.area?.trim())
    .map((c) => ({ ...c, own: c.ownerId === bot.ownerId, score: areaScore(words, c.area, c.label) }))
    .filter((c) => c.score >= HINT_MIN_SCORE && c.score > own * 2)
    .sort((a, b) => b.score - a.score || Number(b.own) - Number(a.own) || a.name.localeCompare(b.name, "sv"))
    .slice(0, 2);
}
