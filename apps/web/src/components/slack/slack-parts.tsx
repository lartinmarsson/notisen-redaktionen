"use client";

import type { SlackThread } from "@redaktionen/shared";
import { useSlackThreads } from "@/lib/slack-queries";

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
