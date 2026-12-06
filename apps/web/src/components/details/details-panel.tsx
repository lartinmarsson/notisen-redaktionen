"use client";

import type { Bot } from "@redaktionen/shared";
import { X } from "lucide-react";
import { Tabs } from "radix-ui";
import { useState } from "react";
import { useMediaQuery } from "@/lib/use-media-query";
import { useShell } from "../shell/shell-context";
import { BotAvatar } from "../ui/avatar";
import { IconButton } from "../ui/button";
import { Sheet } from "../ui/dialog";
import { CollaborationTab } from "./collaboration-tab";
import { DetailsTab } from "./details-tab";
import { LogTab } from "./log-tab";
import { MemoryTab } from "./memory-tab";
import { ToolsTab } from "./tools-tab";

const TABS = [
  { value: "details", label: "Detaljer" },
  { value: "tools", label: "Verktyg" },
  { value: "memory", label: "Minne" },
  { value: "collaboration", label: "Samarbete" },
  { value: "log", label: "Logg" },
] as const;

function PanelBody({ bot, onClose }: { bot: Bot; onClose: () => void }) {
  const [tab, setTab] = useState<string>("details");
  return (
    <Tabs.Root value={tab} onValueChange={setTab} className="flex h-full min-h-0 flex-col" id="details-panel">
      <div className="flex h-14 shrink-0 items-center gap-2.5 border-b border-line px-4">
        <BotAvatar avatar={bot.avatar} size={26} />
        <span className="min-w-0 flex-1 truncate text-[14px] font-semibold">{bot.name}</span>
        <IconButton label="Stäng detaljer" onClick={onClose} data-testid="close-details">
          <X className="size-4" aria-hidden />
        </IconButton>
      </div>
      <Tabs.List className="scroll-thin flex shrink-0 gap-0.5 overflow-x-auto border-b border-line px-2" aria-label="Botens detaljer">
        {TABS.map((t) => (
          <Tabs.Trigger
            key={t.value}
            value={t.value}
            className="relative h-10 shrink-0 px-2 text-[13px] font-medium text-text-2 hover:text-text data-[state=active]:text-text data-[state=active]:after:absolute data-[state=active]:after:inset-x-2 data-[state=active]:after:-bottom-px data-[state=active]:after:h-0.5 data-[state=active]:after:rounded-full data-[state=active]:after:bg-accent"
          >
            {t.label}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <Tabs.Content value="details" className="p-4 focus-visible:outline-none">
          <DetailsTab bot={bot} />
        </Tabs.Content>
        <Tabs.Content value="tools" className="p-4 focus-visible:outline-none">
          <ToolsTab bot={bot} />
        </Tabs.Content>
        <Tabs.Content value="memory" className="p-4 focus-visible:outline-none">
          <MemoryTab bot={bot} />
        </Tabs.Content>
        <Tabs.Content value="collaboration" className="p-4 focus-visible:outline-none">
          <CollaborationTab bot={bot} />
        </Tabs.Content>
        <Tabs.Content value="log" className="p-4 focus-visible:outline-none">
          <LogTab bot={bot} />
        </Tabs.Content>
      </div>
    </Tabs.Root>
  );
}

/** Next to the chat on wide screens; a drawer from the right on smaller ones. */
export function DetailsPanel({ bot }: { bot: Bot }) {
  const { detailsOpen, setDetailsOpen } = useShell();
  const wide = useMediaQuery("(min-width: 1280px)");
  const close = () => setDetailsOpen(false);
  if (wide) {
    if (!detailsOpen) return null;
    return (
      <aside className="flex w-[400px] shrink-0 flex-col border-l border-line bg-surface" aria-label="Detaljer" data-testid="details-panel">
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
