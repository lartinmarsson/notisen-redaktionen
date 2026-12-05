"use client";

import type { Bot } from "@redaktionen/shared";
import { useState } from "react";
import { errorMessage } from "@/lib/api";
import { useUpdateBot } from "@/lib/queries";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { ErrorText, Field, TextInput } from "../ui/field";

export function RenameBotDialog({ bot, onClose }: { bot: Bot; onClose: () => void }) {
  const [name, setName] = useState(bot.name);
  const update = useUpdateBot(bot.id);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    update.mutate({ name: name.trim() }, { onSuccess: onClose });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Byt namn">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Namn" htmlFor="rename-bot">
          <TextInput id="rename-bot" autoFocus maxLength={30} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <ErrorText error={update.error ? errorMessage(update.error) : null} />
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Avbryt</Button>
          <Button type="submit" variant="primary" disabled={update.isPending || name.trim() === bot.name}>
            Spara
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
