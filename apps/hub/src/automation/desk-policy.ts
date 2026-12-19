import { z } from "zod";
import { riksLinkHash } from "../gateway/editorial.js";

export const minute = 60_000;
export const hour = 60 * minute;
const stockholm = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm", dateStyle: "short", timeStyle: "short" });
export function localTime(ms: number) {
  const [day, clock] = stockholm.format(ms).split(" ");
  const [h, m] = clock!.split(":").map(Number);
  return { day: day!, minutes: 60 * h! + m! };
}

export const story = z.object({
  id: z.string().uuid(), title: z.string().trim().min(1), url: z.string().refine(u => !!riksLinkHash(u)),
  published_at: z.string().refine(v => Number.isFinite(Date.parse(v))), score: z.number().min(0).max(100).nullish(),
  status: z.literal("published"), visible_to_readers: z.literal(true), category: z.string(),
  top: z.boolean(), breaking: z.boolean(),
});
export const page = z.object({ top_story: story.nullable(), breaking: z.array(story), latest: z.array(story) });
export const details = story.extend({
  lede: z.string().nullish(), content_html: z.string(), event_id: z.string().nullish(),
  image: z.object({ src: z.string() }).nullish(), image_ok: z.boolean().nullish(),
  sources: z.array(z.object({ url: z.string().url() })).nullish(),
});
export type Article = z.infer<typeof details>;
export type Story = z.infer<typeof story>;
export type Page = z.infer<typeof page>;
export const assessment = z.object({
  urgent: z.enum(["ongoing", "ended", "ordinary", "unclear"]),
  interest: z.enum(["exceptional", "broad", "limited", "unsuitable"]),
  reason: z.string().trim().min(1).max(220),
});
export type Assessment = z.infer<typeof assessment>;

// Only the explanation is display text. A verbose model must not invalidate an
// otherwise complete verdict. Never repair missing or unknown decision fields.
const modelAssessment = assessment.extend({
  reason: z.string().trim().min(1).max(4000).transform(text => {
    if (text.length <= 220) return text;
    const prefix = text.slice(0, 219).replace(/[\uD800-\uDBFF]$/, "");
    const space = prefix.lastIndexOf(" ");
    return (space > 140 ? prefix.slice(0, space) : prefix).trimEnd() + "…";
  }),
}).pipe(assessment);

export function readAssessment(text: string): Assessment {
  const json = text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, "");
  return modelAssessment.parse(JSON.parse(json));
}

export function planFront(p: Page, at: number, since: number, incoming: Story | undefined,
  verdicts: Map<string, Assessment>) {
  const top = p.top_story;
  const breaking = new Set(p.breaking.map(s => s.id));
  const edits: { id: string; top?: boolean; breaking?: boolean }[] = [];
  for (const s of p.breaking) {
    if (verdicts.get(s.id)?.urgent === "ended") {
      edits.push({ id: s.id, breaking: false });
      breaking.delete(s.id);
    }
  }
  const fresh = incoming && !breaking.has(incoming.id) && at - Date.parse(incoming.published_at) < hour &&
    verdicts.get(incoming.id)?.urgent === "ongoing" && breaking.size < 3;
  if (fresh && incoming) breaking.add(incoming.id);
  const conflict = top && breaking.has(top.id);
  const expired = !!incoming && at - since >= hour;
  const promote = incoming && !breaking.has(incoming.id) && incoming.id !== top?.id &&
    (!top || expired || conflict || rank(incoming, verdicts) > rank(top, verdicts));
  // Clear a conflict by putting a different, published story on top first.
  // Never rotate an ordinary top simply because a timer fired.
  const next = promote ? incoming : (conflict || !top || (expired && incoming && breaking.has(incoming.id)) ? p.latest.filter(s =>
    !breaking.has(s.id) && s.id !== top?.id && at - Date.parse(s.published_at) < 24 * hour)
    .sort((a, b) => rank(b, verdicts) - rank(a, verdicts))[0] : undefined);
  if (next) edits.push({ id: next.id, top: true, breaking: false });
  else if (conflict) edits.push({ id: top.id, top: false, breaking: true });
  if (fresh && incoming && (!conflict || next || top?.id !== incoming.id))
    edits.push({ id: incoming.id, top: false, breaking: true });
  return edits;
}

const adjustment = { exceptional: 6, broad: 3, limited: 0, unsuitable: -12 };
function rank(s: Story, decisions: Map<string, Assessment>) {
  return (s.score ?? 50) + adjustment[decisions.get(s.id)?.interest ?? "limited"];
}

export type Candidate = {
  id: string; url: string; title: string; category: string; at: number; score: number;
  assessment: Assessment; fingerprint: string; topic: string[]; image: string
};
export type Share = { at: number; key: string; title: string; category?: string; topic?: string[]; image?: string };

export function related(c: Candidate, s: Share) {
  if (c.url === s.key || s.topic?.some(k => c.topic.includes(k))) return true;
  const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\d]{4,}/gu) ?? []);
  const a = words(c.title), b = words(s.title);
  const common = [...a].filter(w => b.has(w)).length;
  return c.title === s.title || (common >= 3 && common >= 0.65 * Math.min(a.size, b.size)) ||
    (!!c.image && c.image === s.image && common >= 2 && c.at - s.at < 6 * hour);
}
export function selectShare(queue: Candidate[], shares: Share[], now: number) {
  const { day, minutes } = localTime(now);
  const today = shares.filter(s => localTime(s.at).day === day);
  if (today.length >= 8) return;
  const last = shares.reduce<Share | undefined>((a, b) => !a || a.at < b.at ? b : a, undefined);
  const gap = last ? (now - last.at) / minute : Infinity;
  // Six regular places, two reserved for late or exceptional news.
  const available = [7, 10, 13, 16, 18, 20].filter(h => minutes >= h * 60).length;
  let best: Candidate | undefined, value = -Infinity;
  for (const c of queue) {
    const age = now - c.at, grade = c.assessment.interest;
    const urgent = c.assessment.urgent === "ongoing" && age < hour;
    const large = grade === "exceptional" && c.score >= 80;
    if (age < 0 || age > 4 * hour || grade === "unsuitable" || c.assessment.urgent === "unclear" ||
      (c.assessment.urgent === "ongoing" && !urgent) || shares.some(s => related(c, s))) continue;
    // When two reports cover the same event, send only the newer version.
    if (queue.some(n => n.at > c.at && n.at <= now && n.topic.some(k => c.topic.includes(k)))) continue;
    if (!urgent) {
      if (minutes < 7 * 60 || minutes >= 22 * 60 + 30 || gap < (large ? 50 : 90)) continue;
      if (today.length >= available && !(large && today.length < available + 1)) continue;
      if (grade === "limited" || c.score < (minutes >= 18 * 60 && today.length < 5 ? 55 : 60)) continue;
    }
    const quality = (urgent ? 200 : 0) + (large ? 12 : 0) + c.score - age / hour * 4 -
      (last?.category === c.category ? 9 : 0) - (last?.image === c.image ? 12 : 0);
    if (quality > value) { best = c; value = quality; }
  }
  return best;
}
