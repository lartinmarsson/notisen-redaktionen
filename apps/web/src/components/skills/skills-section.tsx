"use client";

import type { Bot, Skill } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { GraduationCap, Plus } from "lucide-react";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { useSkills, upsertSkill } from "@/lib/skills-queries";
import { Button } from "../ui/button";
import { ImportantMark } from "../review/review-parts";
import { GroupDialog } from "../ui/group-field";
import { RowMenu } from "../ui/row-menu";
import { Switch } from "../ui/switch";
import { useToast } from "../ui/toast";
import { lastUsedText, openSkill, SkillLastMark, usesText } from "./skill-parts";
import { newSkill } from "./skill-sheet";

/** One skill, one row (its group is the heading above it): name and description, how often used and how the last run ended, on/off. */
function SkillRow({ skill }: { skill: Skill }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [groupOpen, setGroupOpen] = useState(false);
  const patch = (body: { enabled?: boolean; group?: string | null }) => api.updateSkill(skill.botId, skill.id, body).then((res) => upsertSkill(qc, res.skill));
  const used = lastUsedText(skill);
  return (
    <li
      className="group relative flex min-h-14 items-center gap-3 px-3 py-2 hover:bg-surface-2 focus-within:bg-surface-2"
      data-testid="skill-row"
      data-skill={skill.name}
      data-enabled={skill.enabled ? "true" : "false"}
    >
      <button
        type="button"
        onClick={() => openSkill(skill.botId, skill.id)}
        className="min-w-0 flex-1 text-left after:absolute after:inset-0 focus-visible:outline-none"
        aria-label={`${skill.name}: visa detaljer`}
        data-testid="skill-open"
      >
        <span className="flex items-center gap-2">
          <span className={`truncate text-[14px] font-medium ${skill.enabled ? "" : "text-text-3"}`} data-testid="skill-row-name">
            {skill.name}
          </span>
          {skill.important && <ImportantMark title="Färdighetens svar granskas av en annan modell" />}
        </span>
        <span className="block truncate text-[13px] text-text-3" data-testid="skill-row-description">
          {skill.description}
        </span>
        <span className="flex items-center gap-1.5 text-[12.5px] text-text-3" data-testid="skill-row-uses">
          {usesText(skill)}
          {used ? ` · ${used}` : ""}
          <SkillLastMark skill={skill} />
        </span>
      </button>
      <span className="relative flex shrink-0 items-center gap-1">
        <Switch
          id={`skill-on-${skill.id}`}
          label={`${skill.name} på`}
          checked={skill.enabled}
          disabled={busy}
          onCheckedChange={(v) => {
            setBusy(true);
            patch({ enabled: v })
              .catch((err: unknown) => toast.error(err))
              .finally(() => setBusy(false));
          }}
        />
        <RowMenu
          label={`Fler val för ${skill.name}`}
          items={[
            { key: "open", label: "Visa detaljer", onSelect: () => openSkill(skill.botId, skill.id) },
            { key: "group", label: skill.group ? "Byt grupp …" : "Lägg i grupp …", onSelect: () => setGroupOpen(true) },
          ]}
        />
      </span>
      {groupOpen && <GroupDialog open onOpenChange={setGroupOpen} name={skill.name} current={skill.group} onSave={(group) => patch({ group })} />}
    </li>
  );
}

/** By own group when any skill has one ("Utan grupp" last); one plain list otherwise. */
function sections(list: Skill[]): { title: string | null; items: Skill[] }[] {
  const names = [...new Set(list.map((s) => s.group?.trim()).filter((g): g is string => !!g))].sort((a, b) => a.localeCompare(b, "sv"));
  if (names.length === 0) return [{ title: null, items: list }];
  const out = names.map((n) => ({ title: n, items: list.filter((s) => s.group?.trim() === n) }));
  const rest = list.filter((s) => !s.group?.trim());
  return rest.length ? [...out, { title: "Utan grupp", items: rest }] : out;
}

/** Kunskap → Färdigheter: the bot's saved ways of doing a task. */
export function SkillsSection({ bot }: { bot: Bot }) {
  const skills = useSkills(bot.id);
  return (
    <section className="flex flex-col gap-2" data-testid="skills-section">
      <div className="flex items-center gap-2">
        <h3 className="flex-1 text-[13.5px] font-semibold">Färdigheter</h3>
        <Button size="sm" onClick={() => newSkill(bot.id)} data-testid="skill-new">
          <Plus className="size-3.5" aria-hidden />
          Ny färdighet
        </Button>
      </div>
      <p className="text-xs text-text-3">Sparade sätt att göra en uppgift: steg, krav och verktyg som alltid frågar. Boten väljer en när beskrivningen passar.</p>
      {skills.isPending ? (
        <p className="text-[13.5px] text-text-3">Hämtar färdigheterna …</p>
      ) : skills.error ? (
        <p role="alert" className="text-[13.5px] text-danger">
          {errorMessage(skills.error)}
        </p>
      ) : skills.data.length === 0 ? (
        <div className="flex items-center gap-2 rounded-lg border border-dashed border-line px-3 py-3 text-[13.5px] text-text-3" data-testid="skills-empty">
          <GraduationCap className="size-4 shrink-0" aria-hidden />
          Inga färdigheter än. Skapa en här, eller spara en färdig körning som färdighet från svarets meny.
        </div>
      ) : (
        sections(skills.data).map((sec) => (
          <div key={sec.title ?? "all"} className="flex flex-col gap-1" data-testid="skill-group" data-group={sec.title ?? ""}>
            {sec.title && <h4 className="mt-1 text-[12.5px] font-semibold tracking-wide text-text-3 uppercase">{sec.title}</h4>}
            <ul className="divide-y divide-line rounded-lg border border-line">
              {sec.items.map((s) => (
                <SkillRow key={s.id} skill={s} />
              ))}
            </ul>
          </div>
        ))
      )}
    </section>
  );
}
