"use client";

import type { Skill } from "@redaktionen/shared";
import { Check, CircleAlert, GraduationCap, LoaderCircle } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import { formatFull, formatRelative } from "@/lib/format";
import { displayToolName, RUN_STATUS_LABELS, toolName } from "@/lib/labels";
import { useTools } from "@/lib/queries";
import { useSkills } from "@/lib/skills-queries";
import { Select } from "../ui/field";
import { useToast } from "../ui/toast";
import { openSkillSheet } from "./skill-store";

/** "Använd 3 gånger", "Aldrig använd". */
export function usesText(s: Skill): string {
  const n = s.stats.runCount;
  return n === 0 ? "Aldrig använd" : `Använd ${n} ${n === 1 ? "gång" : "gånger"}`;
}

/** How the latest run with the skill ended, as a small mark (same marks as the automations). */
export function SkillLastMark({ skill }: { skill: Skill }) {
  const st = skill.stats.lastRunStatus;
  if (!st) return <span className="inline-block size-3.5" aria-hidden />;
  const label = `Senaste körningen: ${RUN_STATUS_LABELS[st].toLowerCase()}${skill.stats.lastRunAt ? `, ${formatFull(skill.stats.lastRunAt)}` : ""}`;
  const icon =
    st === "completed" ? (
      <Check className="size-3.5 text-ok" aria-label={label} role="img" />
    ) : st === "failed" ? (
      <CircleAlert className="size-3.5 text-attention" aria-label={label} role="img" />
    ) : st === "stopped" ? (
      <span className="text-[11.5px] text-text-3">Stoppad</span>
    ) : (
      <LoaderCircle className="size-3.5 animate-spin text-text-3" aria-label={label} role="img" />
    );
  return (
    <span title={label} className="inline-flex" data-testid="skill-last" data-last={st}>
      {icon}
    </span>
  );
}

/** "senast för 2 h sedan" or nothing. */
export function lastUsedText(s: Skill): string | null {
  return s.stats.lastRunAt ? `senast ${formatRelative(s.stats.lastRunAt)}` : null;
}

/** On an automation's row: the skill each run uses. Click opens it. */
export function SkillMark({ botId, skillId }: { botId: string; skillId: string }) {
  const skills = useSkills(botId);
  const skill = skills.data?.find((s) => s.id === skillId);
  return (
    <span
      className="relative z-10 inline-flex min-w-0 shrink items-center gap-1 truncate rounded border border-line px-1.5 text-[11.5px] text-text-3"
      title={skill ? `Använder färdigheten ”${skill.name}”` : "Använder en färdighet"}
      data-testid="skill-mark"
    >
      <GraduationCap className="size-3 shrink-0" aria-hidden />
      <span className="truncate">{skill?.name ?? "Färdighet"}</span>
    </span>
  );
}

/**
 * Pick the skill an automation's runs use (or none). Disabled skills are listed, marked, so a
 * saved choice stays visible; the hub refuses a skill of another bot.
 */
export function SkillSelect({ id, botId, value, onChange }: { id: string; botId: string; value: string | null; onChange: (v: string | null) => void }) {
  const skills = useSkills(botId);
  const list = skills.data ?? [];
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium">
        Färdighet
      </label>
      <Select id={id} value={value ?? ""} onChange={(e) => onChange(e.target.value || null)} data-testid="skill-select">
        <option value="">Ingen</option>
        {list.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
            {s.enabled ? "" : " (avstängd)"}
          </option>
        ))}
      </Select>
      <p className="text-xs text-text-3">
        {list.length === 0 ? "Boten har inga färdigheter än. Du skapar dem under Kunskap." : "Varje körning följer färdighetens steg och krav."}
      </p>
    </div>
  );
}

/** Opens a skill in its sheet. */
/**
 * People see a tool's title ("Skicka e-post", "Gmail · Skicka mejl"), never its raw name; the raw
 * name is only kept for a tool the bot does not have (there is no title to show).
 */
export function useToolLabel(botId: string, enabled = true): (name: string) => { label: string; known: boolean } {
  const tools = useTools(botId, enabled);
  const all = tools.data ? [...tools.data.tools, ...tools.data.connectors.flatMap((c) => c.tools)] : [];
  const byName = new Map(all.map((t) => [t.name, displayToolName(t.name, t.connectorName, t.title)]));
  return (name) => {
    const known = byName.get(name);
    if (known) return { label: known, known: true };
    // Before the list is loaded, a built-in's Swedish name; otherwise the name as it is.
    return { label: toolName(name), known: !tools.data };
  };
}

export function openSkill(botId: string, skillId: string): void {
  openSkillSheet({ mode: "view", botId, skillId });
}

/** "Spara som färdighet" on a finished run: the hub's draft opens in the editor; nothing is saved yet. */
export function useSaveAsSkill(): { busy: boolean; start: (botId: string, runId: string) => void } {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return {
    busy,
    start: (botId, runId) => {
      setBusy(true);
      api
        .skillDraft(runId)
        .then(({ draft }) => {
          const fields = { name: draft.name, description: draft.description, steps: draft.steps, requirements: draft.requirements, askTools: draft.askTools };
          openSkillSheet({ mode: "edit", botId, skillId: null, draft: fields, group: null, fromRun: true });
        })
        .catch((err: unknown) => toast.error(err))
        .finally(() => setBusy(false));
    },
  };
}
