"use client";

import { GROUP_MAX_BOTS, GROUP_MIN_BOTS } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { joinNames } from "@/lib/labels";
import { qk, upsertGroup, useBots } from "@/lib/queries";
import { BotAvatar } from "../ui/avatar";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { ErrorText, Field, TextInput } from "../ui/field";
import { Spinner } from "../ui/spinner";

/**
 * A new group: 2–6 of your own bots. The name is suggested from the bots' names (as the hub
 * does) and follows the members until you write your own.
 */
export function CreateGroupDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const qc = useQueryClient();
  const router = useRouter();
  const bots = useBots();
  const own = (bots.data ?? []).filter((b) => !b.archived);
  const [picked, setPicked] = useState<string[]>([]);
  const [customName, setCustomName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pickedBots = picked.map((id) => own.find((b) => b.id === id)).filter((b) => b !== undefined);
  const suggested = joinNames(pickedBots.map((b) => b.name));
  const name = customName ?? suggested;
  const tooFew = picked.length < GROUP_MIN_BOTS;
  const full = picked.length >= GROUP_MAX_BOTS;

  const reset = () => {
    setPicked([]);
    setCustomName(null);
    setError(null);
    setBusy(false);
  };
  const close = (o: boolean) => {
    if (!o) reset();
    onOpenChange(o);
  };

  const toggle = (id: string) =>
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length >= GROUP_MAX_BOTS ? p : [...p, id]));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (tooFew) return setError(`Välj minst ${GROUP_MIN_BOTS} bots.`);
    setBusy(true);
    setError(null);
    try {
      const custom = customName?.trim();
      const res = await api.createGroup({ botIds: picked, ...(custom && custom !== suggested ? { name: custom } : {}) });
      upsertGroup(qc, res.group);
      void qc.invalidateQueries({ queryKey: qk.groups });
      close(false);
      router.push(`/grupp/${res.group.id}`);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={close}
      title="Ny grupp"
      description={`Du och ${GROUP_MIN_BOTS}–${GROUP_MAX_BOTS} av dina bots i en gemensam tråd. Nämn en bot med @ för att ge den ordet.`}
    >
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4" data-testid="create-group-form">
        <fieldset>
          <legend className="mb-1.5 flex w-full items-baseline justify-between text-[13.5px] font-medium">
            Bots
            <span className="tabular text-xs font-normal text-text-3" data-testid="group-pick-count" aria-live="polite">
              {picked.length} av högst {GROUP_MAX_BOTS} valda
            </span>
          </legend>
          {bots.isPending ? (
            <Spinner label="Laddar bots" />
          ) : own.length < GROUP_MIN_BOTS ? (
            <p className="text-[13.5px] text-text-2">Du behöver minst {GROUP_MIN_BOTS} bots för en grupp. Skapa en bot till först.</p>
          ) : (
            <ul className="flex max-h-72 flex-col gap-px overflow-y-auto rounded-lg border border-line p-1" data-testid="group-pick-list">
              {own.map((b) => {
                const checked = picked.includes(b.id);
                const disabled = !checked && full;
                return (
                  <li key={b.id}>
                    <label
                      className={`flex items-center gap-2.5 rounded-md px-2 py-1.5 text-[14px] ${disabled ? "opacity-50" : "cursor-pointer hover:bg-surface-2"}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={disabled}
                        onChange={() => toggle(b.id)}
                        className="size-4 accent-[var(--color-accent)]"
                        data-testid="group-pick"
                        data-bot-name={b.name}
                      />
                      <BotAvatar avatar={b.avatar} size={22} />
                      <span className="min-w-0 flex-1 truncate">{b.name}</span>
                      {b.label && <span className="truncate text-xs text-text-3">{b.label}</span>}
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
          {full && <p className="mt-1 text-xs text-text-3">En grupp har högst {GROUP_MAX_BOTS} bots.</p>}
        </fieldset>
        <Field
          label="Namn"
          htmlFor="group-name"
          hint={customName === null ? "Föreslaget från botarnas namn – följer med om du byter medlemmar." : undefined}
        >
          <div className="flex gap-2">
            <TextInput
              id="group-name"
              maxLength={100}
              value={name}
              placeholder="Välj bots först"
              onChange={(e) => setCustomName(e.target.value)}
              data-testid="group-name"
            />
            {customName !== null && (
              <Button onClick={() => setCustomName(null)} data-testid="group-name-reset">
                Använd förslaget
              </Button>
            )}
          </div>
        </Field>
        <ErrorText error={error} />
        <div className="flex justify-end gap-2">
          <Button onClick={() => close(false)}>Avbryt</Button>
          <Button type="submit" variant="primary" disabled={busy || tooFew || (customName !== null && !customName.trim())} data-testid="create-group">
            {busy && <Spinner className="size-3.5" />}
            Skapa grupp
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
