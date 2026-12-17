import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { ApprovalChoice } from "@redaktionen/shared";
import type { DbOrTx } from "../db/client.js";
import { approvals, botConnectors, connectors, connectorTools, messages, runs, toolCalls } from "../db/schema.js";
import type { Invocation } from "./gateway.js";
import { editorialOrigin } from "./editorial-origin.js";

type Bound = { index: number; postId: string; connectorId: string; hash: string; name: string };
const effect = (id: string, label: string) =>
  "Tar bort Facebookinlägget med Relay-id " + id + " permanent. Relay kontrolleras före och efter." +
  (/ och publicera /iu.test(label) ? " Ersättningen är ett separat steg efter bekräftad borttagning." : "");
const age = 30 * 60_000;

// An abbreviated label is never an identifier. A single full id must also
// be visible on the card and match a successful read in this owner's chat.
export function choiceTarget(choice: ApprovalChoice) {
  const visible = [choice.question, choice.background, ...choice.alternatives.map(a => a.text)].join(" ");
  const ids = new Set(visible.match(/\b[a-f0-9]{24}\b/giu));
  if (ids.size !== 1 || /[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/u.test(visible)) return null;
  const [id] = [...ids];
  if (!id || id !== id.toLowerCase()) return null;
  const matches = choice.alternatives.flatMap(({ text }, index) => {
    if (![choice.question, choice.background, text].some(field => field?.includes(id))) return [];
    const m = /^(?:ta bort|avpublicera) (?:(?:(?:fb|facebook)[ -]?)?inlägget|([a-f0-9]{24})|([a-f0-9]{8,16})(?:…|\.\.\.))(?: och publicera (?:rättat|om))?$/iu.exec(text);
    if (!m || (m[1] && m[1] !== id) || (m[2] && !id.startsWith(m[2]))) return [];
    if (!m[1] && !m[2] && !/(?:facebook|fb[ -]?inlägg|relay[ -]?id)/iu.test(visible)) return [];
    return [{ index, postId: id }];
  });
  return matches.length === 1 ? matches[0]! : null;
}

export async function bindRelayChoice(db: DbOrTx, inv: Invocation, choice: ApprovalChoice): Promise<Bound | null> {
  const target = choiceTarget(choice);
  if (!target || inv.skill || inv.slack || inv.exchange || inv.untrustedMail || inv.memoryBlocked ||
      !inv.humanSourceMessageId || await editorialOrigin(db, inv) !== "owner") return null;
  const [trigger] = await db.select({ files: messages.files }).from(runs)
    .innerJoin(messages, eq(messages.id, runs.triggerMessageId))
    .where(and(eq(runs.id, inv.runId), eq(messages.id, inv.humanSourceMessageId), eq(messages.steered, false)));
  if (!trigger || trigger.files.length) return null;
  const [receipt, other] = await db.selectDistinct({ connectorId: connectors.id }).from(toolCalls)
    .innerJoin(runs, eq(runs.id, toolCalls.runId)).innerJoin(connectors, eq(connectors.id, toolCalls.connectorId))
    .innerJoin(botConnectors, and(eq(botConnectors.botId, inv.botId), eq(botConnectors.connectorId, connectors.id),
      eq(botConnectors.access, "read_write")))
    .innerJoin(connectorTools, and(eq(connectorTools.connectorId, connectors.id), eq(connectorTools.modelName, toolCalls.tool)))
    .where(and(eq(runs.threadId, inv.threadId), eq(runs.botId, inv.botId), eq(runs.trigger, "message"),
      isNull(runs.slackThreadId), isNull(runs.groupId), isNull(runs.exchangeId), sql`${runs.untrustedMail} is not true`,
      eq(toolCalls.botId, inv.botId), eq(toolCalls.outcome, "ok"), eq(toolCalls.toolClass, "read"),
      gt(toolCalls.createdAt, new Date(Date.now() - age)), sql`${toolCalls.arguments}->>'postId' = ${target.postId}`,
      eq(connectors.url, "https://relay.notisen.se/mcp"), eq(connectors.kind, "remote"), eq(connectors.enabled, true),
      eq(connectors.authMode, "user_secret"), eq(connectorTools.name, "get_post"), eq(connectorTools.available, true),
      eq(connectorTools.reviewed, true), eq(connectorTools.contentHash, connectorTools.reviewedHash))).limit(2);
  if (!receipt || other) return null;
  const [tool] = await db.select({ name: connectorTools.modelName, hash: connectorTools.reviewedHash })
    .from(connectorTools).where(and(eq(connectorTools.connectorId, receipt.connectorId),
      eq(connectorTools.name, "unpublish_post"), eq(connectorTools.available, true), eq(connectorTools.reviewed, true),
      eq(connectorTools.contentHash, connectorTools.reviewedHash)));
  if (!tool?.hash) return null;
  const alt = choice.alternatives[target.index]!;
  alt.action = effect(target.postId, alt.text);
  alt.tool = tool.name;
  return { ...target, ...receipt, name: tool.name, hash: tool.hash };
}

// Re-read the immutable card at the write boundary. No direction card made
// before this feature, edited response or substitute can qualify.
export async function ownerPickedRemoval(db: DbOrTx, inv: Invocation, approvalId: string, id: string) {
  const [card] = await db.select().from(approvals).where(and(eq(approvals.id, approvalId),
    eq(approvals.runId, inv.runId), eq(approvals.botId, inv.botId), eq(approvals.threadId, inv.threadId),
    eq(approvals.ownerId, inv.ownerId), eq(approvals.decidedBy, inv.ownerId), eq(approvals.decidedAsSubstitute, false),
    eq(approvals.status, "allowed_once"), eq(approvals.reason, "choice"), eq(approvals.tool, "ask_owner"),
    eq(approvals.closedByMessage, false), isNull(approvals.editedArguments), gt(approvals.createdAt, new Date(Date.now() - age))));
  const selected = card?.choice?.chosen;
  if (!card?.choice || selected == null || !card.decidedAt || card.decidedAt > card.expiresAt) return false;
  const pin = card.arguments.relaySelection as Bound | undefined;
  const alt = card.choice.alternatives[selected];
  const target = choiceTarget(card.choice);
  return !!pin && pin.index === selected && pin.postId === id && target?.index === selected &&
    target.postId === id && pin.connectorId === inv.relayRemoval?.connectorId && pin.hash === inv.relayRemoval.hash &&
    pin.name === inv.call.name && alt?.tool === pin.name && alt.action === effect(id, alt.text);
}
