"use client";

import type { Run, SlackThread } from "@redaktionen/shared";
import Link from "next/link";
import { knownSlackThread, slackThreadIdOf } from "@/lib/queries";
import { useSlackConnection, useSlackThreads } from "@/lib/slack-queries";

/** "#nyheter", "direktmeddelande" or "en kanal": where a Slack conversation is. */
export function slackPlace(thread: Pick<SlackThread, "isDm" | "channelName"> | undefined | null): string {
  if (!thread) return "Slack";
  if (thread.isDm) return "direktmeddelande";
  return thread.channelName ? (thread.channelName.startsWith("#") ? thread.channelName : `#${thread.channelName}`) : "en kanal";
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
 * The Slack conversation an approval (or anything else in a hub thread) came from, if any. The
 * approval says no more than its thread and run, so this looks them up among the bot's Slack
 * conversations; only bots with a Slack app are asked.
 */
export function useSlackOrigin(botId: string, threadId: string, runId: string | null): SlackThread | undefined {
  const id = slackThreadIdOf({ threadId, runId });
  const known = id ? knownSlackThread(id) : undefined;
  const connection = useSlackConnection(botId, !known);
  const listed = useSlackThreadOf(botId, id ? { slackThreadId: id } : { threadId }, !known && !!connection.data?.hasTokens);
  return known ?? listed;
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
