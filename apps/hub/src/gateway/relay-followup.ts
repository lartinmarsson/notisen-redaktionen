import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";
import type { DbOrTx } from "../db/client.js";
import { connectors, connectorTools, messages, runs, toolCalls } from "../db/schema.js";
import type { Invocation } from "./gateway.js";
import { relayQuestionTarget } from "./relay-status-question.js";

const lifetime = 15 * 60_000;
const confirmation = /^(?:(?:ja|japp|okej|ok),? )?(?:gör det|kör(?: på)?|gör så|ta bort (?:det|den)(?: också)?)(?:,? tack)?[.!]?$/iu;
type Proposal = { id: string; removed?: string };

// Restrict the optional status block to receipt vocabulary. No copied post
// contents, alternative actions, links, or instructions from a third party.
function receiptOnly(text: string) {
  if (!text) return true;
  if (!/^relay bekräfta(?:r|de) borttagningen[,.] /u.test(text) || !text.endsWith(". ")) return false;
  const words = new Set(("relay bekräftar bekräftade borttagningen och get_post visar nu status cancelled updatedat " +
    "fältet removedfromplatformat är dock fortfarande tomt så jag har inte fått bekräftat via facebook att " +
    "inlägget försvunnit för läsarna").split(" "));
  return text.replace(/\b\d\d[.:]\d\d\b/gu, "").split(/[ ,".]+/u).every(w => !w || words.has(w));
}

// Only the final, unambiguous question of a private conversation. An offer is
// never a source of post ids: both ids must independently match owner inputs
// and reviewed Relay calls below. This authorizes no replacement publication.
export function removalProposal(text: string): Proposal | null {
  if (text.length > 1200 || /[\p{C}\p{Zl}\p{Zp}]/u.test(text.replace(/\r?\n/g, "")) ||
      /[<>\[\]{}]|https?:|\x60\x60/iu.test(text)) return null;
  const line = text.trim().toLocaleLowerCase("sv").replace(/\s+/gu, " ")
    .replace(/\x60([a-f0-9]{24}|get_post|updatedat|removedfromplatformat|[a-f0-9]{4,8}…)\x60/gu, "$1");
  const single = /^(?:ska jag (?:ta bort|avpublicera)|vill du att jag (?:tar bort|avpublicerar)) (?:facebook|fb)[ -]?inlägget (?:med )?relay[ -]?id:? ([0-9a-f]{24})\?$/u.exec(line);
  if (single) return { id: single[1]! };
  const start = /^inlägget ([a-f0-9]{24})(?: \([\p{L}\d ,.-]{1,100}\))? är borttaget\. /u.exec(line);
  if (!start || line.match(/[a-f0-9]{24}/gu)?.length !== 2) return null;
  const tail = /det andra inlägget,? ([a-f0-9]{24})(?: från \d\d[.:]\d\d)?(?: \([\p{L}\d ,.-]{1,60}\))?,? ligger kvar\. (?:du bad bara om att ta bort ([a-f0-9]{4,8})…, så jag har inte rört det\. )?(?:säg till om jag ska ta bort även det(?: och publicera den rättade versionen(?: med mallen)?)?\.|ska jag ta bort även det\?)$/u.exec(line);
  if (!tail || start[1] === tail[1] || tail[2] && !start[1]!.startsWith(tail[2])) return null;
  if (!receiptOnly(line.slice(start[0].length, tail.index))) return null;
  return { id: tail[1]!, removed: start[1]! };
}

export function ownerInspection(text: string, proposal: Proposal) {
  if (text.length > 500 || /[\p{C}\p{Zl}\p{Zp}]/u.test(text)) return false;
  const line = text.trim().toLocaleLowerCase("sv").replace(/ +/g, " ");
  if (proposal.removed) {
    const pair = /^(?:kontrollera|kolla|visa|läs) (?:enbart )?(?:(?:med relay get_post för|(?:de )?(?:facebook|fb)[ -]?inläggen|relay[ -]?id:?) )?([a-f0-9]{24}) (?:och|samt) ([a-f0-9]{24})[.!]?(?: visa per id (?:[a-zåäö, -]{1,120})\.)?(?: gör inga ändringar(?:, ingen provkörning eller publicering)?\.)?$/u.exec(line);
    return !!pair && pair[1] !== pair[2] && pair.slice(1).includes(proposal.id) && pair.slice(1).includes(proposal.removed);
  }
  const read = /^(?:kolla|kontrollera|visa) (?:facebook|fb)[ -]?inlägget med relay[ -]?id:? ([a-f0-9]{24})[.!]?$/u.exec(line);
  return (read?.[1] ?? relayQuestionTarget(text)?.subject?.id) === proposal.id;
}

type Call = {
  op: string | null; tool: string; connector: string | null; outcome: string; error: string | null;
  args: Record<string, unknown>; end: Date | null; approval: string | null;
};

// Discovery and a refused attempt before discovery grant no authority. All
// successful operations must be accounted for. A hidden third id fails closed.
export function verifiedRelayCalls(calls: Call[], ids: string[], answer: Date, removal = false) {
  if (!calls.length || calls.length > 12) return false;
  const reads = new Set<string>();
  let writes = 0;
  for (const c of calls) {
    if (c.approval || !c.end || c.end > answer) return false;
    if (!c.connector && c.tool === "search_tools" && c.outcome === "ok") continue;
    const id = c.args.postId;
    if (typeof id !== "string" || !ids.includes(id)) return false;
    const write = c.op === "unpublish_post";
    if (write ? !removal || c.args.confirm !== true : c.op !== "get_post") return false;
    if (Object.keys(c.args).some(k => k !== "postId" && !(write && k === "confirm"))) return false;
    if (c.outcome === "refused" && c.error === "tool_not_loaded") continue;
    if (c.outcome !== "ok") return false;
    if (write) writes++;
    else if (reads.has(id)) return false;
    else reads.add(id);
  }
  return removal ? writes === 1 : ids.every(id => reads.has(id));
}

/** Called only after the current trigger passed editorialOrigin and the
 * no-newer-owner-message check. Repeat at the write boundary after get_post. */
export async function confirmedRemoval(db: DbOrTx, inv: Invocation, connectorId: string, before: Date,
  text: string): Promise<string | null> {
  if (text.length > 24 || !confirmation.test(text) || !inv.humanSourceMessageId || inv.exchange || inv.skill ||
      inv.slack || inv.untrustedMail || inv.memoryBlocked || inv.newsScoped || inv.preApproved || inv.signal.aborted ||
      Date.now() - before.getTime() > lifetime) return null;
  // Keep the DB timestamp at full precision. Internal system notices such as
  // model switches or a failed routine aren't turns in the owner's conversation.
  const rows = await db.select({
    m: messages, triggerId: runs.triggerMessageId, trigger: runs.trigger, status: runs.status,
    bot: runs.botId, thread: runs.threadId, group: runs.groupId, mail: runs.untrustedMail,
    skill: runs.skillId, exchange: runs.exchangeId, routine: runs.routineId, slack: runs.slackThreadId,
  }).from(messages).leftJoin(runs, eq(runs.id, messages.runId))
    .where(and(eq(messages.threadId, inv.threadId), gt(messages.createdAt, new Date(Date.now() - lifetime)),
      sql`${messages.createdAt} <= (select created_at from messages where id = ${inv.humanSourceMessageId})`))
    .orderBy(desc(messages.createdAt), desc(messages.id)).limit(24);
  const turns = rows.filter(({m}) => !(m.senderType === "system" && m.kind === "chat" &&
    !m.senderBotId && !m.senderUserId && !m.slack && !m.exchangeId));
  const current = turns.shift();
  const valid = (row: typeof current) => row && row.thread === inv.threadId && row.bot === inv.botId &&
    row.trigger === "message" && !row.group && !row.mail && !row.skill && !row.exchange && !row.routine && !row.slack &&
    !row.m.slack && !row.m.files.length && !row.m.replyToId && !row.m.exchangeId && !row.m.routineId &&
    !row.m.steered && !row.m.superseded && row.m.status === "complete";
  const owner = (row: typeof current) => valid(row) && row!.m.senderType === "user" && !row!.m.senderBotId &&
    row!.m.senderUserId === inv.ownerId && row!.m.kind === "chat" && row!.triggerId === row!.m.id;
  if (!current || !owner(current) || current.status !== "running" || current.m.text !== text ||
      current.m.runId !== inv.runId || current.m.id !== inv.humanSourceMessageId || +current.m.createdAt !== +before) return null;
  function precedingTurn() {
    const last = turns.shift();
    if (!last?.m.runId || !valid(last) || last.status !== "completed" || last.mail !== false ||
        last.m.senderType !== "bot" || last.m.senderBotId !== inv.botId || last.m.senderUserId ||
        last.m.kind !== "chat") return null;
    for (let row = turns.shift(); row && row.m.runId === last.m.runId; row = turns.shift()) {
      if (!valid(row)) return null;
      if (row.m.senderType === "user") {
        return owner(row) ? { runId: last.m.runId, request: row.m.text, answer: last.m } : null;
      }
      if (row.m.senderUserId || (row.m.kind !== "chat" && row.m.kind !== "ack") ||
          row.m.senderType === "bot" && row.m.senderBotId !== inv.botId) return null;
    }
    return null;
  }
  const turn = precedingTurn();
  if (!turn) return null;
  const proposal = removalProposal(turn.answer.text);
  if (!proposal) return null;
  const inspection = proposal.removed ? precedingTurn() : turn;
  if (!inspection || !ownerInspection(inspection.request, proposal)) return null;
  const ids = [proposal.id];
  if (proposal.removed) {
    const order = /^ta bort (?:facebook|fb)[ -]?inlägget med relay[ -]?id:? ([a-f0-9]{24})[.!]?$/iu.exec(turn.request);
    if (order?.[1]?.toLowerCase() !== proposal.removed) return null;
    ids.push(proposal.removed);
  }
  const calls = await db.select({
    run: toolCalls.runId, connector: toolCalls.connectorId, tool: toolCalls.tool, op: connectorTools.name,
    outcome: toolCalls.outcome, error: toolCalls.errorCode, args: toolCalls.arguments,
    end: toolCalls.finishedAt, approval: toolCalls.approvalId,
  }).from(toolCalls).leftJoin(connectors, and(eq(connectors.id, toolCalls.connectorId),
    eq(connectors.id, connectorId), eq(connectors.kind, "remote"), eq(connectors.enabled, true),
    eq(connectors.authMode, "user_secret"), eq(connectors.url, "https://relay.notisen.se/mcp")))
    .leftJoin(connectorTools, and(eq(connectorTools.connectorId, connectors.id),
      eq(connectorTools.modelName, toolCalls.tool), eq(connectorTools.reviewed, true),
      eq(connectorTools.available, true), eq(connectorTools.contentHash, connectorTools.reviewedHash)))
    .where(and(eq(toolCalls.botId, inv.botId), inArray(toolCalls.runId, [inspection.runId, turn.runId]))).limit(25);
  const byRun = (id: string) => calls.filter(c => c.run === id);
  if (calls.length > 24 || !verifiedRelayCalls(byRun(inspection.runId), ids, inspection.answer.createdAt)) return null;
  if (proposal.removed && !verifiedRelayCalls(byRun(turn.runId), [proposal.removed], turn.answer.createdAt, true)) return null;
  return proposal.id;
}
