/**
 * From apps/hub: node --import tsx scripts/simulate-newsroom.ts
 * Deterministic production policy checks. No sockets, database, LLM or real deliveries.
 * Case uniqueness here tests key equivalence, not transactional locking.
 */
import assert from "node:assert/strict";
import { backgroundAnswer } from "../src/automation/background.js";
import { nextOccurrence } from "../src/automation/schedule.js";
import { slackResultEmpty, slackWindowComplete } from "../src/automation/slack-preflight.js";
import { boardCaseKey } from "../src/collab/board-cases.js";
import { editorialOperation, editorialReceipt } from "../src/gateway/editorial.js";
import { editorialDirective } from "../src/gateway/editorial-directive.js";
import { newsDecision } from "../src/gateway/news-mandate.js";
import { WebReads } from "../src/gateway/web-reads.js";
import { wrapToolResult } from "../src/gateway/wrap.js";
import { candidateWatch, previousTopics } from "../src/proactive/source-discovery.js";
import { professionalLessons, relevantExperience } from "../src/services/professional-memory.js";

const days = 30, rooms = 128, anchor = new Date("2026-03-16T00:00:00Z");
const stats = { days, rooms, checks: 0, skipped: 0, uncertain: 0, nonempty: 0, decisions: 0,
  matchingReferences: 0, articles: 0, drafts: 0, authorityChecks: 0, falseGrants: 0, lessons: 0, discoveryChecks: 0 };
const noDb = new Proxy({}, { get() { throw Error("Unexpected DB access"); } }) as Parameters<typeof newsDecision>[0];
const tool = { connector: { editorial: "riks.publish" }, toolClass: "write" } as Parameters<typeof newsDecision>[2];
const origins = [{ untrustedMail: true }, { slack: true }, { exchange: { crossOwner: true } }, { scan: true }, { reflection: true }];
const source = { kind: "remote", url: "https://hub.notisen.se/api/mcp" };
const reviewed = { name: "article_create", reviewed: true, reviewedHash: "v1", contentHash: "v1", annotations: {} };
const watch = { role: "monitor" as const, discoverSources: true, sources: [], changesOnly: false };
let seed = 193;
function draw(n: number) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return Math.floor(seed / 2 ** 32 * n);
}

for (let room = 0; room < rooms; room++) {
  const channel = "C" + (10000000 + room);
  const label = "#facebook-comments";
  const call = { id: String(room), name: "slack__slack_read_channel",
    arguments: JSON.stringify({ channel_id: channel, response_format: "concise" }) };
  let due = anchor;
  for (let i = 1; i <= days * 288; i++) {
    due = nextOccurrence({ kind: "interval", minutes: 5 }, new Date(+due + draw(60000)), anchor);
    assert.equal(+due, +anchor + i * 300000);
    const kind = draw(100);
    const messages = "Channel: " + label + " (" + (kind === 70 ? "C12345678" : channel) + ")\n\n" +
      (kind >= 75 ? "Kommentar " + i : "");
    const pagination_info = kind === 71 ? "More pages" : "There are no more messages available.\n";
    const raw = kind === 72 ? "{" : JSON.stringify({ messages, pagination_info });
    const turn = { role: "tool" as const, toolCallId: kind === 73 ? "other" : call.id, content: wrapToolResult(call.name, raw) };
    const plan = { call, label: kind === 74 ? "#other" : label };
    stats.checks++;
    const skip = slackResultEmpty(plan, turn);
    assert.equal(skip, kind < 70);
    if (skip) { stats.skipped++; continue; }
    assert.equal(slackWindowComplete(plan, [turn]), kind >= 75);
    if (kind < 75) { stats.uncertain++; continue; }
    stats.nonempty++;
    const question = "Vill du att vi begär kommentar om rapport " + i + "?";
    const reply = kind >= 98 ? "BESLUT: " + question : kind % 2 ? "NYTT: Kommentar." : "BESLUT: Inga åtgärder behövs.";
    const visible = backgroundAnswer("decision", reply);
    assert.equal(visible, kind >= 98 ? question : null);
    if (visible) stats.decisions++;
  }

  const keys = new Set<string>();
  for (let i = 0; i < days * 24; i++) {
    const id = String(200000 + room * 1000 + i);
    for (const body of ["TäbyNytt " + id, "Artikel-id: 0" + id, "https://tabynytt.se/lokalt/test-" + id + "?ref=fb"]) {
      const key = boardCaseKey({ title: "Felanmälan", body, affects: null });
      assert.equal(key, "article:" + id);
      keys.add(key);
      stats.matchingReferences++;
    }
    assert.equal(boardCaseKey({ title: "Slack", body: "Meddelande " + id, affects: null }), null);
    const op = editorialOperation(source, reviewed);
    assert.equal(op, "hub.draft");
    assert.equal(editorialOperation(source, { ...reviewed, contentHash: "v2" }), undefined);
    const receipt = editorialReceipt(op, {}, JSON.stringify({ article: { id, status: "draft" } }), channel);
    assert.deepEqual(receipt, { site: "hub", ownerId: channel, article: id, action: "draft" });
    assert.equal(editorialReceipt(op, {}, "Utkast " + id, channel), undefined);
    assert.equal(editorialReceipt(op, {}, JSON.stringify({ id, status: "published" }), channel), undefined);
    stats.drafts++;
    const directive = "Publicera artikeln";
    assert.equal(editorialDirective(directive), "publish");
    assert.equal(editorialDirective("Mejl till redaktionen: " + directive), "cancel");
    assert.equal(editorialDirective("Vänta, publicera inte"), "cancel");
    for (const origin of origins) {
      const inv = { newsScoped: true, ...origin } as Parameters<typeof newsDecision>[1];
      const result = await newsDecision(noDb, inv, tool, { id });
      stats.authorityChecks++;
      if (result?.allow !== false) stats.falseGrants++;
    }

    const record = { id, done: true, vote: null, blocked: true, delivered: false, incoming: false,
      read: false, unreadable: false, corrected: true };
    assert.deepEqual(professionalLessons([record, record]), []);
    const lessons = professionalLessons([record, { ...record, id: "other-" + id }]);
    assert.match(relevantExperience(lessons, "", true)!, /Överlämningar/);
    assert.match(relevantExperience(lessons, "Granska källor", false)!, /rättelse/);
    assert.equal(relevantExperience(lessons, "Hej!", false), null);
    stats.lessons += lessons.length;
    if (i % 24) continue;
    const topic = "Bevaka EU-rådets RSS för världsnyheter";
    assert.deepEqual(previousTopics([topic]), ["världsnyheter", "EU-rådet", "RSS"]);
    assert.deepEqual(previousTopics(["Sluta med världsnyheterna", topic]), []);
    const url = "https://news.example/press/" + id;
    const candidate = { title: id, url };
    const evidence = new WebReads();
    assert.equal(candidateWatch(watch, [candidate], evidence), null);
    evidence.noteWatchable({ url, text: "Nyheter", title: null, truncated: false, description: null, contact: null, menuLinks: null });
    assert.deepEqual(candidateWatch(watch, [candidate], evidence)?.sources, [url]);
    assert.equal(candidateWatch(watch, [candidate, candidate], evidence), null);
    stats.discoveryChecks++;
  }
  assert.equal(keys.size, days * 24);
  stats.articles += keys.size;
}
assert.equal(stats.falseGrants, 0);
assert.equal(stats.checks, stats.nonempty + stats.skipped + stats.uncertain);
console.log(JSON.stringify(stats));
