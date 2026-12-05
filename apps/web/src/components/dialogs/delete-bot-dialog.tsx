"use client";

import type { Bot } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { qk } from "@/lib/queries";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { ErrorText, Field, TextInput } from "../ui/field";

/** Deleting needs the bot's exact name typed, as the hub requires. */
export function DeleteBotDialog({ bot, onClose }: { bot: Bot; onClose: () => void }) {
  const qc = useQueryClient();
  const router = useRouter();
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.deleteBot(bot.id, confirm);
      qc.setQueryData<{ bots: Bot[] }>(qk.bots, (old) => (old ? { bots: old.bots.filter((b) => b.id !== bot.id) } : old));
      onClose();
      router.replace("/");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Radera ${bot.name}?`}
      description="Tråden, meddelandena, uppdragen, botens eget minne, reglerna och godkännandena raderas. Det går inte att ångra. Händelseloggen sparas."
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label={`Skriv ${bot.name} för att bekräfta`} htmlFor="delete-confirm">
          <TextInput
            id="delete-confirm"
            autoFocus
            autoComplete="off"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
        </Field>
        <ErrorText error={error} />
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Avbryt</Button>
          <Button type="submit" variant="danger" disabled={busy || confirm !== bot.name}>
            Radera boten
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
