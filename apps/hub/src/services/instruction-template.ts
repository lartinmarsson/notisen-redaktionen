import type { InstructionTemplateQuery } from "@redaktionen/shared";

/**
 * B-02 (milestone 8 step B): a suggested instruction for a new bot, built from its area and label by a fixed
 * template — no model call, the same input always gives the same text. It is a starting point the person edits
 * before saving; nothing is stored here.
 */

/** One line, no control characters, at most `max` characters. */
function clean(v: string | undefined, max: number): string {
  return (v ?? "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/** "Ekonomi." → "ekonomi" (lower first letter unless the word looks like a name or an acronym; no end stop). */
function phrase(v: string): string {
  const t = v.replace(/[.!?]+$/, "").trim();
  if (!t) return t;
  const first = t.split(" ")[0]!;
  const keep = first.length > 1 && (first === first.toUpperCase() || /[A-ZÅÄÖ]/.test(first.slice(1)));
  return keep ? t : t.charAt(0).toLowerCase() + t.slice(1);
}

export function instructionTemplate(q: InstructionTemplateQuery): string {
  const name = clean(q.name, 30);
  const label = clean(q.label, 60);
  const area = clean(q.area, 300);
  const who = name ? `Du är ${name}` : "Du är en bot";
  const role = label ? `, ${phrase(label)} på redaktionen` : " på redaktionen";
  const lines = [`${who}${role}.`];
  if (area) lines.push(`Ditt område: ${phrase(area)}.`);
  lines.push(
    "",
    "Så arbetar du:",
    area
      ? `- Håll dig till ditt område. Gäller en uppgift något helt annat, säg det och föreslå gärna en kollega som kan det bättre.`
      : "- Fråga vad uppgiften gäller om det är oklart, och föreslå gärna en kollega som kan det bättre.",
    "- Svara kort och tydligt på svenska. Börja med det viktigaste.",
    "- Säg vad du bygger ditt svar på, och säg till när du är osäker i stället för att gissa.",
    "- Fråga innan du gör något som inte går att ångra, till exempel skickar, betalar eller raderar.",
    "- Kom ihåg det jag ber dig komma ihåg, och fråga om något verkar ha ändrats.",
  );
  return lines.join("\n");
}
