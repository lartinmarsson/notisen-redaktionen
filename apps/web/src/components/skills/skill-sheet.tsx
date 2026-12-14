"use client";

import type { Skill, SkillVersion } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Dialog as RDialog } from "radix-ui";
import { GraduationCap, Play, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/api";
import { formatFull, formatWhen } from "@/lib/format";
import { useSkills, useSkillVersions, upsertSkill } from "@/lib/skills-queries";
import { Button, IconButton } from "../ui/button";
import { TextArea } from "../ui/field";
import { GroupDialog } from "../ui/group-field";
import { RowMenu } from "../ui/row-menu";
import { Switch } from "../ui/switch";
import { useToast } from "../ui/toast";
import { SkillEditor } from "./skill-editor";
import { lastUsedText, SkillLastMark, usesText, useToolLabel } from "./skill-parts";
import { EMPTY_SKILL, openSkillSheet, type SkillSheet, useSkillSheet } from "./skill-store";

function Section({ title, children, testId }: { title: string; children: React.ReactNode; testId?: string }) {
  return (
    <section className="flex flex-col gap-1.5" data-testid={testId}>
      <h3 className="text-[12.5px] font-semibold tracking-wide text-text-3 uppercase">{title}</h3>
      {children}
    </section>
  );
}

const CHANGE_LABELS: Record<SkillVersion["change"], string> = { created: "Skapad", updated: "Ändrad", restored: "Återställd" };

function Versions({ skill }: { skill: Skill }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const versions = useSkillVersions(skill.botId, skill.id, open);
  const [busy, setBusy] = useState(false);
  const restore = (v: number) => {
    setBusy(true);
    api
      .restoreSkill(skill.botId, skill.id, v)
      .then((res) => {
        upsertSkill(qc, res.skill);
        toast.info(`Version ${v} är återställd som version ${res.skill.version}.`);
      })
      .catch((err: unknown) => toast.error(err))
      .finally(() => setBusy(false));
  };
  return (
    <Section title="Versioner" testId="skill-versions">
      {!open ? (
        <Button size="sm" variant="ghost" className="self-start" onClick={() => setOpen(true)} data-testid="skill-versions-open">
          Visa versioner ({skill.version})
        </Button>
      ) : versions.isPending ? (
        <p className="text-[13.5px] text-text-3">Hämtar versionerna …</p>
      ) : (
        <ol className="divide-y divide-line rounded-lg border border-line">
          {(versions.data ?? []).map((v) => (
            <li key={v.version} className="flex items-center gap-3 px-3 py-2 text-[13.5px]" data-testid="skill-version" data-version={v.version}>
              <span className="tabular w-8 shrink-0 font-medium">v{v.version}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate">
                  {CHANGE_LABELS[v.change]}
                  {v.restoredFrom ? ` från v${v.restoredFrom}` : ""}
                  {v.author === "bot" ? " · föreslagen av boten" : ""}
                  {!v.enabled ? " · avstängd" : ""}
                </span>
                <span className="block truncate text-[12.5px] text-text-3" title={formatFull(v.createdAt)}>
                  {formatWhen(v.createdAt)} · {v.steps.length} {v.steps.length === 1 ? "steg" : "steg"}
                </span>
              </span>
              {v.version === skill.version ? (
                <span className="text-[12.5px] text-text-3">Nuvarande</span>
              ) : (
                <Button size="sm" disabled={busy} onClick={() => restore(v.version)} data-testid="skill-restore">
                  Återställ
                </Button>
              )}
            </li>
          ))}
        </ol>
      )}
    </Section>
  );
}

function RunBox({ skill, onStarted }: { skill: Skill; onStarted: () => void }) {
  const toast = useToast();
  const router = useRouter();
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const run = () => {
    setBusy(true);
    api
      .runSkill(skill.botId, skill.id, input.trim() || undefined)
      .then(() => {
        setInput("");
        onStarted();
        router.push(`/bot/${skill.botId}`);
      })
      .catch((err: unknown) => toast.error(err))
      .finally(() => setBusy(false));
  };
  return (
    <div className="flex flex-col gap-2" data-testid="skill-run">
      <label htmlFor="skill-run-input" className="text-[13.5px] font-medium">
        Kör färdigheten
      </label>
      <TextArea
        id="skill-run-input"
        rows={2}
        maxLength={20000}
        value={input}
        onChange={(e) => setInput(e.target.value)}
        placeholder="Valfritt: vad boten ska utgå från den här gången"
        data-testid="skill-run-input"
      />
      <Button variant="primary" className="self-start" disabled={busy || !skill.enabled} onClick={run} data-testid="skill-run-button">
        <Play className="size-4" aria-hidden />
        Kör
      </Button>
      {!skill.enabled && <p className="text-xs text-text-3">Slå på färdigheten för att köra den.</p>}
    </div>
  );
}

function Detail({ skill, onEdit }: { skill: Skill; onEdit: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [groupOpen, setGroupOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const patch = (body: { enabled?: boolean; group?: string | null }) => api.updateSkill(skill.botId, skill.id, body).then((res) => upsertSkill(qc, res.skill));
  const unknown = new Set(skill.askToolsUnknown);
  const toolLabel = useToolLabel(skill.botId);
  const used = lastUsedText(skill);
  return (
    <div className="flex flex-col gap-5" data-testid="skill-detail" data-skill={skill.name}>
      <p className="text-[14px] leading-relaxed" data-testid="skill-detail-description">
        {skill.description}
      </p>
      <div className="flex flex-wrap items-center gap-3 text-[13.5px]">
        <Switch
          id="skill-enabled"
          label="På"
          checked={skill.enabled}
          disabled={busy}
          onCheckedChange={(v) => {
            setBusy(true);
            patch({ enabled: v })
              .catch((err: unknown) => toast.error(err))
              .finally(() => setBusy(false));
          }}
        />
        <span className="inline-flex items-center gap-1.5 text-text-2" data-testid="skill-detail-uses">
          {usesText(skill)}
          {used ? ` · ${used}` : ""}
          <SkillLastMark skill={skill} />
        </span>
        <span className="text-text-3">Version {skill.version}</span>
        <span className="ml-auto flex items-center gap-1">
          <Button variant="ghost" onClick={onEdit} data-testid="skill-edit">
            Ändra
          </Button>
          <RowMenu
            label={`Fler val för ${skill.name}`}
            alwaysVisible
            items={[
              { key: "group", label: skill.group ? "Byt grupp …" : "Lägg i grupp …", onSelect: () => setGroupOpen(true) },
              {
                key: "delete",
                label: "Radera …",
                separatorBefore: true,
                onSelect: () =>
                  void api
                    .deleteSkill(skill.botId, skill.id)
                    .then(() => {
                      upsertSkill(qc, skill, true);
                      openSkillSheet(null);
                    })
                    .catch((err: unknown) => toast.error(err)),
                confirm: {
                  title: "Radera färdigheten?",
                  text: `”${skill.name}” försvinner. Rutiner och bevakningar som använder den misslyckas tills du väljer en annan.`,
                  action: "Radera",
                },
              },
            ]}
          />
        </span>
      </div>
      <p className="text-[13.5px] text-text-2" data-testid="skill-detail-group">
        Egen grupp: {skill.group ?? "ingen"}
      </p>

      <RunBox skill={skill} onStarted={() => openSkillSheet(null)} />

      <Section title="Steg" testId="skill-detail-steps">
        <ol className="list-decimal space-y-1 pl-5 text-[14px] leading-relaxed">
          {skill.steps.map((s, i) => (
            <li key={i} className="whitespace-pre-wrap [overflow-wrap:anywhere]">
              {s}
            </li>
          ))}
        </ol>
      </Section>
      <Section title="Krav" testId="skill-detail-requirements">
        {skill.requirements.length === 0 ? (
          <p className="text-[13.5px] text-text-3">Inga krav.</p>
        ) : (
          <ul className="list-disc space-y-1 pl-5 text-[14px] leading-relaxed">
            {skill.requirements.map((r, i) => (
              <li key={i} className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                {r}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Fråga alltid före" testId="skill-detail-ask">
        {skill.askTools.length === 0 ? (
          <p className="text-[13.5px] text-text-3">Inga extra frågor. Botens vanliga regler gäller.</p>
        ) : (
          <ul className="flex flex-col gap-1 text-[13.5px]">
            {skill.askTools.map((t) => (
              <li key={t} className="flex flex-wrap items-center gap-2" data-testid="skill-ask-item" data-tool={t} data-unknown={unknown.has(t) ? "true" : undefined}>
                {unknown.has(t) ? (
                  <code className="rounded bg-surface-2 px-1">{t}</code>
                ) : (
                  <span title={t}>{toolLabel(t).label}</span>
                )}
                {unknown.has(t) && <span className="text-[13px] text-attention">Okänt verktyg för boten: har ingen verkan.</span>}
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-text-3">En färdighet kan bara få boten att fråga oftare, aldrig mer sällan.</p>
      </Section>
      <Versions skill={skill} />
      <p className="text-xs text-text-3">Skapad {formatFull(skill.createdAt)}</p>
      {groupOpen && <GroupDialog open onOpenChange={setGroupOpen} name={skill.name} current={skill.group} onSave={(group) => patch({ group })} />}
    </div>
  );
}

function Body({ sheet }: { sheet: SkillSheet }) {
  const skills = useSkills(sheet.botId);
  const skill = sheet.skillId ? skills.data?.find((s) => s.id === sheet.skillId) : undefined;
  if (sheet.mode === "edit") {
    return (
      <SkillEditor
        botId={sheet.botId}
        skillId={sheet.skillId}
        initial={sheet.draft}
        initialGroup={sheet.group}
        initialImportant={skill?.important ?? false}
        fromRun={sheet.fromRun}
        onCancel={() => openSkillSheet(sheet.skillId ? { mode: "view", botId: sheet.botId, skillId: sheet.skillId } : null)}
        onDone={(s) => openSkillSheet({ mode: "view", botId: s.botId, skillId: s.id })}
      />
    );
  }
  if (skills.isPending) return <p className="text-[13.5px] text-text-3">Hämtar färdigheten …</p>;
  if (!skill) return <p className="text-[13.5px] text-text-3">Färdigheten finns inte längre.</p>;
  return (
    <Detail
      skill={skill}
      onEdit={() =>
        openSkillSheet({
          mode: "edit",
          botId: skill.botId,
          skillId: skill.id,
          draft: { name: skill.name, description: skill.description, steps: skill.steps, requirements: skill.requirements, askTools: skill.askTools },
          group: skill.group,
          fromRun: false,
        })
      }
    />
  );
}

function title(sheet: SkillSheet, skill: Skill | undefined): string {
  if (sheet.mode === "edit") return sheet.skillId ? `Ändra ${skill?.name ?? "färdigheten"}` : sheet.fromRun ? "Spara som färdighet" : "Ny färdighet";
  return skill?.name ?? "Färdighet";
}

/** One skill in full, or its editor: a side sheet, full screen on a phone. Mounted once in the shell. */
export function SkillSheetHost() {
  const sheet = useSkillSheet();
  const skills = useSkills(sheet?.botId ?? "", sheet !== null);
  const skill = sheet?.skillId ? skills.data?.find((s) => s.id === sheet.skillId) : undefined;
  return (
    <RDialog.Root open={sheet !== null} onOpenChange={(o) => !o && openSkillSheet(null)}>
      <RDialog.Portal>
        <RDialog.Overlay className="fixed inset-0 z-40 bg-black/25 dark:bg-black/55" />
        <RDialog.Content
          className="fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l border-line bg-surface shadow-pop focus:outline-none sm:w-[min(100vw,560px)]"
          data-testid="skill-sheet"
          data-mode={sheet?.mode}
        >
          {sheet && (
            <>
              <div className="flex h-14 shrink-0 items-center gap-3 border-b border-line px-4">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-line">
                  <GraduationCap className="size-4 text-text-2" aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <RDialog.Title className="truncate text-[15px] font-semibold" data-testid="skill-sheet-title">
                    {title(sheet, skill)}
                  </RDialog.Title>
                  <RDialog.Description className="text-[12.5px] text-text-3">Färdighet</RDialog.Description>
                </div>
                <RDialog.Close asChild>
                  <IconButton label="Stäng" data-testid="skill-sheet-close">
                    <X className="size-4" aria-hidden />
                  </IconButton>
                </RDialog.Close>
              </div>
              <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-5 py-5">
                <Body key={`${sheet.mode}-${sheet.skillId ?? "new"}`} sheet={sheet} />
              </div>
            </>
          )}
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}

/** "Ny färdighet" for a bot. */
export function newSkill(botId: string): void {
  openSkillSheet({ mode: "edit", botId, skillId: null, draft: EMPTY_SKILL, group: null, fromRun: false });
}
