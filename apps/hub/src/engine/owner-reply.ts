import type { messages, runs } from "../db/schema.js";
import { type ChatMessage, estimateMessagesTokens } from "../providers/types.js";
import { stampPersonText } from "./stamps.js";

type Message = Pick<typeof messages.$inferSelect, "id" | "senderType" | "senderUserId" | "senderBotId" |
  "threadId" | "runId" | "kind" | "status" | "superseded" | "slack" | "reportDecision" | "files" |
  "text" | "replyToId" | "createdAt" | "updatedAt" | "steered" | "addressedBotIds">;
type SourceRun = Pick<typeof runs.$inferSelect, "botId" | "threadId" | "trigger" | "triggerMessageId" |
  "status" | "endedAt" | "tainted" | "groupId" | "slackThreadId" | "exchangeId" | "skillId">;
export interface OwnerReply {
  ownerId: string;
  runId: string;
  trigger: Message;
}
export interface ReplySource {
  message: Message;
  source: SourceRun | null;
  mailSource: boolean;
}
export const REPLY_WINDOW_MS = 15 * 60_000;

/** Match only standalone references. Never expand an instruction or parse a
 * target for a tool here. The actual owner message remains the sole new turn. */
export function shortOwnerReply(text: string): boolean {
  if (text.length > 100) return false;
  const phrase = text.normalize("NFC").toLowerCase().trim().replace(/[.!]+$/u, "").replace(/[,\s]+/gu, " ");
  return /^(?:(?:ja|japp|okej|ok|så|då) )?(?:kör(?: på)?|gör (?:det|så|samma|likadant)|(?:gör |kör )?(?:samma|likadant) (?:på|för|med) alla(?: (?:andra|övriga))?(?: (?:sajter|sajterna|inlägg|inläggen|artiklar|artiklarna))?)(?: tack)?$/u.test(phrase) ||
    /^(?:ja|japp)(?: tack| gärna)?$/u.test(phrase);
}

function plain(m: Message) {
  return m.kind === "chat" && m.status === "complete" && !m.superseded && !m.slack &&
    !m.addressedBotIds && !m.reportDecision && !m.replyToId && !m.files?.length && !!m.text.trim();
}

export function isPrivateReply(reply: OwnerReply, threadId: string) {
  const m = reply.trigger;
  return m.threadId === threadId && m.runId === reply.runId && m.senderType === "user" &&
    m.senderUserId === reply.ownerId && !m.steered && plain(m) && shortOwnerReply(m.text);
}

/** Rows arrive newest first. Stop at an unrelated, unanswered or invalid
 * message. Never walk past it to look for an older proposal. A chain like
 * "ja" → "gör samma på alla" may refer back to the original owner task. */
export function replyContext(rows: ReplySource[], reply: OwnerReply, botId: string, budget: number) {
  const { threadId, createdAt } = reply.trigger;
  const empty = { messages: [] as ChatMessage[], tainted: false };
  const history: ChatMessage[] = [];
  let until = +createdAt, mail = false, tainted = false;
  let i = 0;
  for (let depth = 0; depth < 3; depth++) {
    const last = rows[i];
    if (!last?.source) return empty;
    const { message: answer, source } = last;
    if (!plain(answer) || answer.threadId !== threadId || answer.senderType !== "bot" || answer.senderBotId !== botId ||
        !answer.runId || answer.runId === reply.runId || +answer.updatedAt > until ||
        source.threadId !== threadId || source.botId !== botId || source.trigger !== "message" ||
        source.status !== "completed" || !source.endedAt || +source.endedAt > until ||
        source.groupId || source.slackThreadId || source.exchangeId || source.skillId) return empty;
    // Include all owner corrections within this run. Intermediate progress
    // messages, tool traces and removed drafts are not part of the proposal.
    const inputs: ChatMessage[] = [];
    let task: Message | undefined;
    while (i < rows.length && rows[i]!.message.runId === answer.runId) {
      const m = rows[i++]!.message;
      if (m.senderType === "bot" && m.senderBotId === botId) continue;
      if (!plain(m) || m.senderType !== "user" || m.senderUserId !== reply.ownerId ||
          m.threadId !== threadId || +m.updatedAt > +answer.updatedAt ||
          +createdAt - +m.createdAt > REPLY_WINDOW_MS) return empty;
      inputs.unshift({ role: "user", content: stampPersonText(m.createdAt, m.text) });
      task = m;
    }
    if (!task || task.id !== source.triggerMessageId || task.steered) return empty;
    history.unshift(...inputs, { role: "assistant", content: answer.text });
    if (estimateMessagesTokens(history) > budget) return empty; // never cut off a constraint or alternative
    mail ||= last.mailSource;
    tainted ||= !!source.tainted || mail;
    if (!shortOwnerReply(task.text) || inputs.length > 1) {
      return { messages: history, tainted, ...(mail ? { untrustedMail: true } : {}) };
    }
    until = +task.createdAt;
  }
  return empty;
}
