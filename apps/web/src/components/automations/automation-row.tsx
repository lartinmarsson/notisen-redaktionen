"use client";

import { Check, CircleAlert, LoaderCircle, Pause, Play, Zap } from "lucide-react";
import type { Automation } from "@/lib/automations";
import { formatFull, formatRelative } from "@/lib/format";
import { BotAvatar } from "../ui/avatar";
import { IconButton } from "../ui/button";
import { ImportantMark } from "../review/review-parts";
import { GroupDialog, GroupMark } from "../ui/group-field";
import { RowMenu } from "../ui/row-menu";
import { SkillMark } from "../skills/skill-parts";
import { StatusDot, TypeIcon } from "../ui/status";
import { Switch } from "../ui/switch";
import type { Bot } from "@redaktionen/shared";
import { useAutomationActions } from "./use-automation-actions";

export function statusOf(a: Automation): { tone: "active" | "attention" | "off"; label: string } {
  if (a.attention) return { tone: "attention", label: a.status === "paused" ? "Pausad" : "Behöver dig" };
  if (a.status === "active") return { tone: "active", label: "Aktiv" };
  // The scan and the brief are switched on and off rather than paused.
  return { tone: "off", label: a.kind === "scan" || a.kind === "brief" ? "Av" : "Pausad" };
}

function NextRun({ a, copy = false }: { a: Automation; copy?: boolean }) {
  if (a.event) {
    return a.lastAt ? (
      <span title={`Senast ${formatFull(a.lastAt)}`}>senast {formatRelative(a.lastAt)}</span>
    ) : (
      <span className="text-text-3">inget än</span>
    );
  }
  // Paused or off: the status beside the name already says so.
  if (!a.nextRunAt) return <span className="text-text-3">–</span>;
  return (
    <span title={formatFull(a.nextRunAt)} data-testid={copy ? undefined : "automation-next"}>
      {formatRelative(a.nextRunAt)}
    </span>
  );
}

function LastMark({ a }: { a: Automation }) {
  if (a.last === "failed") {
    return (
      <span title="Senaste körningen misslyckades" className="inline-flex" data-testid="automation-last" data-last="failed">
        <CircleAlert className="size-3.5 text-attention" aria-label="Senaste körningen misslyckades" role="img" />
      </span>
    );
  }
  if (a.last === "ok") {
    return (
      <span title={a.lastAt ? `Senast ${formatFull(a.lastAt)}` : "Senaste körningen gick bra"} className="inline-flex" data-testid="automation-last" data-last="ok">
        <Check className="size-3.5 text-ok" aria-label="Senaste körningen gick bra" role="img" />
      </span>
    );
  }
  if (a.last === "running") {
    return (
      <span title="Körs nu" className="inline-flex" data-testid="automation-last" data-last="running">
        <LoaderCircle className="size-3.5 animate-spin text-text-3" aria-label="Körs nu" role="img" />
      </span>
    );
  }
  return <span className="inline-block size-3.5" aria-hidden />;
}

/**
 * One automation, one row (about 56 px): type, name, when in words, bot, next run and how the
 * last one ended. Quick actions on hover and focus; the rest in "…". Click opens the details.
 */
export function AutomationRow({
  a,
  bot,
  compactRoutine = false,
  showBot,
  showGroup = true,
  onOpen,
  onEdit,
}: {
  a: Automation;
  bot: Bot | undefined;
  /** Bot sidebar: a persistent schedule switch instead of a type icon and hover-only pause. */
  compactRoutine?: boolean;
  showBot: boolean;
  /** False when the list is grouped by own group: the heading already says it. */
  showGroup?: boolean;
  onOpen: () => void;
  onEdit: (() => void) | null;
}) {
  const botName = bot?.name ?? "Boten";
  const actions = useAutomationActions(a, botName);
  const st = statusOf(a);
  return (
    <li
      className="group relative flex min-h-14 items-center gap-3 px-3 py-2 hover:bg-surface-2 focus-within:bg-surface-2"
      data-testid="automation-row"
      data-kind={a.kind}
      data-key={a.key}
      data-status={a.status}
    >
      {!compactRoutine && (
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-line bg-surface">
          <TypeIcon type={a.kind} />
        </span>
      )}
      <button
        type="button"
        onClick={onOpen}
        className="min-w-0 flex-1 text-left after:absolute after:inset-0 focus-visible:outline-none"
        aria-label={`${a.name}: visa detaljer`}
        title={compactRoutine && a.nextRunAt ? `Nästa körning ${formatFull(a.nextRunAt)}` : undefined}
        data-testid="automation-open"
      >
        <span className="flex items-center gap-2">
          <span className="truncate text-[14px] font-medium" data-testid="automation-name">
            {a.name}
          </span>
          {!compactRoutine && st.tone !== "active" && <StatusDot tone={st.tone} label={st.label} />}
          {showGroup && <GroupMark group={a.group} />}
          {a.source.kind === "routine" && a.source.routine.important && <ImportantMark title="Rutinens svar granskas av en annan modell" />}
          {!actions.relayInbox && a.skillId && <SkillMark botId={a.botId} skillId={a.skillId} />}
        </span>
        <span className="flex items-center gap-1.5 text-[13px] text-text-3">
          {compactRoutine && a.status === "paused" && <span className="shrink-0">Pausad ·</span>}
          <span className="truncate" data-testid="automation-when">
            {actions.relayInbox ? "Messenger · Alla Facebook-sidor" : a.when}
          </span>
          {!compactRoutine && (a.event || a.nextRunAt) && (
            <span className="shrink-0 sm:hidden">
              · <NextRun a={a} copy />
            </span>
          )}
          {showBot && bot && (
            <span className="hidden shrink-0 items-center gap-1 sm:inline-flex" data-testid="automation-bot">
              · <BotAvatar avatar={bot.avatar} size={14} />
              {bot.name}
            </span>
          )}
        </span>
      </button>
      <span className="relative flex shrink-0 items-center gap-2 text-[13px] text-text-2 tabular">
        <span className={compactRoutine ? "sr-only" : "hidden min-w-16 text-right sm:inline"}>
          <NextRun a={a} />
        </span>
        <LastMark a={a} />
        {/* Quick actions lie over the next run while hovered or focused, so the time sits by the edge otherwise. */}
        <span className="absolute inset-y-0 right-0 flex items-center gap-0.5 rounded-md bg-surface-2 pl-2 opacity-0 pointer-fine:group-hover:opacity-100 pointer-fine:group-focus-within:opacity-100 pointer-coarse:hidden max-sm:hidden">
          {actions.runNow && (
            <IconButton size="sm" label={`${actions.runLabel}: ${a.name}`} disabled={actions.busy} onClick={actions.runNow} data-testid="automation-run-now">
              <Zap className="size-3.5" aria-hidden />
            </IconButton>
          )}
          {!compactRoutine && (
            <IconButton size="sm" label={`${actions.toggleLabel}: ${a.name}`} disabled={actions.busy} onClick={actions.toggle} data-testid="automation-toggle">
              {a.status === "paused" ? <Play className="size-3.5" aria-hidden /> : <Pause className="size-3.5" aria-hidden />}
            </IconButton>
          )}
        </span>
      </span>
      {compactRoutine && (
        <label className="relative -mx-1.5 flex min-h-11 min-w-12 cursor-pointer items-center justify-center" title={actions.toggleLabel}>
          <Switch label={`Aktiv rutin: ${a.name}`} checked={a.status === "active"} disabled={actions.busy} onCheckedChange={actions.toggle} />
        </label>
      )}
      <span className="relative">
        <RowMenu label={`Fler val för ${a.name}`} items={actions.menu(onOpen, onEdit)} />
      </span>
      {actions.saveGroup && actions.groupOpen && (
        <GroupDialog open onOpenChange={actions.setGroupOpen} name={a.name} current={a.group} onSave={actions.saveGroup} />
      )}
    </li>
  );
}
