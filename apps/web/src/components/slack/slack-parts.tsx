"use client";

import type { Approval, Run, SlackThread } from "@redaktionen/shared";
import Link from "next/link";
import { knownSlackThread, slackThreadIdOf } from "@/lib/queries";
import { useSlackThreads } from "@/lib/slack-queries";

/** "#nyheter", "direktmeddelande" or "en kanal": where a Slack conversation is. */
export function slackPlace(thread: Pick<SlackThread, "isDm" | "channelName"> | undefined | null): string {
  if (!thread) return "Slack";
  if (thread.isDm) return "direktmeddelande";
  return thread.channelName ? (thread.channelName.startsWith("#") ? thread.channelName : `#${thread.channelName}`) : "en kanal";
}

/** Who wrote in a conversation, as the hub lists them (first message first): "dig" for the owner. */
export function participantNames(thread: Pick<SlackThread, "participants"> | undefined | null): string[] {
  return (thread?.participants ?? []).map((p) => (p.kind === "owner" ? "dig" : p.name));
}

/** The main area shows a Slack conversation (read only) for this link. */
export function slackConversationHref(botId: string, slackThreadId: string): string {
  return `/bot/${botId}?slack=${encodeURIComponent(slackThreadId)}`;
}

/**
 * A Slack conversation of the bot, by its id or by the hub thread it is stored in, from the bot's
 * list (read only when asked; owner only, newest first).
 */
export function useSlackThreadOf(botId: string, by: { slackThreadId?: string | null; threadId?: string | null }, enabled = true): SlackThread | undefined {
  const wanted = enabled && !!(by.slackThreadId || by.threadId);
  const threads = useSlackThreads(botId, wanted);
  if (!wanted) return undefined;
  return (threads.data?.pages ?? []).flatMap((p) => p.threads).find((t) => (by.slackThreadId ? t.id === by.slackThreadId : t.threadId === by.threadId));
}

/**
 * Where an approval card came from in Slack, if it did. The card says so itself (`approval.slack`, M7
 * step A2). Cards made before that have null; for them only a conversation already in memory (opened or
 * listed in this session) is used – nothing is fetched.
 */
export function slackOrigin(approval: Pick<Approval, "slack" | "threadId" | "runId">): { slackThreadId: string; place: string } | null {
  if (approval.slack) {
    const { slackThreadId, isDm, channelName } = approval.slack;
    return { slackThreadId, place: slackPlace({ isDm, channelName }) };
  }
  const id = slackThreadIdOf({ threadId: approval.threadId, runId: approval.runId });
  const known = id ? knownSlackThread(id) : undefined;
  return known ? { slackThreadId: known.id, place: slackPlace(known) } : null;
}

/** "Slack · #nyheter" for a run started in Slack (Aktivitet, run info); a link to the conversation. */
export function SlackRunPlace({ run, link = false }: { run: Pick<Run, "botId" | "slackThreadId">; link?: boolean }) {
  const known = run.slackThreadId ? knownSlackThread(run.slackThreadId) : undefined;
  const listed = useSlackThreadOf(run.botId, { slackThreadId: run.slackThreadId }, !known);
  const thread = known ?? listed;
  const text = thread ? `Slack · ${slackPlace(thread)}` : "Slack";
  if (link && run.slackThreadId) {
    return (
      <Link href={slackConversationHref(run.botId, run.slackThreadId)} className="font-medium text-accent-text hover:underline" data-testid="run-slack-place">
        {text}
      </Link>
    );
  }
  return <span data-testid="run-slack-place">{text}</span>;
}
