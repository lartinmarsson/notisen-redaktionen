"use client";

import type { Avatar, Bot } from "@redaktionen/shared";
import { useState } from "react";
import { errorMessage } from "@/lib/api";
import { useUpdateBot } from "@/lib/queries";
import { AvatarPicker } from "../ui/avatar-picker";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { ErrorText, Field, TextInput } from "../ui/field";

export function RenameBotDialog({ bot, onClose }: { bot: Bot; onClose: () => void }) {
  const [name, setName] = useState(bot.name);
  const [label, setLabel] = useState(bot.label ?? "");
  const [avatar, setAvatar] = useState<Avatar>(bot.avatar);
  const update = useUpdateBot(bot.id);
  const renamed = name.trim() !== bot.name;
  const relabelled = label.trim() !== (bot.label ?? "");
  const restyled = JSON.stringify(avatar) !== JSON.stringify(bot.avatar);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    update.mutate(
      {
        ...(renamed ? { name: name.trim() } : {}),
        ...(relabelled ? { label: label.trim() || null } : {}),
        ...(restyled ? { avatar } : {}),
      },
      { onSuccess: onClose },
    );
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Byt namn och utseende">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Namn" htmlFor="rename-bot">
          <TextInput id="rename-bot" autoFocus maxLength={30} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Etikett" htmlFor="rename-bot-label" hint="Kort roll som syns i listan, t.ex. ”Nyhetsbevakning”.">
          <TextInput id="rename-bot-label" maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} />
        </Field>
        <div className="flex flex-col gap-1.5" data-testid="rename-avatar">
          <span className="text-[13.5px] font-medium">Utseende</span>
          <AvatarPicker value={avatar} onChange={setAvatar} name={name} />
        </div>
        <ErrorText error={update.error ? errorMessage(update.error) : null} />
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Avbryt</Button>
          <Button type="submit" variant="primary" disabled={update.isPending || name.trim() === "" || (!renamed && !relabelled && !restyled)}>
            Spara
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
