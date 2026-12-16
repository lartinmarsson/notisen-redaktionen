import type { ToolRule } from "@redaktionen/shared";
import { and, desc, eq, isNull } from "drizzle-orm";
import type { DbOrTx } from "../db/client.js";
import { bots, connectorTriggerEvents, connectorTriggers, messages, runs } from "../db/schema.js";
import { editorialOrigin } from "./editorial-origin.js";
import { coveredEditorialAction, currentDirective } from "./editorial.js";
import type { Invocation } from "./gateway.js";
import type { RegisteredTool } from "./types.js";

export function isMailSource(tool: RegisteredTool): boolean {
  return !!tool.connector?.mailSource || tool.name === "gmail_get_attachments";
}

// An explicit private request can be passed to another of the owner's bots.
// Neither the task, files nor a destination chosen in an email are forwarded.
// The recipient still inherits mail provenance and cannot publish on its own.
export async function ownerMailTransfer(db: DbOrTx, inv: Invocation, tool: RegisteredTool, args: Record<string, unknown>) {
  if (!inv.humanSourceMessageId || inv.exchange || tool.connector || (!tool.startsExchange && !tool.startsHandoff) ||
      typeof args.recipient !== "string" || await editorialOrigin(db, inv) !== "owner") return null;
  const [last] = await db.select({ id: messages.id, text: messages.text }).from(messages)
    .where(and(eq(messages.threadId, inv.threadId), eq(messages.runId, inv.runId), eq(messages.senderUserId, inv.ownerId),
      eq(messages.senderType, "user"), eq(messages.kind, "chat"), eq(messages.status, "complete"),
      eq(messages.superseded, false), isNull(messages.slack)))
    .orderBy(desc(messages.createdAt), desc(messages.id)).limit(1);
  if (!last || last.id !== inv.humanSourceMessageId) return null;
  const command = /^(?:kan du )?(fråga|lämna över till|delegera till) ([^:\r\n]{1,200}):\s*([^\r\n]{4,4000})$/iu.exec(last.text.trim());
  if (!command || (command[1]!.toLowerCase() === "fråga") !== !!tool.startsExchange) return null;
  const recipients = await db.select({ id: bots.id, name: bots.name }).from(bots)
    .where(and(eq(bots.ownerId, inv.ownerId), eq(bots.archived, false), eq(bots.name, command[2]!.trim()))).limit(2);
  const bot = recipients[0];
  if (!bot || recipients.length !== 1 || bot.id === inv.botId || ![bot.name, bot.id].includes(args.recipient)) return null;
  return tool.startsExchange ? { recipient: bot.id, question: command[3]!.trim() } : { recipient: bot.id, summary: command[3]!.trim() };
}

// The model has seen inbox material. Inbox content cannot give the bot an
// instruction, even when its tools would normally run without confirmation.
// A new private order from the owner may operate on one identified draft.
// No delivery, destination or choice of tool supplied by mail is authority.
export async function mailActionAllowed(
  db: DbOrTx, inv: Invocation, tool: RegisteredTool, args: Record<string, unknown>,
  eff: { rule: ToolRule; isDefault: boolean },
): Promise<boolean> {
  if (!inv.untrustedMail || inv.preApproved) return true;
  if (tool.startsLogin || tool.startsExchange || tool.startsHandoff || tool.browser || tool.asksOwner) return false;
  if (tool.toolClass === "read" && !tool.categories.length && (!tool.connector || tool.reviewed)) return true;
  // Some older Gmail reviews mark search_threads as sending and get_thread as
  // writing. Use the same pinned, granted read check as the external-content
  // gate. The message and any later tool results still carry mail provenance.
  if (tool.connector?.editorial === "gmail.read") return coveredEditorialAction(db, inv, tool, args, eff);
  if (tool.onlyInScan || tool.onlyInReflection) return true; // read-only suggestions have their own guard
  if (tool.onlyInHandoff && !tool.connector && !tool.categories.length) return true;
  // An owner-configured inbox watcher can save an unsent text draft in
  // that same inbox. No recipients, files, extra options or publishing.
  if (tool.connector?.localDraft && tool.reviewed && !inv.exchange && !inv.slack &&
      tool.categories.length === 0 && eff.rule === "allow" && typeof args.subject === "string" &&
      typeof args.text === "string" && Object.keys(args).every(k => k === "subject" || k === "text")) {
    const [watch] = await db.select({ task: connectorTriggers.task }).from(runs)
      .innerJoin(connectorTriggerEvents, and(eq(connectorTriggerEvents.id, runs.connectorTriggerEventId),
        eq(connectorTriggerEvents.runId, runs.id)))
      .innerJoin(connectorTriggers, and(eq(connectorTriggers.id, runs.connectorTriggerId),
        eq(connectorTriggers.id, connectorTriggerEvents.triggerId)))
      .where(and(eq(runs.id, inv.runId), eq(runs.trigger, "connector_trigger"), eq(runs.status, "running"),
        eq(runs.botId, inv.botId), eq(connectorTriggers.botId, inv.botId), eq(connectorTriggers.ownerId, inv.ownerId),
        eq(connectorTriggers.kind, "mail"), eq(connectorTriggers.connectorId, tool.connector.id)));
    return !!watch && /^(?:skapa|skriv|spara) (?:ett )?(?:svarsutkast|utkast till svar)[.!]?$/iu.test(watch.task.trim());
  }
  if (!inv.humanSourceMessageId || inv.exchange || inv.slack || inv.scan || inv.reflection || inv.researchPart) return false;
  // These two tools have separate guards that reconstruct all arguments
  // from the authenticated owner's message, never from tool results.
  if (!tool.connector && (tool.name === "propose_routine" || tool.writesMemory)) return true;
  const op = tool.connector?.editorial;
  if (!op || op.endsWith(".draft") || (eff.rule === "ask" && !eff.isDefault)) return false;
  const directive = await currentDirective(db, inv);
  if (!directive || directive === "cancel") return false;
  if (op.endsWith(".publish") && directive !== "publish") return false;
  if (op.endsWith(".update") && directive !== "edit" && directive !== "publish") return false;
  if (op === "bild.upload" && directive !== "upload" && directive !== "publish") return false;
  // Reuse the pinned connector, receipt, exact target, metadata and duplicate
  // checks even for Kör fritt. An allow rule alone must never suffice.
  return coveredEditorialAction(db, inv, tool, args, { rule: "ask", isDefault: true });
}
