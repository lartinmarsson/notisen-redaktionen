"use client";

import { CalendarClock } from "lucide-react";
import { errorMessage } from "@/lib/api";
import { useAutomations } from "@/lib/automations";
import { useBots } from "@/lib/queries";
import { MenuButton } from "../shell/mobile-top-bar";
import { AutomationList } from "./automation-list";
import { FollowupList } from "./followup-list";

/** Automationer: everything that runs by itself, across all my bots. */
export function AutomationsPage() {
  const bots = useBots();
  const own = (bots.data ?? []).filter((b) => !b.archived);
  const { items, loading, error } = useAutomations(own);
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="automations-page">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-2 sm:px-4">
        <MenuButton />
        <CalendarClock className="hidden size-4 text-text-2 sm:block" aria-hidden />
        <h1 className="text-[15px] font-semibold">Automationer</h1>
        <span className="tabular text-[13.5px] text-text-3" data-testid="automations-count">
          {items.length}
        </span>
      </header>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-5xl flex-col gap-4 px-3 py-5 sm:px-6">
          <AutomationList
            items={items}
            bots={own}
            loading={loading || bots.isPending}
            error={bots.error ? errorMessage(bots.error) : error}
            place="page"
          />
          <FollowupList bots={own} showBot={own.length > 1} />
        </div>
      </div>
    </div>
  );
}
