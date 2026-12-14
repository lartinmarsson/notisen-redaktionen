"use client";

import type { Bot } from "@redaktionen/shared";
import { ArrowLeft, X } from "lucide-react";
import { Tabs } from "radix-ui";
import { useMediaQuery } from "@/lib/use-media-query";
import { type DetailsTabId, useShell } from "../shell/shell-context";
import { BotAvatar } from "../ui/avatar";
import { IconButton } from "../ui/button";
import { Sheet } from "../ui/dialog";
import { AutomationTab } from "./automation-tab";
import { LogTab } from "./log-tab";
import { MemoryTab } from "./memory-tab";
import { OverviewTab } from "./overview-tab";
import { SettingsTab } from "./settings-tab";
import { useSlackConnection, useSlackUnread } from "@/lib/slack-queries";
import { SlackThreadList } from "../slack/slack-threads";
import { Segmented } from "../ui/segmented";

const TABS: { value: Exclude<DetailsTabId, "activity" | "slack">; label: string }[] = [
  { value: "overview", label: "Översikt" },
  { value: "automation", label: "Automatik" },
  { value: "knowledge", label: "Kunskap" },
  { value: "settings", label: "Inställningar" },
];

const CONTENT = "p-4 focus-visible:outline-none";

/** Slack-samtal is offered next to Uppdrag once the bot has (had) a Slack app. */
function useHasSlack(bot: Bot, isOwner: boolean): boolean {
  const c = useSlackConnection(bot.id, isOwner);
  return !!c.data?.hasTokens;
}

function PanelBody({ bot, onClose }: { bot: Bot; onClose: () => void }) {
  const { detailsTab, setDetailsTab, me } = useShell();
  const hasSlack = useHasSlack(bot, bot.ownerId === me.id);
  // The hub has no total per bot: the loaded conversations' counts (the first page is newest activity).
  const slackUnread = useSlackUnread(bot.id, hasSlack && (detailsTab === "activity" || detailsTab === "slack"));
  if (detailsTab === "activity" || detailsTab === "slack") {
    const slack = detailsTab === "slack";
    // Aktivitet (runs, tool calls, the event log) is reached from the bot menu and from history links.
    return (
      <div className="flex h-full min-h-0 flex-col" id="details-panel" data-testid="activity-view">
        <div className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-3">
          <IconButton label="Tillbaka" onClick={() => setDetailsTab("overview")} data-testid="activity-back">
            <ArrowLeft className="size-4" aria-hidden />
          </IconButton>
          <BotAvatar avatar={bot.avatar} size={22} />
          <h2 className="min-w-0 flex-1 truncate text-[14.5px] font-semibold">Aktivitet · {bot.name}</h2>
          <IconButton label="Stäng detaljer" onClick={onClose} data-testid="close-details">
            <X className="size-4" aria-hidden />
          </IconButton>
        </div>
        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto p-4">
          {(hasSlack || slack) && (
            <Segmented
              value={slack ? "slack" : "activity"}
              options={[
                { value: "activity", label: "Uppdrag" },
                {
                  value: "slack",
                  label: (
                    <span className="inline-flex items-center gap-1.5">
                      Slack-samtal
                      {slackUnread > 0 && (
                        <span
                          className="tabular min-w-4 rounded-full bg-accent px-1 text-center text-[10.5px] leading-4 font-semibold text-on-accent"
                          aria-label={`${slackUnread} olästa`}
                          data-testid="slack-unread-total"
                        >
                          {slackUnread}
                        </span>
                      )}
                    </span>
                  ),
                },
              ]}
              onChange={(v) => setDetailsTab(v)}
              label="Visa"
              className="mb-3"
              testId="activity-switch"
            />
          )}
          {slack ? <SlackThreadList bot={bot} /> : <LogTab bot={bot} />}
        </div>
      </div>
    );
  }
  return (
    <Tabs.Root
      value={detailsTab}
      onValueChange={(v) => setDetailsTab(v as DetailsTabId)}
      className="flex h-full min-h-0 flex-col"
      id="details-panel"
    >
      <div className="flex h-14 shrink-0 items-center gap-2.5 border-b border-line px-4">
        <BotAvatar avatar={bot.avatar} size={26} />
        <span className="min-w-0 flex-1 truncate text-[14.5px] font-semibold">{bot.name}</span>
        <IconButton label="Stäng detaljer" onClick={onClose} data-testid="close-details">
          <X className="size-4" aria-hidden />
        </IconButton>
      </div>
      <Tabs.List className="scroll-thin flex shrink-0 gap-0.5 overflow-x-auto border-b border-line px-2" aria-label="Botens detaljer">
        {TABS.map((t) => (
          <Tabs.Trigger
            key={t.value}
            value={t.value}
            className="relative h-10 shrink-0 px-2.5 text-[13.5px] font-medium text-text-2 hover:text-text data-[state=active]:text-text data-[state=active]:after:absolute data-[state=active]:after:inset-x-2 data-[state=active]:after:-bottom-px data-[state=active]:after:h-0.5 data-[state=active]:after:rounded-full data-[state=active]:after:bg-accent"
          >
            {t.label}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <Tabs.Content value="overview" className={CONTENT}>
          <OverviewTab bot={bot} />
        </Tabs.Content>
        <Tabs.Content value="automation" className={CONTENT}>
          <AutomationTab bot={bot} />
        </Tabs.Content>
        <Tabs.Content value="knowledge" className={CONTENT}>
          <MemoryTab bot={bot} />
        </Tabs.Content>
        <Tabs.Content value="settings" className="px-4 pb-4 focus-visible:outline-none">
          <SettingsTab bot={bot} />
        </Tabs.Content>
      </div>
    </Tabs.Root>
  );
}

/** Next to the chat on wide screens; a drawer from the right on smaller ones. */
export function DetailsPanel({ bot }: { bot: Bot }) {
  const { detailsOpen, setDetailsOpen, detailsTab } = useShell();
  const wide = useMediaQuery("(min-width: 1280px)");
  const close = () => setDetailsOpen(false);
  if (wide) {
    if (!detailsOpen) return null;
    return (
      // Lists and settings get more room on big screens; the chat keeps at least ~640 px.
      <aside
        className={`flex shrink-0 flex-col border-l border-line bg-surface transition-[width] duration-150 ${
          detailsTab === "overview" || detailsTab === "knowledge" ? "w-[420px]" : "w-[420px] min-[1560px]:w-[600px]"
        }`}
        aria-label="Detaljer"
        data-testid="details-panel"
        data-tab={detailsTab}
      >
        <PanelBody bot={bot} onClose={close} />
      </aside>
    );
  }
  return (
    <Sheet open={detailsOpen} onOpenChange={setDetailsOpen} side="right" title={`Detaljer för ${bot.name}`}>
      <div className="flex h-full flex-col" data-testid="details-panel">
        <PanelBody bot={bot} onClose={close} />
      </div>
    </Sheet>
  );
}
