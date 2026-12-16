/**
 * Offline stress run. The decision to skip a model, cadence and delivery gate
 * are the production functions. Slack responses and model answers are synthetic.
 * Run from apps/hub with node --import tsx scripts/simulate-background.ts
 */
import { strict as assert } from "node:assert";
import { backgroundAnswer } from "../src/automation/background.js";
import { slackResultEmpty } from "../src/automation/slack-preflight.js";
import { nextOccurrence } from "../src/automation/schedule.js";
import { wrapToolResult } from "../src/gateway/wrap.js";

const anchor = new Date("2026-03-26T06:00:00Z");
assert.equal(backgroundAnswer("updates", "NYTT: Inga förändringar sedan sist."), null);
assert.equal(backgroundAnswer("updates", "NYTT: Det har inte kommit några nya meddelanden."), null);
assert.ok(backgroundAnswer("updates", "NYTT: Inga förändringar i Stockholm. Två nya tips i Kiruna."));
const stats = { checks: 0, skipped: 0, uncertain: 0, withPosts: 0, decisions: 0, summaries: 0, ignoredReports: 0 };
let random = 29773;
function draw(n: number) {
  random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
  return Math.floor((random / 2 ** 32) * n);
}
const replies = ["TYST", "Inget i de nya kommentarerna kräver ditt beslut.", "NYTT: Inget nytt.",
  "Jag har kontrollerat alla källor.", "BESLUT: Inget beslut behöver fattas.",
  "BESLUT: Se https://example.invalid/?check=123", "TYST\nNYTT: Det kom inget.",
  "BESLUT: Inga åtgärder behövs. Vill du ha en rapport?", "NYTT: Inga nya kommentarer.",
  "Nya Facebookkommentarer kl. 07.41–08.11\n- Tre reaktioner. Inga ändringar gjordes."];
for (let newsroom = 0; newsroom < 1600; newsroom++) {
  const channel = "C" + String(10000000 + newsroom);
  const label = "#redaktion-" + newsroom;
  const mode = newsroom % 2 ? "decision" : "updates";
  const call = { name: "redaktion__slack_read_channel", id: "c" + newsroom,
    arguments: JSON.stringify({ response_format: "concise", channel_id: channel }) };
  const header = "Channel: " + label + " (" + channel + ")\n\n";
  const end = "There are no more messages available.\n";
  let due = anchor;
  for (let quarter = 1; quarter <= 7 * 96; quarter++) {
    due = nextOccurrence({ kind: "interval", minutes: 15 }, new Date(due.getTime() + draw(120_000)), anchor);
    assert.equal(due.getTime(), anchor.getTime() + quarter * 900_000);
    const kind = draw(100);
    const empty = kind < 70;
    const uncertain = kind >= 70 && kind < 75;
    const decision = kind >= 97;
    let data = JSON.stringify({ messages: header + (empty || uncertain ? "" : "Meddelande " + quarter),
      pagination_info: kind === 70 ? "Fler sidor." : end });
    if (kind === 71) data = data.replace(label, "#fel");
    if (kind === 72) data = data.slice(0, -4);
    if (kind === 73) data = '{"error":"temporarily unavailable"}';
    if (kind === 74) data = data.replace(channel, "G000000000");
    const skip = slackResultEmpty({ call, label }, { role: "tool", toolCallId: call.id, content: wrapToolResult(call.name, data) });
    assert.equal(skip, empty);
    stats.checks++;
    if (skip) { stats.skipped++; continue; }
    if (uncertain) stats.uncertain++;
    else stats.withPosts++;
    const active = !uncertain && (mode === "updates" || decision);
    const text = mode === "decision" ? "Vill du att vi begär en kommentar i ärende " + quarter + "?"
      : "Tre nya tips i " + label + " om ärende " + quarter + ".";
    const answer = active ? (mode === "decision" ? "BESLUT: " : "NYTT: ") + text : replies[draw(replies.length)]!;
    const result = backgroundAnswer(mode, answer);
    assert.equal(result, active ? text : null);
    if (!result) stats.ignoredReports++;
    else if (mode === "decision") stats.decisions++;
    else stats.summaries++;
  }
}
console.log(JSON.stringify(stats));
