"use client";

import { BotCompetencySchema, type Avatar, type AvatarInput, type BotCompetency } from "@redaktionen/shared";
import { ChevronDown, Minus, PencilLine, Plus } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { upsertBot, useBots } from "@/lib/queries";
import { BotAvatar, nextBotColor } from "../ui/avatar";
import { AvatarPicker } from "../ui/avatar-picker";
import { templateAvatar } from "../ui/profession-face";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { ErrorText, Field, TextArea, TextInput } from "../ui/field";
import { botTemplates, CompetencyPicker } from "../bot-competencies";

type TemplateId = "custom" | BotCompetency;
type Draft = {
  name: string;
  area: string;
  instructions: string;
  competencies: BotCompetency[];
  avatar?: Avatar;
  colorTouched?: boolean;
  initialTouched?: boolean;
};
const empty: Draft = { name: "", area: "", instructions: "", competencies: [] };

export function CreateBotDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const qc = useQueryClient();
  const router = useRouter();
  const bots = useBots();
  const [template, setTemplate] = useState<TemplateId>("custom");
  const [showTemplates, setShowTemplates] = useState(false);
  const [showSkills, setShowSkills] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const [drafts, setDrafts] = useState<Partial<Record<TemplateId, Draft>>>({});
  const draft = drafts[template] ?? empty;
  const { name, area, instructions, competencies } = draft;
  const custom = template === "custom";
  const skillsOpen = !custom || showSkills;
  const withoutApps = !custom || competencies.length > 0;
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
      const initial: Draft = {
        name: candidate, instructions: preset.instructions, area: preset.area, competencies: [id],
        avatar: templateAvatar(id), colorTouched: true,
      };
      setDrafts((prev) => ({ ...prev, [id]: initial }));
    }
    setShowTemplates(false);
    if (id !== "custom") toggle.current?.focus({ preventScroll: true });
    setTemplate(id);
    setError(null);
  };
  // Each draft keeps its look across template switches. Follow the bot list until a colour is chosen.
  const chosen = draft.avatar ?? { kind: "initial", initial: "B", color: "" };
  const color = draft.colorTouched ? chosen.color : nextBotColor((bots.data ?? []).filter((b) => !b.archived).map((b) => b.avatar.color));
  const avatar: Avatar = chosen.kind === "initial" && !draft.initialTouched
    ? { kind: "initial", initial: name.trim().slice(0, 1).toUpperCase() || "B", color }
    : { ...chosen, color };
  const setAvatar = (next: Avatar) => edit({
    avatar: next,
    colorTouched: draft.colorTouched || next.color !== avatar.color || (next.kind === "shape" && !!next.accessory),
    initialTouched: next.kind === "initial" && avatar.kind === "initial" && (draft.initialTouched || next.initial !== avatar.initial),
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const close = () => {
    onOpenChange(false);
    setTemplate("custom");
    setDrafts({});
    setShowTemplates(false);
    setShowSkills(false);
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
      const sent: AvatarInput = draft.colorTouched ? avatar : { ...avatar, color: undefined };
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
      description={<span className="max-sm:sr-only">Skapa en egen bot eller välj en färdig mall under Urval.</span>}
    >
      <form onSubmit={submit} className="flex flex-col gap-3">
        <fieldset disabled={busy} className="flex min-w-0 flex-col gap-2">
          <legend className="sr-only">Välj mall</legend>
          <div className="flex items-stretch gap-2 text-[13.5px] font-medium">
            <label className="group relative shrink-0 cursor-pointer">
              <input className="peer absolute inset-0 size-full cursor-pointer opacity-0" type="radio" name="bot-type"
                checked={custom} onChange={() => choose("custom")} onClick={() => setShowTemplates(false)} aria-label="Egen bot" />
              <span className="pointer-events-none flex h-full min-h-11 items-center gap-2 rounded-xl border border-line px-3 group-hover:bg-surface-2 peer-checked:border-accent peer-checked:bg-accent/10 peer-checked:text-accent-text peer-focus-visible:ring-2 peer-focus-visible:ring-accent">
                <PencilLine className="size-4 max-[375px]:hidden" aria-hidden />Egen bot
              </span>
            </label>
            <button type="button" ref={toggle} aria-label="Urval" aria-describedby={custom ? undefined : "chosen-template"} aria-expanded={showTemplates} aria-controls="bot-presets"
              onClick={() => setShowTemplates((v) => !v)}
              className={`inline-flex min-h-11 min-w-0 items-center justify-center gap-2 rounded-xl border px-3 focus-visible:ring-2 focus-visible:ring-accent ${custom && !showTemplates ? "border-line hover:bg-surface-2" : "border-accent bg-accent/10 text-accent-text"}`}>
              {custom ? "Urval" : (
                <>
                  <BotAvatar avatar={avatar} size={26} className="max-[380px]:hidden" />
                  <span id="chosen-template" className="min-w-0 leading-4 [overflow-wrap:anywhere]">{botTemplates[template].name}</span>
                </>
              )}
              {showTemplates ? <Minus className="size-4 shrink-0" aria-hidden /> : <Plus className="size-4 shrink-0" aria-hidden />}
            </button>
          </div>
          <div id="bot-presets" hidden={!showTemplates}>
            {showTemplates && (
              <div className="grid gap-1 rounded-xl border border-line bg-surface-2 p-1.5 sm:grid-cols-2">
                {BotCompetencySchema.options.map((id) => {
                  const { name: title, hint } = botTemplates[id];
                  return (
                    <label key={id} className="group relative cursor-pointer">
                      <input className="peer absolute inset-0 size-full cursor-pointer opacity-0" type="radio" name="bot-template"
                        checked={id === template} onChange={() => choose(id)} aria-label={title}
                        onClick={() => { if (id === template) choose(id); }} />
                      <span className="pointer-events-none flex h-full items-center gap-2.5 rounded-lg px-2 py-1.5 group-hover:bg-surface peer-checked:bg-accent/10 peer-focus-visible:ring-2 peer-focus-visible:ring-accent">
                        <BotAvatar avatar={drafts[id]?.avatar ?? templateAvatar(id)} size={32} />
                        <span className="min-w-0">
                          <span className="block text-[13px] font-medium">{title}</span>
                          <span className="block text-xs leading-4 text-text-2">{hint}</span>
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        </fieldset>
        <div className={skillsOpen ? "grid min-w-0 items-start gap-3 sm:grid-cols-2 sm:gap-6" : "grid min-w-0 gap-1"}>
          <div className={skillsOpen ? "flex min-w-0 flex-col gap-3" : "grid min-w-0 gap-3 sm:grid-cols-2 sm:gap-x-6"}>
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
            <div className="sm:col-span-2">
              <Field label="Uppdrag" htmlFor="create-bot-instructions">
                <TextArea id="create-bot-instructions" rows={skillsOpen ? 6 : 2} className={skillsOpen ? "max-sm:h-28" : "max-sm:h-20"} maxLength={20000} disabled={busy}
                  value={instructions} onChange={(e) => edit({ instructions: e.target.value })}
                  placeholder="Beskriv uppdraget här eller senare i chatten." />
              </Field>
            </div>
          </div>
          <div className="min-w-0">
            {custom && (
              <button type="button" disabled={busy} aria-label="Kompetenser" aria-expanded={skillsOpen} aria-controls="bot-skills"
                onClick={() => setShowSkills((v) => !v)}
                className="inline-flex min-h-10 items-center gap-2 rounded-lg text-[13.5px] font-medium text-text-2 hover:text-text focus-visible:ring-2 focus-visible:ring-accent">
                Kompetenser
                <span className="text-xs font-normal text-text-3">{competencies.length || "Valfritt"}</span>
                <ChevronDown className={`size-4 ${skillsOpen ? "rotate-180" : ""}`} aria-hidden />
              </button>
            )}
            <div id="bot-skills" hidden={!skillsOpen}>
              {skillsOpen && (
                <CompetencyPicker value={competencies} onChange={(selected) => edit({ competencies: selected })} disabled={busy} hideLegend={custom} />
              )}
            </div>
          </div>
        </div>
        <fieldset className="flex min-w-0 flex-col gap-2 border-t border-line pt-2" disabled={busy}>
          <legend className="sr-only">Utseende</legend>
          <AvatarPicker value={avatar} onChange={setAvatar} name={name} compact />
        </fieldset>
        <div className="-mx-1 flex flex-col gap-2 border-t border-line bg-surface px-1 pt-3">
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
