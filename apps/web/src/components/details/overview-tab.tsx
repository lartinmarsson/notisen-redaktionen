"use client";

import type { Bot } from "@redaktionen/shared";
import { ChevronRight, History, Lightbulb, Pencil } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { useAutomations } from "@/lib/automations";
import { formatFull, formatRelative, formatUsd } from "@/lib/format";
import { BOT_STATUS_LABELS } from "@/lib/labels";
import { useImprovements } from "@/lib/improvement-queries";
import { useBotSuggestions } from "@/lib/proactive-queries";
import { useBotAction } from "@/lib/queries";
import { useShell } from "../shell/shell-context";
import { BotAvatar } from "../ui/avatar";
import { Button } from "../ui/button";
import { StatusDot, type StatusTone, TypeIcon } from "../ui/status";
import { useToast } from "../ui/toast";
import { InstructionHistory } from "../improvement/instruction-history";
import { MetricsStrip } from "../improvement/metrics";
import { ProfileForm } from "./details-tab";

export function botStatus(bot: Bot): { tone: StatusTone; label: string } {
  if (bot.archived) return { tone: "off", label: "Arkiverad" };
  if (bot.paused) return { tone: "off", label: "Pausad" };
  if (bot.status === "error") return { tone: "attention", label: BOT_STATUS_LABELS.error };
  if (bot.attention || bot.status === "waiting") return { tone: "attention", label: "Behöver dig" };
  return { tone: "active", label: BOT_STATUS_LABELS[bot.status] };
}

function Block({ title, action, children, testId }: { title: string; action?: React.ReactNode; children: React.ReactNode; testId?: string }) {
  return (
    <section className="flex flex-col gap-1.5" data-testid={testId}>
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-[12.5px] font-semibold tracking-wide text-text-3 uppercase">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function NextRuns({ bot }: { bot: Bot }) {
  const { setDetailsTab } = useShell();
  const { items, loading } = useAutomations([bot]);
  const next = items
    .filter((a) => a.status === "active" && a.nextRunAt)
    .sort((x, y) => (x.nextRunAt ?? "").localeCompare(y.nextRunAt ?? ""))
    .slice(0, 3);
  const all = items.length;
  return (
    <Block
      title="Nästa körningar"
      testId="overview-next-runs"
      action={
        all > 0 ? (
          <button type="button" className="text-[13px] font-medium text-accent-text hover:underline" onClick={() => setDetailsTab("automation")} data-testid="overview-all-automations">
            Alla {all}
          </button>
        ) : null
      }
    >
      {loading && items.length === 0 ? (
        <p className="text-[13.5px] text-text-3">Laddar …</p>
      ) : next.length === 0 ? (
        <p className="text-[13.5px] text-text-3">
          Inget schemalagt.{" "}
          <button type="button" className="font-medium text-accent-text hover:underline" onClick={() => setDetailsTab("automation")}>
            Lägg till en rutin
          </button>
        </p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {next.map((a) => (
            <li key={a.key} className="flex items-center gap-2.5 px-3 py-2 text-[13.5px]" data-testid="overview-next-run">
              <TypeIcon type={a.kind} className="size-3.5" />
              <span className="min-w-0 flex-1 truncate">{a.name}</span>
              <span className="tabular shrink-0 text-text-3" title={a.nextRunAt ? formatFull(a.nextRunAt) : undefined}>
                {a.nextRunAt ? formatRelative(a.nextRunAt) : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Block>
  );
}

/**
 * One row for everything the bot proposes (förslag from a scan and from the weekly reflection): they
 * are decided in Väntar på dig, group Förslag, which the link opens filtered on the bot.
 */
function WaitingSuggestions({ bot }: { bot: Bot }) {
  const suggestions = useBotSuggestions(bot.id);
  const improvements = useImprovements(bot.id);
  const open =
    (suggestions.data?.pages ?? []).flatMap((p) => p.suggestions).filter((s) => s.status === "open").length +
    (improvements.data ?? []).filter((p) => p.status === "open").length;
  if (open === 0) return null;
  return (
    <Link
      href={`/vantar?bot=${encodeURIComponent(bot.id)}`}
      className="flex items-center gap-2 rounded-lg border border-attention-line/60 bg-attention-soft/50 px-3 py-2 text-[13.5px] hover:bg-attention-soft"
      data-testid="overview-suggestions"
      data-count={open}
    >
      <Lightbulb className="size-3.5 shrink-0 text-attention" aria-hidden />
      <span className="flex-1">
        {open} förslag från {bot.name}
      </span>
      <ChevronRight className="size-4 text-text-3" aria-hidden />
    </Link>
  );
}

/** Översikt: who the bot is, how it is doing, what comes next and what it costs. */
export function OverviewTab({ bot }: { bot: Bot }) {
  const [editing, setEditing] = useState(false);
  const [history, setHistory] = useState(false);
  const action = useBotAction();
  const toast = useToast();
  const status = botStatus(bot);
  const share = bot.dailyBudgetUsd ? Math.min(1, bot.spentTodayUsd / bot.dailyBudgetUsd) : 0;

  if (editing) {
    return (
      <div className="flex flex-col gap-3">
        <h3 className="text-[14.5px] font-semibold">Ändra profil</h3>
        <ProfileForm bot={bot} onDone={() => setEditing(false)} />
        <Button variant="ghost" className="self-start" onClick={() => setEditing(false)} data-testid="profile-cancel">
          Stäng utan att spara
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6" data-testid="overview-tab">
      <div className="flex items-start gap-3">
        <BotAvatar avatar={bot.avatar} size={44} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[16px] font-semibold" data-testid="overview-name">
            {bot.name}
          </p>
          {bot.label && <p className="truncate text-[13.5px] text-text-2">{bot.label}</p>}
          <div className="mt-1 flex flex-wrap items-center gap-3">
            <StatusDot tone={status.tone} label={status.label} />
            <button
              type="button"
              className="text-[13px] font-medium text-text-2 hover:text-text hover:underline"
              disabled={action.isPending}
              onClick={() =>
                action.mutate({ botId: bot.id, action: bot.paused ? "resume" : "pause" }, { onError: (err) => toast.error(err) })
              }
              data-testid="pause-toggle"
            >
              {bot.paused ? "Återuppta" : "Pausa"}
            </button>
          </div>
        </div>
      </div>
      {bot.status === "error" && bot.errorMessage && (
        <p role="status" className="rounded-lg border border-attention-line/60 bg-attention-soft px-3 py-2 text-[13.5px] text-attention">
          {bot.errorMessage}
        </p>
      )}

      <Block title="Område">
        <p className="text-[14px] text-text-2 [overflow-wrap:anywhere]" data-testid="overview-area">
          {bot.area || "Inget område angivet."}
        </p>
      </Block>

      <Block
        title="Instruktioner"
        action={
          <span className="flex items-center gap-3">
            <button
              type="button"
              className="inline-flex items-center gap-1 text-[13px] font-medium text-accent-text hover:underline"
              onClick={() => setHistory(true)}
              data-testid="instructions-history"
            >
              <History className="size-3" aria-hidden />
              Historik
            </button>
            <button
              type="button"
              className="inline-flex items-center gap-1 text-[13px] font-medium text-accent-text hover:underline"
              onClick={() => setEditing(true)}
              data-testid="edit-profile"
            >
              <Pencil className="size-3" aria-hidden />
              Ändra
            </button>
          </span>
        }
      >
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="line-clamp-3 rounded-lg border border-line px-3 py-2 text-left text-[13.5px] whitespace-pre-wrap text-text-2 hover:bg-surface-2 [overflow-wrap:anywhere]"
          data-testid="overview-instructions"
        >
          {bot.instructions?.trim() || "Inga instruktioner. Skriv vad boten alltid ska tänka på."}
        </button>
        <InstructionHistory bot={bot} open={history} onOpenChange={setHistory} />
      </Block>

      <WaitingSuggestions bot={bot} />

      <MetricsStrip bot={bot} />

      <NextRuns bot={bot} />

      <Block title="Kostnad idag">
        <p className="tabular text-[14px]" data-testid="overview-cost">
          <span className="font-semibold" data-testid="spent-today">
            {formatUsd(bot.spentTodayUsd)}
          </span>
          {bot.dailyBudgetUsd !== null && <span className="text-text-3"> av {formatUsd(bot.dailyBudgetUsd)}</span>}
        </p>
        {bot.dailyBudgetUsd !== null && (
          <div className="h-1.5 overflow-hidden rounded-full bg-surface-3" aria-hidden>
            <div className={`h-full rounded-full ${share >= 1 ? "bg-attention" : "bg-text-3"}`} style={{ width: `${share * 100}%` }} />
          </div>
        )}
      </Block>
    </div>
  );
}
