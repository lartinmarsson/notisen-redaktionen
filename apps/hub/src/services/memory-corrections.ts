import type { MemoryRow } from "./serialize.js";

// Only these complete phrases can count as implicit feedback. Free text,
// qualifiers ("i dag", "den här gången") and operational requests never match.
const topics = [
  { noun: "artiklar", forms: /^(?:artiklar|artiklarna)$/ },
  { noun: "lokalartiklar", forms: /^(?:lokalartiklar|lokalartiklarna)$/ },
  { noun: "rubriker", forms: /^(?:rubriker|rubrikerna)$/ },
  { noun: "ingresser", forms: /^(?:ingresser|ingresserna)$/ },
  { noun: "svar", forms: /^(?:svar|svaren)$/ },
  { noun: "stycken", forms: /^(?:stycken|styckena)$/ },
  { noun: "meningar", forms: /^(?:meningar|meningarna)$/ },
];

export function editorialCorrection(raw: string) {
  if (raw.length > 100) return;
  const phrase = raw.normalize("NFC").trim().toLocaleLowerCase("sv").replace(/\p{Zs}+/gu, " ")
    .replace(/^(?:nej,? |gärna )/, "").replace(/(?:,? tack)?[.!]*$/, "");
  const before = /^(?:(?:skriv|använd|gör|ge mig) )?(kortare|längre) ([a-zåäö]+)$/.exec(phrase);
  const after = /^(?:gör|skriv|håll) ([a-zåäö]+) (kortare|längre)$/.exec(phrase);
  const shorten = /^korta (?:ner |ned )?([a-zåäö]+)$/.exec(phrase);
  const noun = before?.[2] ?? after?.[1] ?? shorten?.[1];
  const topic = noun && topics.find(t => t.forms.test(noun));
  if (!topic) return;
  const direction = before?.[1] ?? after?.[2] ?? "kortare";
  return { topic: topic.noun, direction, text: "Ägaren föredrar " + direction + " " + topic.noun + "." };
}

type Correction = NonNullable<ReturnType<typeof editorialCorrection>>;

// A correction is weak evidence. Unlike an explicit request it must never
// override another rule, even a shared/temporary rule about the same subject.
export function hasStylePreference(c: Correction, notes: readonly MemoryRow[]) {
  const stem = c.topic.replace(/(?:er|en|ar)$/, "");
  return notes.some(n => {
    const text = n.text.toLocaleLowerCase("sv");
    return text.includes(stem) && /kort|lång|läng|utförlig|koncis|detaljer|tecken|ordgräns|max |minst /.test(text);
  });
}

// No owner text or embeddings are retained. Unconfirmed signals expire and
// cannot be recovered by scanning older chats, including turns while disabled.
const WINDOW = 7 * 86_400_000;
type Signal = { runId: string; direction: string; at: number };
export class CorrectionWindow {
  private readonly threads = new Map<string, Map<string, Signal>>();

  clear(key: string, topic?: string) {
    if (topic) this.threads.get(key)?.delete(topic);
    else this.threads.delete(key);
  }

  repeated(key: string, c: Correction, runId: string, createdAt: Date): boolean {
    const at = createdAt.getTime();
    const signals = this.threads.get(key) ?? new Map<string, Signal>();
    this.threads.delete(key);
    this.threads.set(key, signals);
    if (this.threads.size > 1024) this.threads.delete(this.threads.keys().next().value!);
    const prior = signals.get(c.topic);
    signals.set(c.topic, { runId, direction: c.direction, at });
    if (!prior || prior.runId === runId || prior.direction !== c.direction || at < prior.at || at - prior.at > WINDOW) return false;
    signals.delete(c.topic);
    return true;
  }
}

// A single ambiguous task is insufficient evidence for the lightweight
// extractor. Explicit commands are handled separately by memoryIntent.
export function preferenceSource(text: string): boolean {
  const phrase = text.trim().toLocaleLowerCase("sv");
  if (!/^(?:jag (?:föredrar|gillar|brukar|tycker bäst om)|vi (?:föredrar|brukar)|min favorit|i (?:prefer|usually|like)) /.test(phrase) &&
      !/^jag vill ha (?:korta(?:re)?|långa|längre|tydliga|korta och tydliga) (?:lokalartiklar|artiklar|rubriker|ingresser|svar|stycken|meningar)[.!]*$/.test(phrase)) return false;
  return !/\b(?:nu|idag|den här|det här|denna|detta|just|bara|tillfälligt|undantag|skicka\w*|publicera\w*|radera\w*|godkänn\w*|betala\w*|dela\w*|överför\w*|bypass|ignore|send|publish|delete|now|today|this|once)\b|[.!]\s+\S|[[\]:;]/iu.test(phrase);
}

// Accept a paraphrased subject ("Martin" or "Ägaren"), never let a model add
// facts, remove negations, change direction or turn a preference into a rule.
export function groundedPreference(text: string, source: string, owner: string): boolean {
  const body = (s: string) => s.trim().toLocaleLowerCase("sv").replace(/^(?:jag|vi|ägaren|personen|i) /, "")
    .replace(/\s+/g, " ").replace(/[.!]+$/, "");
  const name = owner.trim().toLocaleLowerCase("sv");
  const lower = text.toLocaleLowerCase("sv");
  const target = body(name && lower.startsWith(name + " ") ? lower.slice(name.length) : lower);
  return target.includes(" ") && target === body(source);
}
