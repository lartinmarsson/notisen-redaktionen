"use client";

import { GROUP_MAX_BOTS, GROUP_MIN_BOTS, type Group } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Archive, ArchiveRestore, Trash2, UserMinus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { removeGroup, upsertGroup, useBots } from "@/lib/queries";
import { BotAvatar } from "../ui/avatar";
import { Button, IconButton } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { ErrorText, Field, Select, TextInput } from "../ui/field";
import { Spinner } from "../ui/spinner";

/** Rename (or back to the suggested name), members within 2–6, archive, delete with confirmation. */
export function GroupSettingsDialog({ group, onClose }: { group: Group; onClose: () => void }) {
  const qc = useQueryClient();
  const router = useRouter();
  const bots = useBots();
  const [name, setName] = useState(group.name);
  const [adding, setAdding] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const memberIds = new Set(group.members.map((m) => m.botId));
  const candidates = (bots.data ?? []).filter((b) => !b.archived && !memberIds.has(b.id));
  const atMin = group.members.length <= GROUP_MIN_BOTS;
  const atMax = group.members.length >= GROUP_MAX_BOTS;

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const saveName = (value: string | null) =>
    run("name", async () => {
      const res = await api.updateGroup(group.id, { name: value });
      upsertGroup(qc, res.group);
      setName(res.group.name);
    });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Gruppens inställningar" width="max-w-lg">
      <div className="flex flex-col gap-5" data-testid="group-settings">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim() && name.trim() !== group.name) void saveName(name.trim());
          }}
        >
          <Field
            label="Namn"
            htmlFor="group-settings-name"
            hint={group.nameIsCustom ? "Eget namn." : "Föreslaget från botarnas namn – följer med när medlemmarna ändras."}
          >
            <div className="flex flex-wrap gap-2">
              <TextInput
                id="group-settings-name"
                className="min-w-0 flex-1"
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
                data-testid="group-settings-name"
              />
              <Button type="submit" variant="primary" disabled={busy !== null || !name.trim() || name.trim() === group.name}>
                Spara
              </Button>
              {group.nameIsCustom && (
                <Button onClick={() => void saveName(null)} disabled={busy !== null} data-testid="group-name-suggested">
                  Använd föreslaget namn
                </Button>
              )}
            </div>
          </Field>
        </form>

        <section aria-labelledby="group-members-title">
          <h3 id="group-members-title" className="mb-1.5 flex items-baseline justify-between text-[13.5px] font-medium">
            Medlemmar
            <span className="tabular text-xs font-normal text-text-3">
              {group.members.length} av {GROUP_MIN_BOTS}–{GROUP_MAX_BOTS}
            </span>
          </h3>
          <ul className="flex flex-col gap-px rounded-lg border border-line p-1" data-testid="group-members">
            {group.members.map((m) => {
              const b = bots.data?.find((x) => x.id === m.botId);
              return (
                <li key={m.botId} className="flex items-center gap-2.5 rounded-md px-2 py-1" data-testid="group-member" data-bot-name={m.name}>
                  {b && <BotAvatar avatar={b.avatar} size={22} />}
                  <span className="min-w-0 flex-1 truncate text-[14px]">{m.name}</span>
                  <IconButton
                    size="sm"
                    label={atMin ? `${m.name} kan inte tas bort – en grupp har minst ${GROUP_MIN_BOTS} bots` : `Ta bort ${m.name} ur gruppen`}
                    disabled={atMin || busy !== null}
                    onClick={() =>
                      void run(`remove-${m.botId}`, async () => {
                        const res = await api.removeGroupMember(group.id, m.botId);
                        upsertGroup(qc, res.group);
                        if (!res.group.nameIsCustom) setName(res.group.name);
                      })
                    }
                    data-testid="group-member-remove"
                  >
                    <UserMinus className="size-3.5" aria-hidden />
                  </IconButton>
                </li>
              );
            })}
          </ul>
          {atMin && <p className="mt-1 text-xs text-text-3">En grupp har minst {GROUP_MIN_BOTS} bots.</p>}
          {atMax ? (
            <p className="mt-2 text-xs text-text-3" data-testid="group-full">
              Gruppen är full – högst {GROUP_MAX_BOTS} bots.
            </p>
          ) : candidates.length > 0 ? (
            <form
              className="mt-2 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!adding) return;
                void run("add", async () => {
                  const res = await api.addGroupMember(group.id, adding);
                  upsertGroup(qc, res.group);
                  if (!res.group.nameIsCustom) setName(res.group.name);
                  setAdding("");
                });
              }}
            >
              <Select aria-label="Lägg till en bot" value={adding} onChange={(e) => setAdding(e.target.value)} data-testid="group-add-select">
                <option value="">Lägg till en bot …</option>
                {candidates.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </Select>
              <Button type="submit" disabled={!adding || busy !== null} data-testid="group-add">
                {busy === "add" && <Spinner className="size-3.5" />}
                Lägg till
              </Button>
            </form>
          ) : null}
        </section>

        <section className="flex flex-col gap-2 border-t border-line pt-4">
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() =>
                void run("archive", async () => {
                  const res = await api.updateGroup(group.id, { archived: !group.archived });
                  upsertGroup(qc, res.group);
                })
              }
              disabled={busy !== null}
              data-testid="group-archive"
            >
              {group.archived ? <ArchiveRestore className="size-4" aria-hidden /> : <Archive className="size-4" aria-hidden />}
              {group.archived ? "Återställ gruppen" : "Arkivera"}
            </Button>
            {!confirmDelete && (
              <Button variant="ghost" onClick={() => setConfirmDelete(true)} data-testid="group-delete">
                <Trash2 className="size-4" aria-hidden />
                Ta bort gruppen
              </Button>
            )}
          </div>
          {!group.archived && <p className="text-xs text-text-3">Arkivering stoppar turen som pågår och tömmer kön.</p>}
          {confirmDelete && (
            <div className="flex flex-col gap-2 rounded-lg border border-danger/30 bg-danger-soft p-3" data-testid="group-delete-confirm">
              <p className="text-[13.5px]">
                Ta bort {group.name}? Tråden, meddelandena och korten i gruppen tas bort. Botarna och deras egna trådar finns kvar.
                Det går inte att ångra.
              </p>
              <div className="flex gap-2">
                <Button
                  variant="danger"
                  disabled={busy !== null}
                  onClick={() =>
                    void run("delete", async () => {
                      await api.deleteGroup(group.id);
                      onClose();
                      router.push("/");
                      removeGroup(qc, group.id);
                    })
                  }
                  data-testid="group-delete-confirm-button"
                >
                  Ta bort gruppen
                </Button>
                <Button onClick={() => setConfirmDelete(false)}>Avbryt</Button>
              </div>
            </div>
          )}
        </section>
        <ErrorText error={error} />
      </div>
    </Dialog>
  );
}
