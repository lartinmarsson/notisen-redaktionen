/**
 * Speed: the quick line ("kvittensraden"). Right after the owner writes, a cheap model says in one line what the
 * bot is about to do. The line can also seed a conversational receipt, never part of model history.
 * These are the text helpers; the calls live in tiers.ts (with the classification) and ack.ts (on its own).
 */

/** The longest line shown, " …" included. */
export const ACK_LINE_MAX = 80;

/** What the line must be; shared by the classification prompt and the ack-only prompt. */
export const ACK_LINE_RULES = [
  "Skriv som en kollega i chatten, på svenska i jag-form, högst 80 tecken.",
  "Nämn ämnet och vad du tänker göra i en naturlig mening. Variera ordvalet, till exempel ”Okej, jag kollar hur vi kan fånga upp felanmälningarna.”",
  "Utelämna känsliga uppgifter. Inga slutsatser, löften, frågor eller påståenden om utförda åtgärder.",
].join("\n");

/**
 * Washes a line from the model: one line, no quotes or markdown around it, at most ACK_LINE_MAX characters.
 * Null when it is empty, a question, or looks like an answer (several lines or sentences).
 */
export function cleanAckLine(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length !== 1) return null;
  let s = lines[0]!.replace(/\s+/g, " ");
  s = s.replace(/^(?:status)?rad\s*:\s*/i, "");
  s = s.replace(/^[\s"'`“”„«»‘’*_#>~-]+/, "").replace(/[\s"'`“”„«»‘’*_~]+$/, "");
  if (!s || s.startsWith("{") || s.endsWith("?")) return null;
  s = s.replace(/[\s.!…]+$/, "");
  // Two sentences or more: an answer, not a line about what the bot will do.
  if (/[.!?:]\s+[A-ZÅÄÖ]/.test(s)) return null;
  if (s.length < 3) return null;
  if (s.length + 2 > ACK_LINE_MAX) {
    let cut = s.slice(0, ACK_LINE_MAX - 2);
    const space = cut.lastIndexOf(" ");
    if (space > ACK_LINE_MAX / 2) cut = cut.slice(0, space);
    s = cut.replace(/[\s,;:–-]+$/, "");
  }
  return `${s} …`;
}

/** The line from a JSON answer ({"nivå": …, "rad": …}), washed; null without one. */
export function ackLineFromJson(text: string): string | null {
  const obj = text.match(/\{[\s\S]*\}/)?.[0];
  if (!obj) return null;
  try {
    const parsed = JSON.parse(obj) as Record<string, unknown> | null;
    if (parsed && typeof parsed === "object") return cleanAckLine(parsed.rad ?? parsed.line);
  } catch {
    // not quite JSON: read the field directly below
  }
  const field = obj.match(/"(?:rad|line)"\s*:\s*"((?:[^"\\]|\\.)*)"/)?.[1];
  return field ? cleanAckLine(field.replace(/\\(.)/g, "$1")) : null;
}

/** The ack-only call's answer: the line itself, or a JSON object carrying it. */
export function ackLineFromAnswer(text: string): string | null {
  return text.includes("{") ? ackLineFromJson(text) : cleanAckLine(text);
}
