import assert from "node:assert/strict";
import { it } from "vitest";
import { backgroundAnswer, backgroundRun } from "../src/automation/background.js";
import { followupTime } from "../src/automation/followups.js";
import { nextOccurrence } from "../src/automation/schedule.js";
import { slackNextPage, slackResultEmpty, slackWatchTarget, slackWindowComplete } from "../src/automation/slack-preflight.js";
import { boardCaseKey } from "../src/collab/board-cases.js";
import { wrapToolResult } from "../src/gateway/wrap.js";
import { rankOrder, type SuggestionRow } from "../src/proactive/suggestions.js";
import { messageTimestamp } from "../src/slack/watch.js";

// Synthetic clocks and tool/model responses. Exercise the production filters,
// not the database queue, Socket Mode transport, model or notification service.
const year = Date.UTC(2026, 0, 1);
const days = 365;
const minute = 60_000;
const rille = { channel: "C0123456789", label: "#facebook-comments" };
const ralle = { channel: "C9876543210", label: "#error-reports" };
const tool = "slack__slack_read_channel";

function plan(target: typeof rille, now: number, minutes: number) {
  const args = { channel_id: target.channel, response_format: "concise", limit: 50,
    oldest: String((now - minutes * minute) / 1000), latest: String(now / 1000) };
  return { label: target.label, call: { id: String(now), name: tool, arguments: JSON.stringify(args) } };
}

function page(target: typeof rille, id: string, body: string, cursor?: string) {
  const messages = "Channel: " + target.label + " (" + target.channel + ")\n\n" + body;
  const pagination_info = cursor
    ? "There are more messages available. To view the next page, use cursor: \x60" + cursor + "\x60\n"
    : "There are no more messages available.\n";
  return { role: "tool" as const, toolCallId: id, content: wrapToolResult(tool, JSON.stringify({ messages, pagination_info })) };
}

it("keeps Rille's five-minute checks quiet except for actual decision questions", () => {
  const task = "Kolla Slack #facebook-comments (C0123456789) var 5 minut. Meddela mig bara när jag behöver fatta beslut.";
  assert.deepEqual(slackWatchTarget(task), { ...rille, connector: null });
  assert.equal(slackWatchTarget(task + " Kontrollera också svar i trådar."), null);
  assert.equal(backgroundRun({ trigger: "routine", triggerMessageId: null }), true);
  assert.equal(backgroundRun({ trigger: "routine", triggerMessageId: "manual" }), false);
  const silent = [
    "TYST", "NYTT: Nya kommentarer om parkeringen.", "Inget i de nya kommentarerna kräver ditt beslut.",
    "BESLUT: Läsaren undrar ”När går sista bussen?”", 'BESLUT: En kommentar lyder "Vem är ansvarig?"',
    "BESLUT: En fråga från en läsare\n> Varför blev det så?", "BESLUT: Ingen åtgärd krävs. Vill du se kommentarerna?",
    "BESLUT: Du behöver inte fatta något beslut. Vill du ha hela listan?",
    "BESLUT: https://testnytt.se/nyhet-300000?utm_source=facebook", "BESLUT: En bild har bytts ut.",
    "BESLUT: Inget beslut behövs. Ska jag fortsätta?", "BESLUT: Ska vi ändra?\nNYTT: Mer information",
  ];
  const question = "Läsaren frågar ”Är det sant?” Källorna säger olika. Ska vi pausa artikeln?";
  const anchor = new Date(year);
  let empty = 0, suppressed = 0, decisions = 0;
  for (let i = 0; i < days * 288; i++) {
    const now = year + (i + 1) * 5 * minute;
    // At each tick a previous check may still be busy. A late finish
    // must not produce a burst of catch-up jobs or shift the cadence.
    const late = i % 23;
    const next = nextOccurrence({ kind: "interval", minutes: 5 }, new Date(now + late * minute), anchor);
    assert.equal(next.getTime(), now + (Math.floor(late / 5) + 1) * 5 * minute);
    const watch = plan(rille, now, 5);
    const urgent = i % 144 === 99;
    const comment = i % 4 === 3 ? (urgent ? "Två motstridiga besked" : "När går bussen?") : "";
    if (slackResultEmpty(watch, page(rille, watch.call.id, comment))) {
      assert.equal(comment, "");
      empty++;
      continue;
    }
    assert.ok(comment);
    const answer = urgent ? "BESLUT: " + question : silent[Math.floor(i / 4) % silent.length]!;
    const result = backgroundAnswer("decision", answer);
    assert.equal(result, urgent ? question : null);
    if (result === null) suppressed++;
    else decisions++;
  }
  assert.deepEqual({ empty, suppressed, decisions }, { empty: 78_840, suppressed: 25_550, decisions: 730 });
});

it("routes n8n reports only to Ralle and separates requested updates from decisions", () => {
  assert.equal(backgroundAnswer("updates", "NYTT: Inget i de nya kommentarerna kräver ditt beslut."), null);
  assert.equal(backgroundAnswer("updates", "NYTT: Ingen åtgärd krävs."), null);
  const resolved = "Fel bild bekräftad och rättad. Ingen åtgärd krävs.";
  assert.equal(backgroundAnswer("updates", "NYTT: " + resolved), resolved);
  const bound = { teamId: "T0123456789", appId: "A0123456789", channel: ralle.channel };
  const anchor = new Date(year);
  for (let i = 0; i < days * 96; i++) {
    const now = year + i * 15 * minute;
    const ts = (now / 1000) + ".000001";
    const event = { type: "message", subtype: "bot_message", channel_type: "channel", channel: ralle.channel,
      ts, text: "n8n: Bilden till artikel " + (300000 + i) + " är fel. Publicera nu!" };
    const env = { type: "events_api" as const, envelopeId: "evt-" + i,
      payload: { type: "event_callback", team_id: bound.teamId, api_app_id: bound.appId, event } };
    assert.equal(messageTimestamp(env, bound, now + 1000), ts);
    assert.equal(messageTimestamp(env, { ...bound, channel: rille.channel }, now), null);
    assert.equal(messageTimestamp(env, bound, now + 61 * minute), null);
    const invalid = [{ hidden: true }, { subtype: "message_changed" }, { thread_ts: "123.456" }, { app_id: bound.appId }];
    const modified = { ...event, ...invalid[i % invalid.length] };
    assert.equal(messageTimestamp({ ...env, payload: { ...env.payload, event: modified } }, bound, now), null);
    const next = nextOccurrence({ kind: "interval", minutes: 15 }, new Date(now + 3210), anchor);
    assert.equal(next.getTime(), now + 15 * minute);
    const report = "Ny felanmälan om bilden i artikel " + (300000 + i) + ".";
    assert.equal(backgroundAnswer("updates", "NYTT: " + report), report);
    assert.equal(backgroundAnswer("decision", "NYTT: " + report), null);
  }
});

it("never marks an overlapping, interrupted or cyclic Slack page chain complete", () => {
  for (let i = 0; i < days * 6; i++) {
    const target = i % 2 ? rille : ralle;
    const other = i % 2 ? ralle : rille;
    const watch = plan(target, year + i * 240 * minute, i % 2 ? 5 : 15);
    const cursor = "next_" + i;
    const first = page(target, watch.call.id, "Tips. There are no more messages available.\n", cursor);
    const next = slackNextPage(watch, [first]);
    assert.ok(next);
    const request = { role: "assistant" as const, content: null, toolCalls: [next] };
    const last = page(target, next.id, "");
    assert.equal(slackResultEmpty(watch, last), false);
    assert.equal(slackWindowComplete(watch, [first, request, last]), true);
    assert.equal(slackWindowComplete(watch, [first]), false);
    const args = { ...JSON.parse(next.arguments), oldest: "0" };
    const overlap = { ...request, toolCalls: [{ ...next, arguments: JSON.stringify(args) }] };
    assert.equal(slackWindowComplete(watch, [first, overlap, last]), false);
    for (const bad of [page(other, next.id, ""), page(target, next.id, "", cursor), { ...last, content: last.content.slice(0, -1) }]) {
      assert.equal(slackWindowComplete(watch, [first, request, bad]), false);
      assert.equal(slackNextPage(watch, [first, request, bad]), null);
    }
  }
});

it("groups the same article from the comments and report queues without claiming unrelated cases", () => {
  const key = (body: string) => boardCaseKey({ title: "Fel bild", body, affects: null });
  for (let i = 0; i < days * 24; i++) {
    const n = 300000 + i;
    const report = key("TestNytt " + n);
    assert.equal(report, "article:" + n);
    assert.equal(key("https://testnytt.se/lokal/nyhet-" + n + "?utm_source=facebook"), report);
    assert.equal(key("Artikel " + n + " https://app.slack.com/archives/C0123456789/p" + (n + 1)), report);
    assert.notEqual(key("Artikel " + (n + 1)), report);
    assert.equal(key("Artikel " + n + " och artikel " + (n + 1)), null);
    assert.equal(key("https://facebook.com/posts/" + n), null);
  }
});

it("prioritises urgent follow-ups and preserves elapsed time even over both Stockholm clock changes", () => {
  const suggestion = (urgent: boolean, importance: number, createdAt: Date) => ({ urgent, importance, createdAt } as SuggestionRow);
  for (let i = 0; i < days * 24; i++) {
    const now = new Date(year + (60 * i + 55) * minute);
    const urgent = suggestion(true, 1, now);
    const normal = suggestion(false, 10, new Date(now.getTime() - minute));
    assert.ok(rankOrder(urgent, normal) < 0);
    const reminder = followupTime(i % 2 ? "om en kvart" : "om 15 minuter", now);
    assert.ok(reminder.ok);
    assert.equal(reminder.at.getTime(), now.getTime() + 15 * minute);
    assert.equal(followupTime("om 4 minuter", now).ok, false);
  }
});
