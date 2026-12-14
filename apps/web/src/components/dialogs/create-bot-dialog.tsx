"use client";

import type { Avatar, AvatarInput } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { upsertBot, useBots } from "@/lib/queries";
import { BotAvatar, nextBotColor } from "../ui/avatar";
import { AvatarPicker } from "../ui/avatar-picker";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { ErrorText, Field, TextInput } from "../ui/field";

/** Like Grok Bot: just a name and an avatar. Everything else is said in the chat or set later. */
export function CreateBotDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const qc = useQueryClient();
  const router = useRouter();
  const [name, setName] = useState("");
  const bots = useBots();
  // A colour none of my bots has yet, so they can be told apart in lists and the week view.
  const freshAvatar = (): Avatar => ({ kind: "initial", initial: "B", color: nextBotColor((bots.data ?? []).filter((b) => !b.archived).map((b) => b.avatar.color)) });
  const [chosen, setChosen] = useState<Avatar>(freshAvatar);
  const [colorTouched, setColorTouched] = useState(false);
  useEffect(() => {
    // The bot list may arrive after the dialog mounted; follow it until the person picks a colour.
    if (open && !colorTouched) setChosen((c) => ({ ...c, color: freshAvatar().color }));
  }, [open, bots.data]);
  // Until the person types their own initial, it follows the name.
  const [initialTouched, setInitialTouched] = useState(false);
  const autoInitial = name.trim().slice(0, 1).toUpperCase() || "B";
  const avatar: Avatar = chosen.kind === "initial" && !initialTouched ? { ...chosen, initial: autoInitial } : chosen;
  const setAvatar = (next: Avatar) => {
    if (next.kind === "initial" && avatar.kind === "initial" && next.initial !== avatar.initial) setInitialTouched(true);
    if (next.color !== avatar.color) setColorTouched(true);
    setChosen(next);
  };
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reset = () => {
    setName("");
    setChosen(freshAvatar());
    setInitialTouched(false);
    setColorTouched(false);
    setError(null);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (trimmed.length < 2) return setError("Namnet måste ha minst 2 tecken.");
    setBusy(true);
    setError(null);
    try {
      // Without a colour the person chose, the hub gives the bot one none of their bots has (the
      // preview shows the app's guess of it); a chosen colour is sent as chosen.
      const sent: AvatarInput = colorTouched ? avatar : avatar.kind === "initial" ? { kind: "initial", initial: avatar.initial } : { kind: "shape", shape: avatar.shape };
      const { bot } = await api.createBot({ name: trimmed, avatar: sent });
      upsertBot(qc, bot);
      void qc.invalidateQueries({ queryKey: ["bots"] });
      onOpenChange(false);
      reset();
      router.push(`/bot/${bot.id}`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o);
        if (!o) reset();
      }}
      title="Ny bot"
      description="Ge boten ett namn och ett utseende. Vad den ska göra berättar du sedan i chatten."
    >
      <form onSubmit={submit} className="flex flex-col gap-5">
        <div className="flex items-center gap-3 rounded-lg bg-surface-2 p-3">
          <BotAvatar avatar={avatar} size={44} />
          <div className="min-w-0">
            <p className="truncate text-[15px] font-semibold">{name.trim() || "Namnlös bot"}</p>
            <p className="text-xs text-text-3">Förhandsvisning</p>
          </div>
        </div>
        <Field label="Namn" htmlFor="create-bot-name">
          <TextInput
            id="create-bot-name"
            autoFocus
            autoComplete="off"
            maxLength={30}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="t.ex. Researchern"
          />
        </Field>
        <div className="flex flex-col gap-1.5">
          <span className="text-[13.5px] font-medium">Utseende</span>
          <AvatarPicker value={avatar} onChange={setAvatar} name={name} />
        </div>
        <ErrorText error={error} />
        <div className="flex justify-end gap-2">
          <Button onClick={() => onOpenChange(false)}>Avbryt</Button>
          <Button type="submit" variant="primary" disabled={busy}>
            Skapa
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
