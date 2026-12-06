"use client";

import type { SkillsResponse } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { errorMessage } from "@/lib/api";
import { useAutomationOverview } from "@/lib/skills-queries";
import { Button } from "./button";
import { Dialog } from "./dialog";
import { TextInput } from "./field";

const MAX = 60;

/**
 * Every own group in use (Egen grupp): on routines, webhooks and board watches (the overview) and
 * on the skills loaded so far. There is no list of groups of its own; a group exists while used.
 */
export function useGroupOptions(): string[] {
  const qc = useQueryClient();
  const overview = useAutomationOverview().data;
  const names = new Set<string>();
  for (const it of overview?.items ?? []) if (it.group?.trim()) names.add(it.group.trim());
  for (const [, data] of qc.getQueriesData<SkillsResponse>({ queryKey: ["skills"] })) {
    for (const s of data?.skills ?? []) if (s.group?.trim()) names.add(s.group.trim());
  }
  return [...names].sort((a, b) => a.localeCompare(b, "sv"));
}

/**
 * Pick an existing group or type a new one: one text field, the existing groups as buttons
 * under it (filtered by what is typed). Empty = no group.
 */
export function GroupField({ id, value, onChange, options }: { id: string; value: string; onChange: (v: string) => void; options: string[] }) {
  const typed = value.trim().toLocaleLowerCase("sv");
  const shown = options.filter((o) => o !== value.trim() && (!typed || o.toLocaleLowerCase("sv").includes(typed)));
  return (
    <div className="flex flex-col gap-1.5" data-testid="group-field">
      <label htmlFor={id} className="text-[13px] font-medium">
        Egen grupp
      </label>
      <TextInput
        id={id}
        maxLength={MAX}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={options.length > 0 ? "Välj nedan eller skriv en ny" : "Skriv ett namn, till exempel Ekonomi"}
        autoComplete="off"
        data-testid="group-input"
      />
      {shown.length > 0 && (
        <div className="flex flex-wrap gap-1.5" aria-label="Grupper som finns">
          {shown.map((o) => (
            <button
              key={o}
              type="button"
              onClick={() => onChange(o)}
              className="rounded-full border border-line px-2.5 py-0.5 text-[12.5px] text-text-2 hover:border-line-strong hover:bg-surface-2 hover:text-text"
              data-testid="group-option"
            >
              {o}
            </button>
          ))}
        </div>
      )}
      <p className="text-xs text-text-3">Lämna tomt för ingen grupp.</p>
    </div>
  );
}

/** "Välj grupp …" from a row's menu or a detail view: the same field, saved at once. */
export function GroupDialog({
  open,
  onOpenChange,
  name,
  current,
  onSave,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** What is being grouped, for the title. */
  name: string;
  current: string | null;
  onSave: (group: string | null) => Promise<void>;
}) {
  const options = useGroupOptions();
  const [value, setValue] = useState(current ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (group: string | null) => {
    setBusy(true);
    setError(null);
    try {
      await onSave(group);
      onOpenChange(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Egen grupp" description={`För ”${name}”.`}>
      <form
        className="flex flex-col gap-4"
        data-testid="group-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          void save(value.trim() || null);
        }}
      >
        <GroupField id="group-dialog-input" value={value} onChange={setValue} options={options} />
        {error && (
          <p role="alert" className="text-[13px] text-danger">
            {error}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" disabled={busy} data-testid="group-save">
            Spara
          </Button>
          {current && (
            <Button variant="ghost" disabled={busy} onClick={() => void save(null)} data-testid="group-clear">
              Ta bort ur gruppen
            </Button>
          )}
        </div>
      </form>
    </Dialog>
  );
}

/** The group of a row: a quiet mark, nothing when none. */
export function GroupMark({ group }: { group: string | null }) {
  if (!group) return null;
  return (
    <span className="truncate rounded border border-line px-1.5 text-[11.5px] text-text-3" data-testid="group-mark" title={`Egen grupp: ${group}`}>
      {group}
    </span>
  );
}
