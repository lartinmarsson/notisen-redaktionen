"use client";

import type { BotTool, ImprovementChange, Skill, SkillFields } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { useId, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { displayToolName } from "@/lib/labels";
import { useTools } from "@/lib/queries";
import { upsertSkill } from "@/lib/skills-queries";
import { Button, IconButton } from "../ui/button";
import { ErrorText, Field, TextArea, TextInput } from "../ui/field";
import { GroupField, useGroupOptions } from "../ui/group-field";
import { ImportantCheckbox } from "../review/review-parts";

/** An ordered list of short texts: add, remove, move up and down. */
function ListEditor({
  id,
  label,
  hint,
  items,
  onChange,
  addLabel,
  ordered,
  max,
  maxLength,
  testId,
}: {
  id: string;
  label: string;
  hint: string;
  items: string[];
  onChange: (v: string[]) => void;
  addLabel: string;
  ordered: boolean;
  max: number;
  maxLength: number;
  testId: string;
}) {
  const set = (i: number, v: string) => onChange(items.map((x, j) => (j === i ? v : x)));
  const move = (i: number, d: -1 | 1) => {
    const next = [...items];
    const [x] = next.splice(i, 1);
    next.splice(i + d, 0, x!);
    onChange(next);
  };
  return (
    <fieldset className="flex flex-col gap-1.5" data-testid={testId}>
      <legend className="mb-1.5 text-[13px] font-medium">{label}</legend>
      {items.length > 0 && (
        <ol className="flex flex-col gap-1.5">
          {items.map((v, i) => (
            <li key={i} className="flex items-start gap-1.5" data-testid={`${testId}-item`}>
              {ordered && <span className="tabular mt-2 w-5 shrink-0 text-right text-[12.5px] text-text-3">{i + 1}.</span>}
              <TextArea
                id={`${id}-${i}`}
                aria-label={`${ordered ? `Steg ${i + 1}` : `${label} ${i + 1}`}`}
                rows={1}
                maxLength={maxLength}
                value={v}
                onChange={(e) => set(i, e.target.value)}
                className="min-h-9 flex-1 py-1.5"
                data-testid={`${testId}-input`}
              />
              <span className="flex shrink-0 items-center">
                {ordered && (
                  <>
                    <IconButton size="sm" label={`Flytta upp steg ${i + 1}`} disabled={i === 0} onClick={() => move(i, -1)} data-testid={`${testId}-up`}>
                      <ArrowUp className="size-3.5" aria-hidden />
                    </IconButton>
                    <IconButton
                      size="sm"
                      label={`Flytta ner steg ${i + 1}`}
                      disabled={i === items.length - 1}
                      onClick={() => move(i, 1)}
                      data-testid={`${testId}-down`}
                    >
                      <ArrowDown className="size-3.5" aria-hidden />
                    </IconButton>
                  </>
                )}
                <IconButton
                  size="sm"
                  label={ordered ? `Ta bort steg ${i + 1}` : `Ta bort ${label.toLowerCase()} ${i + 1}`}
                  disabled={ordered && items.length === 1}
                  onClick={() => onChange(items.filter((_, j) => j !== i))}
                  data-testid={`${testId}-remove`}
                >
                  <X className="size-3.5" aria-hidden />
                </IconButton>
              </span>
            </li>
          ))}
        </ol>
      )}
      {items.length < max && (
        <Button size="sm" variant="ghost" className="self-start" onClick={() => onChange([...items, ""])} data-testid={`${testId}-add`}>
          <Plus className="size-3.5" aria-hidden />
          {addLabel}
        </Button>
      )}
      <p className="text-xs text-text-3">{hint}</p>
    </fieldset>
  );
}

/** The bot's tools to tick; names kept that are no tool of the bot are listed, flagged. */
function AskToolsPicker({ botId, value, onChange }: { botId: string; value: string[]; onChange: (v: string[]) => void }) {
  const tools = useTools(botId);
  const [filter, setFilter] = useState("");
  const all: BotTool[] = tools.data ? [...tools.data.tools, ...tools.data.connectors.flatMap((c) => c.tools)] : [];
  const names = new Set(all.map((t) => t.name));
  const unknown = value.filter((v) => !names.has(v));
  const f = filter.trim().toLocaleLowerCase("sv");
  const label = (t: BotTool) => displayToolName(t.name, t.connectorName, t.title);
  // Writing tools first: those are the ones worth a question.
  const shown = all
    .filter((t) => !f || label(t).toLocaleLowerCase("sv").includes(f) || t.name.includes(f))
    .sort((a, b) => (a.toolClass === b.toolClass ? label(a).localeCompare(label(b), "sv") : a.toolClass === "write" ? -1 : 1));
  const toggle = (name: string, on: boolean) => onChange(on ? [...value, name] : value.filter((v) => v !== name));
  return (
    <fieldset className="flex flex-col gap-1.5" data-testid="skill-ask-tools">
      <legend className="mb-1.5 text-[13px] font-medium">Fråga alltid före</legend>
      <p className="text-xs text-text-3">
        En färdighet kan bara få boten att fråga oftare, aldrig mer sällan: verktygen du kryssar i ber om ditt godkännande varje gång färdigheten används.
      </p>
      <TextInput aria-label="Sök bland verktygen" placeholder="Sök verktyg" value={filter} onChange={(e) => setFilter(e.target.value)} />
      <div className="scroll-thin max-h-56 overflow-y-auto rounded-lg border border-line">
        {tools.isPending && <p className="px-3 py-2 text-[13px] text-text-3">Hämtar verktygen …</p>}
        {shown.map((t) => (
          <label key={t.name} className="flex cursor-pointer items-center gap-2 border-b border-line px-3 py-1.5 text-[13px] last:border-b-0 hover:bg-surface-2">
            <input type="checkbox" checked={value.includes(t.name)} onChange={(e) => toggle(t.name, e.target.checked)} data-testid="skill-ask-tool" data-tool={t.name} />
            <span className="min-w-0 flex-1 truncate" title={t.name}>
              {label(t)}
            </span>
            <span className="shrink-0 text-[11.5px] text-text-3">{t.toolClass === "read" ? "Läs" : "Skriv"}</span>
          </label>
        ))}
      </div>
      {unknown.length > 0 && (
        <ul className="flex flex-col gap-1" data-testid="skill-ask-unknown">
          {unknown.map((u) => (
            <li key={u} className="flex items-center gap-2 text-[12.5px]">
              <code className="rounded bg-surface-2 px-1">{u}</code>
              <span className="text-attention">Boten har inget verktyg med det namnet, så det har ingen verkan.</span>
              <Button size="sm" variant="ghost" onClick={() => toggle(u, false)}>
                Ta bort
              </Button>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}

const clean = (xs: string[]) => xs.map((x) => x.trim()).filter(Boolean);

/**
 * Create or change a skill: name, description, ordered steps, requirements, tools that always
 * ask, and the own group. Nothing is saved until the owner saves (also for a draft from a run).
 */
/** "Ändra" on a bot's förbättringsförslag: the edited change is accepted, nothing else is saved here. */
export type SkillProposalMode = { onAccept: (change: Extract<ImprovementChange, { kind: "skill" }>) => Promise<void> };

export function SkillEditor({
  botId,
  skillId,
  initial,
  initialGroup,
  initialImportant = false,
  fromRun,
  proposal,
  onDone,
  onCancel,
}: {
  botId: string;
  skillId: string | null;
  initial: SkillFields;
  initialGroup: string | null;
  initialImportant?: boolean;
  fromRun: boolean;
  /**
   * A bot's förslag (L-08): only name, description, steps and requirements can be part of it, so
   * the tools that ask, the group and the review are not offered; saving accepts the förslag.
   */
  proposal?: SkillProposalMode;
  onDone: (s: Skill) => void;
  onCancel: () => void;
}) {
  const qc = useQueryClient();
  const id = useId();
  const groups = useGroupOptions();
  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description);
  const [steps, setSteps] = useState<string[]>(initial.steps.length ? initial.steps : [""]);
  const [requirements, setRequirements] = useState<string[]>(initial.requirements);
  const [askTools, setAskTools] = useState<string[]>(initial.askTools);
  const [group, setGroup] = useState(initialGroup ?? "");
  const [important, setImportant] = useState(initialImportant);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = {
      name: name.trim(),
      description: description.trim(),
      steps: clean(steps),
      requirements: clean(requirements),
      askTools,
      group: group.trim() || null,
      important,
    };
    if (!body.name) return setError("Ge färdigheten ett namn.");
    if (!body.description) return setError("Skriv en rad om när färdigheten passar.");
    if (body.steps.length === 0) return setError("Skriv minst ett steg.");
    setBusy(true);
    setError(null);
    try {
      if (proposal) {
        // The card closes the editor once the hub has accepted.
        const { name: n, description: d, steps: st, requirements: rq } = body;
        await proposal.onAccept({ kind: "skill", skillId, name: n, description: d, steps: st, requirements: rq });
        return;
      }
      const res = skillId ? await api.updateSkill(botId, skillId, body) : await api.createSkill(botId, body);
      upsertSkill(qc, res.skill);
      onDone(res.skill);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void save(e)} className="flex flex-col gap-4" data-testid="skill-editor">
      {fromRun && (
        <p className="rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-text-2" data-testid="skill-draft-note">
          Ett utkast från körningen. Ändra det som inte stämmer; inget sparas förrän du sparar.
        </p>
      )}
      <Field label="Namn" htmlFor={`${id}-name`}>
        <TextInput id={`${id}-name`} maxLength={100} value={name} onChange={(e) => setName(e.target.value)} data-testid="skill-name" />
      </Field>
      <Field label="Beskrivning" htmlFor={`${id}-desc`} hint="En rad: när färdigheten passar. Boten läser den för att välja.">
        <TextInput id={`${id}-desc`} maxLength={300} value={description} onChange={(e) => setDescription(e.target.value)} data-testid="skill-description" />
      </Field>
      <ListEditor
        id={`${id}-steps`}
        label="Steg"
        hint="I den ordning boten ska följa dem."
        items={steps}
        onChange={setSteps}
        addLabel="Lägg till steg"
        ordered
        max={30}
        maxLength={2000}
        testId="skill-steps"
      />
      <ListEditor
        id={`${id}-req`}
        label="Krav"
        hint="Det resultatet ska uppfylla. Boten kontrollerar svaret mot kraven innan det levereras."
        items={requirements}
        onChange={setRequirements}
        addLabel="Lägg till krav"
        ordered={false}
        max={20}
        maxLength={1000}
        testId="skill-requirements"
      />
      {!proposal && (
        <>
          <AskToolsPicker botId={botId} value={askTools} onChange={setAskTools} />
          <ImportantCheckbox id={`${id}-important`} checked={important} onChange={setImportant} what="färdighetens" />
          <GroupField id={`${id}-group`} value={group} onChange={setGroup} options={groups} />
        </>
      )}
      <ErrorText error={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={busy} data-testid="skill-save">
          {proposal ? "Godta med ändringarna" : skillId ? "Spara ändringar" : "Spara färdigheten"}
        </Button>
        <Button onClick={onCancel} disabled={busy}>
          Avbryt
        </Button>
      </div>
    </form>
  );
}
