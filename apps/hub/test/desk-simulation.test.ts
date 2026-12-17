import { strict as assert } from "node:assert";
import { expect, it } from "vitest";
import { planFront, hour, minute, selectShare, localTime, type Story, type Share, type Assessment, type Candidate } from "../src/automation/desk-policy.js";

const broad: Assessment = { urgent: "ordinary", interest: "broad", reason: "Stor räckvidd" };
const seedStory = { category: "sverige", url: "https://notisen.se/sverige/test", status: "published" as const, visible_to_readers: true as const, breaking: false, top: false };
const make = (n: number, at: number, score: number): Story => ({ ...seedStory, id: String(n), title: "Nyhet " + (10000 + n), published_at: new Date(at).toISOString(), score });
it("rotates after 60 min at publication, keeps the chosen story before that and never duplicates breaking", () => {
  const now = Date.now();
  const current = make(1, now - 3 * hour, 85), news = make(2, now, 65), alternative = make(3, now - hour, 64);
  const p = { top_story: current, breaking: [], latest: [news, current, alternative] };
  expect(planFront(p, now, now - 60 * minute + 1, news, new Map())).toEqual([]);
  expect(planFront(p, now, now - 60 * minute, news, new Map())).toEqual([{ id: "2", top: true, breaking: false }]);
  expect(planFront(p, now, now - 2 * hour, undefined, new Map())).toEqual([]);
  expect(planFront(p, now, now - minute, { ...news, score: 99 }, new Map())[0]?.id).toBe("2");
  const decisions = new Map([["2", { ...broad, urgent: "ongoing" as const }]]);
  expect(planFront(p, now, now - minute, news, decisions)).toEqual([{ id: "2", top: false, breaking: true }]);
  expect(planFront({ ...p, top_story: news }, now, now, news, decisions)).toEqual([
    { id: "1", top: true, breaking: false }, { id: "2", top: false, breaking: true }]);
  expect(planFront({ ...p, breaking: [news] }, now, now, undefined, new Map([["2", { ...broad, urgent: "ended" }]])))
    .toEqual([{ id: "2", breaking: false }]);
});

it("uses Stockholm dates at daylight saving and midnight", () => {
  expect(localTime(Date.parse("2026-03-29T01:00Z")).minutes).toBe(180);
  expect(localTime(Date.parse("2026-10-25T01:00Z")).minutes).toBe(120);
  expect(localTime(Date.parse("2026-06-17T22:00Z")).day).toBe("2026-06-18");
});

it("simulates editorial days with a fixed seed, competing stories, missed slots and manual posts", () => {
  let seed = 7623551;
  function roll(n: number) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor(seed * n / 4294967296); }
  const days = process.env.DESK_STRESS === "1" ? 12000 : 80;
  const stats = { days, articles: 0, rounds: 0, changed: 0, breaking: 0, shares: 0, within: 0, above: 0, under: 0, byMode: [0, 0, 0, 0] };
  for (let d = 0; d < days; d++) {
    const start = Date.UTC(2026, 0, d + 1, 5);
    const mode = d % 4;
    const count = [4 + roll(6), 22 + roll(11), 50 + roll(35), 24 + roll(10)][mode]!;
    const slots = Array.from({ length: count }, () => mode === 3 ? roll(21) + 15 : roll(62)).sort((a, b) => a - b);
    const queue: Candidate[] = [], shares: Share[] = [];
    const selected = new Set<string>();
    const decisions = new Map<string, Assessment>();
    if (d % 7 === 0) shares.push({ key: "manual", title: "Annat", at: start });
    let idx = 0, top = make(0, start, 60), since = start;
    for (let n = 0; n < 66; n++) {
      const now = start + n * 15 * minute;
      while (slots[idx] === n) {
        idx++;
        stats.articles++;
        const score = 48 + roll(50), news = make(idx, now, score);
        const decision: Assessment = { ...broad, interest: score > 89 ? "exceptional" : score >= 65 ? "broad" : score < 55 ? "unsuitable" : "limited", urgent: roll(100) < 2 ? "ongoing" : "ordinary" };
        decisions.set(news.id, decision);
        const edits = planFront({ top_story: top, breaking: [], latest: [top, news] }, now, since, news, decisions);
        if (decision.urgent === "ongoing") { assert(edits.some(x => x.breaking && x.id === news.id)); stats.breaking++; }
        else if (now - since >= hour) assert(edits.some(e => e.id === news.id && e.top));
        for (const edit of edits) {
          assert(!(edit.top && edit.breaking));
          if (edit.top) { top = news; since = now; stats.changed++; }
        }
        if (roll(100) < 26) continue;
        const id = roll(10) === 0 ? String(idx - 1) : news.id;
        queue.push({
          id, url: "https://notisen.se/test/" + id, at: now, category: String(roll(6)), score, title: news.title,
          assessment: decision, fingerprint: id, topic: [id], image: id
        });
      }
      stats.rounds++;
      const c = selectShare(queue, shares, now);
      if (!c) continue;
      assert(!selected.has(c.id));
      assert(now - c.at <= 4 * hour && c.assessment.interest !== "unsuitable");
      selected.add(c.id);
      shares.push({ at: now, key: c.url, title: c.title, topic: c.topic, image: c.image, category: c.category });
      stats.shares++;
      if (shares.length > 8) stats.above++;
    }
    if (shares.length >= 5 && shares.length <= 8) { stats.within++; stats.byMode[mode]!++; }
    if (shares.length < 5) stats.under++;
  }
  expect(stats.above).toBe(0);
  expect(stats.byMode[1]!).toBeGreaterThan(days / 4 * 0.8);
  console.log("DESK", JSON.stringify(stats));
}, 240_000);
