import { dedupeKey } from "./memory-import.js";
import { editorialCorrection } from "./memory-corrections.js";
import type { MemoryRow } from "./serialize.js";

type Rule = { family: "byline" | "links" | "headline" | "length"; value: string; context: string };

type Match =
  | { kind: "new" }
  | { kind: "review" }
  | { kind: "repeat"; note: MemoryRow }
  | { kind: "replace"; note: MemoryRow };

const clean = (s: string) => s.trim().replace(/\s+/g, " ");

// Only strip a leading audience already resolved by the caller. A publication,
// topic, link direction or condition is part of the rule, never just noise.
function instruction(text: string) {
  return dedupeKey(text)
    .replace(/^(?:kom ihåg|spara i minnet|lägg på minnet|remember) /, "")
    .replace(/^för (?:hela (?:företaget|bolaget)|alla mina (?:botar|bots)|(?:hela |den här )?(?:redaktionen|sektionen))(?:(?! att ) [^:,;]{1,80}?)?(?: att |[:,] *)/, "")
    .replace(/^(?:alla mina (?:botar|bots)|hela (?:redaktionen|sektionen)) ska /, "")
    .replace(/^(?:att |från och med nu |framöver |hädanefter |from now on |always )/, "");
}

const author = /^(?:sätt|ange|välj|skriv|använd|ha|vi använder|använder vi|vi ska använda|du ska använda) (.+?) som (?:skribent|byline|författarnamn)(?: (.+))?$/;
const byline = /^(?:skribent(?:en)?|byline|författarnamn(?:et)?)(?: ska vara | är |: *)(.+?)(?: ((?:på|för|i|hos) .+))?$/;
const maximum = /(?<!\S)(?:på |med )?(?:högst|max(?:\.|imalt)?|som mest|inte längre än) (\d{1,4}) tecken(?!\S)/g;
const preference = /^(?:(?:ägaren|användaren|jag) (?:föredrar|vill ha)|skriv|använd|ge) (korta(?:re)?|långa|längre) (lokalartiklar|artiklar|rubriker|svar|ingresser|stycken|meningar)(?: (.+))?$/;
const linkType = /(?<!\S)(no|do)-?follow(?!\S)/g;
const authorMention = /(?<!\S)(?:skribent(?:en)?|byline|författarnamn(?:et)?)(?=[:\s]|$)/g;

/** Narrow, deterministic equivalents only. Unknown wording never identifies a note to replace. */
export function classifyMemoryRule(text: string): Rule | undefined {
  // Never strip grammar words inside a host, e.g. "alla.se" or "rubrik.se".
  const s = clean(instruction(text).replace(/(?<!\S)alltid(?!\S)/g, " "));
  if (/[;!?]|\b(?:eller|utom|aldrig|endast|såvida|istället för)\b/.test(s)) return;
  const links = [...s.matchAll(linkType)];
  const limits = [...s.matchAll(maximum)];
  const name = author.exec(s) ?? byline.exec(s);
  const correction = editorialCorrection(s);
  if (correction) return {
    family: "length", value: correction.direction === "kortare" ? "short" : "long", context: correction.topic,
  };
  const length = preference.exec(s);
  if (links.length + limits.length + Number(!!name) + Number(!!length) !== 1) return;
  if (length) return {
    family: "length", value: length[1]!.startsWith("kort") ? "short" : "long",
    context: clean(length[2]! + " " + (length[3] ?? "")),
  };
  if (name) {
    const value = name[1]!;
    if (!/^[\p{L}-]+(?: [\p{L}-]+){0,3}$/u.test(value) || /\b(?:och|inte|som|för|på|till|eller)\b/.test(value)) return;
    return { family: "byline", value, context: name[2] ?? "" };
  }
  if (links.length) {
    const context = s.replace(linkType, " ")
      .replace(/^(?:använd|sätt|ange|ha|länka|lägg till) /, "")
      .replace(/(?<!\S)(?:ska|skall|måste|ha|vara|med|alla|är)(?!\S)/g, " ")
      .replace(/(?<!\S)(?:länkar ut|utgående länkar)(?!\S)/g, "externa länkar")
      .replace(/(?<!\S)(?:på |för )?(externa |interna )?länkar(?:na)?(?!\S)/g, "$1");
    return { family: "links", value: links[0]![1] + "follow", context: clean(context) };
  }
  if (limits.length && /(?<!\S)rubrik(?:en|er|erna)?(?!\S)/.test(s)) {
    const context = s.replace(maximum, " ")
      .replace(/^(?:skriv|använd|håll) /, "")
      .replace(/(?<!\S)(?:rubrik(?:en|er|erna)?|ska|skall|får|vara|ha|innehålla|bestå av|alla)(?!\S)/g, " ");
    return { family: "headline", value: limits[0]![1]!, context: clean(context) };
  }
  return;
}

/** Pass active notes in one audience only. A temporary override never replaces a permanent rule. */
export function matchMemoryRule(text: string, localNotes: readonly MemoryRow[], expiresAt: Date | null = null): Match {
  // Multi-part or contradictory edits need a decision instead of guessing one target.
  const normalized = instruction(text);
  const links = [...normalized.matchAll(linkType)].length;
  const bylines = [...normalized.matchAll(authorMention)].length;
  const limits = [...normalized.matchAll(maximum)].length;
  if (links + bylines + limits > 1) return { kind: "review" };
  const rule = classifyMemoryRule(text);
  if (!rule && (links || bylines || limits) && /\b(?:inte|eller|aldrig|utom|istället för)\b/.test(normalized))
    return { kind: "review" };
  let candidate: MemoryRow | undefined;
  let same = false;
  for (const note of localNotes) {
    if (note.expiresAt?.getTime() !== expiresAt?.getTime()) continue;
    const identical = instruction(note.text) === normalized;
    if (!identical) {
      if (!rule) continue;
      const previous = classifyMemoryRule(note.text);
      if (!previous || previous.family !== rule.family || previous.context !== rule.context) continue;
      same = previous.value === rule.value;
    } else {
      same = true;
    }
    if (candidate || note.protected) return { kind: "review" };
    candidate = note;
  }
  if (!candidate) return { kind: "new" };
  return same ? { kind: "repeat", note: candidate } : { kind: "replace", note: candidate };
}
