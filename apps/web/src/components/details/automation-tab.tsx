"use client";

import type { Bot } from "@redaktionen/shared";
import { useAutomations } from "@/lib/automations";
import { AutomationList } from "../automations/automation-list";
import { FollowupList } from "../automations/followup-list";

/** Automatik: this bot's routines, event starts and scan, as the same rows as on Automationer, and its follow-ups. */
export function AutomationTab({ bot }: { bot: Bot }) {
  const { items, loading, error } = useAutomations([bot], { allScans: true });
  return (
    <div className="flex flex-col gap-4">
      <AutomationList items={items} bots={[bot]} loading={loading} error={error} place="bot" scopeBot={bot} />
      <FollowupList bots={[bot]} showBot={false} />
    </div>
  );
}
