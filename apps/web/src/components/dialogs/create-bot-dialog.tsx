"use client";

import { BotCompetencySchema, type Avatar, type AvatarInput, type BotCompetency } from "@redaktionen/shared";
import { PencilLine } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { upsertBot, useBots } from "@/lib/queries";
import { BotAvatar, nextBotColor } from "../ui/avatar";
import { AvatarPicker } from "../ui/avatar-picker";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { ErrorText, Field, TextArea, TextInput } from "../ui/field";
import { botTemplates, CompetencyPicker } from "../bot-competencies";

type TemplateId = "custom" | BotCompetency;
type Draft = { name: string; area: string; instructions: string; competencies: BotCompetency[] };
const templates = { custom: { name: "Egen bot", icon: PencilLine }, ...botTemplates };
const options: TemplateId[] = ["custom", ...BotCompetencySchema.options];
const empty: Draft = { name: "", area: "", instructions: "", competencies: [] };

export function CreateBotDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const qc = useQueryClient();
  const router = useRouter();
  const bots = useBots();
  const [template, setTemplate] = useState<TemplateId>("custom");
  const [drafts, setDrafts] = useState<Partial<Record<TemplateId, Draft>>>({});
  const draft = drafts[template] ?? empty;
  const { name, area, instructions, competencies } = draft;
  const withoutApps = template !== "custom" || competencies.length > 0;
  const edit = (values: Partial<Draft>) => {
    setDrafts((prev) => ({ ...prev, [template]: { ...(prev[template] ?? empty), ...values } }));
    setError(null);
  };
  const choose = (id: TemplateId) => {
    if (id !== "custom" && !drafts[id]) {
      const preset = botTemplates[id];
      const existing = new Set((bots.data ?? []).map((b) => b.name.toLowerCase()));
      let candidate: string = preset.name;
      for (let n = 2; existing.has(candidate.toLowerCase()); n++) candidate = preset.name + " " + n;
      const initial: Draft = { name: candidate, instructions: preset.instructions, area: preset.area, competencies: [id] };
      setDrafts((prev) => ({ ...prev, [id]: initial }));
    }
    setTemplate(id);
    setError(null);
  };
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

  const close = () => {
    onOpenChange(false);
    setTemplate("custom");
    setDrafts({});
    setChosen(freshAvatar());
    setInitialTouched(false);
    setColorTouched(false);
    setError(null);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const trimmed = name.trim();
    if (trimmed.length < 2) return setError("Namnet måste ha minst 2 tecken.");
    setBusy(true);
    setError(null);
    try {
      // Without a colour the person chose, the hub gives the bot one none of their bots has (the
      // preview shows the app's guess of it); a chosen colour is sent as chosen.
      const sent: AvatarInput = colorTouched ? avatar : avatar.kind === "initial" ? { kind: "initial", initial: avatar.initial } : { kind: "shape", shape: avatar.shape };
      const { bot } = await api.createBot({
        name: trimmed, avatar: sent,
        area: area.trim() || undefined,
        instructions: instructions.trim() || undefined,
        ...(withoutApps ? { competencies, startWithoutApps: true } : {}),
      });
      upsertBot(qc, bot);
      void qc.invalidateQueries({ queryKey: ["bots"] });
      close();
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
      onOpenChange={(o) => { if (!o && !busy) close(); }}
      title="Ny bot"
      width="max-w-[740px]"
      description="Börja med en egen bot eller välj en mall och anpassa den."
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        <fieldset disabled={busy} className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-3">
          <legend className="sr-only">Välj mall</legend>
          {options.map((id) => {
            const { name: title, icon: Icon } = templates[id];
            return (
              <label key={id} className="group relative cursor-pointer">
                <input className="peer absolute inset-0 size-full cursor-pointer opacity-0" type="radio" name="bot-template" value={id}
                  checked={id === template} onChange={() => choose(id)} aria-label={title} />
                <span className="flex h-full min-h-11 items-center gap-2 rounded-xl border border-line px-2 py-2 text-[13px] leading-4 font-medium group-hover:bg-surface-2 peer-checked:border-accent peer-checked:bg-accent/10 peer-checked:text-accent-text peer-focus-visible:ring-2 peer-focus-visible:ring-accent sm:px-3">
                  <Icon className="size-4 shrink-0 max-[375px]:hidden" aria-hidden /><span className="min-w-0 [overflow-wrap:anywhere]">{title}</span>
                </span>
              </label>
            );
          })}
        </fieldset>
        <div className="grid min-w-0 items-start gap-4 sm:grid-cols-2 sm:gap-6">
          <div className="flex min-w-0 flex-col gap-3">
            <div className="flex items-end gap-3">
              <BotAvatar avatar={avatar} size={38} />
              <div className="min-w-0 flex-1">
                <Field label="Namn" htmlFor="create-bot-name">
                  <TextInput id="create-bot-name" autoComplete="off" maxLength={30} disabled={busy}
                    value={name} onChange={(e) => edit({ name: e.target.value })} placeholder="t.ex. Researchern" />
                </Field>
              </div>
            </div>
            <Field label="Område" htmlFor="create-bot-area">
              <TextInput id="create-bot-area" maxLength={300} disabled={busy} value={area}
                onChange={(e) => edit({ area: e.target.value })} placeholder="Valfritt · syns för teamet" />
            </Field>
            <Field label="Uppdrag" htmlFor="create-bot-instructions">
              <TextArea id="create-bot-instructions" rows={6} className="max-sm:h-28" maxLength={20000} disabled={busy}
                value={instructions} onChange={(e) => edit({ instructions: e.target.value })}
                placeholder="Beskriv hur boten ska arbeta eller berätta det senare i chatten." />
            </Field>
          </div>
          <div className="min-w-0">
            <CompetencyPicker value={competencies} onChange={(selected) => edit({ competencies: selected })} disabled={busy} />
            <p className="mt-2 text-xs leading-4 text-text-2">Välj en eller flera. Du kan ändra dem senare under Automatik → Genomsökning.</p>
          </div>
        </div>
        <fieldset className="flex min-w-0 flex-col gap-2 border-t border-line pt-3" disabled={busy}>
          <legend className="sr-only">Utseende</legend>
          <AvatarPicker value={avatar} onChange={setAvatar} name={name} compact />
        </fieldset>
        <div className="sticky -bottom-5 -mx-1 flex flex-col gap-2 border-t border-line bg-surface px-1 py-3">
          <ErrorText error={error} />
          <div className="grid grid-cols-2 items-center gap-2 sm:grid-cols-[1fr_auto_auto]">
            <p role="status" className="col-span-2 text-xs leading-4 text-text-2 sm:col-span-1">
              {withoutApps ? "Startar utan appar och schema." : "Startar utan schema. Appåtkomst följer teamets inställningar."}
              {competencies.includes("inbox") && " För mejltips behövs läsåtkomst till inkorgen."}
              {competencies.includes("monitor") && " Välj källor under Automatik → Genomsökning."}
            </p>
            <Button disabled={busy} onClick={close}>Avbryt</Button>
            <Button type="submit" variant="primary" disabled={busy}>{busy ? "Skapar …" : "Skapa"}</Button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}
