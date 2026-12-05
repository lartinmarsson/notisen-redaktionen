"use client";

import type { Bot, UpdateBotRequest } from "@redaktionen/shared";
import { useState } from "react";
import { errorMessage } from "@/lib/api";
import { formatUsd } from "@/lib/format";
import { useBotAction, useModels, useUpdateBot } from "@/lib/queries";
import { useShell } from "../shell/shell-context";
import { AvatarPicker } from "../ui/avatar-picker";
import { Button } from "../ui/button";
import { ErrorText, Field, Select, TextArea, TextInput } from "../ui/field";
import { Switch } from "../ui/switch";
import { useToast } from "../ui/toast";
import { useSyncedDraft } from "./use-synced-draft";

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h3 className="text-[11.5px] font-semibold tracking-wide text-text-3 uppercase">{children}</h3>;
}

function priceText(input: number, output: number): string {
  if (input === 0 && output === 0) return "gratis";
  return `${input.toLocaleString("sv-SE")} $ in / ${output.toLocaleString("sv-SE")} $ ut per miljon tokens`;
}

function ProfileForm({ bot }: { bot: Bot }) {
  const update = useUpdateBot(bot.id);
  const [name, setName, nameDirty] = useSyncedDraft(bot.name);
  const [label, setLabel, labelDirty] = useSyncedDraft(bot.label ?? "");
  const [area, setArea, areaDirty] = useSyncedDraft(bot.area ?? "");
  const [instructions, setInstructions, instrDirty] = useSyncedDraft(bot.instructions ?? "");
  const [avatar, setAvatar, avatarDirty] = useSyncedDraft(bot.avatar);
  const [saved, setSaved] = useState(false);
  const dirty = nameDirty || labelDirty || areaDirty || instrDirty || avatarDirty;

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    const body: UpdateBotRequest = {};
    if (nameDirty) body.name = name.trim();
    if (labelDirty) body.label = label.trim() || null;
    if (areaDirty) body.area = area.trim() || null;
    if (instrDirty) body.instructions = instructions.trim() ? instructions : null;
    if (avatarDirty) body.avatar = avatar;
    setSaved(false);
    update.mutate(body, { onSuccess: () => setSaved(true) });
  };

  return (
    <form onSubmit={save} className="flex flex-col gap-4" data-testid="profile-form">
      <Field label="Namn" htmlFor="bot-name">
        <TextInput id="bot-name" maxLength={30} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Etikett" htmlFor="bot-label" hint="Kort roll som syns i listan, t.ex. ”Nyhetsbevakning”.">
        <TextInput id="bot-label" maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} />
      </Field>
      <Field label="Område" htmlFor="bot-area" hint="Vad boten jobbar med. Syns för kollegor.">
        <TextArea id="bot-area" rows={2} maxLength={300} value={area} onChange={(e) => setArea(e.target.value)} />
      </Field>
      <Field label="Instruktioner" htmlFor="bot-instructions" hint="Fritext som boten alltid följer. Bara du ser dem.">
        <TextArea
          id="bot-instructions"
          rows={6}
          maxLength={20000}
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
        />
      </Field>
      <div className="flex flex-col gap-1.5">
        <span className="text-[13px] font-medium">Utseende</span>
        <AvatarPicker value={avatar} onChange={setAvatar} name={name} />
      </div>
      <ErrorText error={update.error ? errorMessage(update.error) : null} />
      <div className="flex items-center gap-3">
        <Button type="submit" variant="primary" disabled={!dirty || update.isPending} data-testid="save-profile">
          Spara ändringar
        </Button>
        {saved && !dirty && (
          <span role="status" className="text-[13px] text-text-3">
            Sparat
          </span>
        )}
      </div>
    </form>
  );
}

function ModelPicker({ bot }: { bot: Bot }) {
  const models = useModels();
  const update = useUpdateBot(bot.id);
  const current = models.data?.find((m) => m.id === bot.modelId);
  return (
    <Field
      label="Modell"
      htmlFor="bot-model"
      hint="Byter du modell behåller boten sitt minne och sin historik."
      error={update.error ? errorMessage(update.error) : models.error ? errorMessage(models.error) : null}
    >
      <Select
        id="bot-model"
        value={bot.modelId ?? ""}
        disabled={update.isPending || !models.data}
        onChange={(e) => e.target.value && update.mutate({ modelId: e.target.value })}
      >
        {!current && <option value="">{bot.modelId ? "Modellen är inte längre tillgänglig" : "Ingen modell vald"}</option>}
        {models.data?.map((m) => (
          <option key={m.id} value={m.id}>
            {m.displayName} – {m.providerName}
          </option>
        ))}
      </Select>
      {current && (
        <p className="text-xs text-text-3">
          {current.providerName} · {priceText(current.inputPricePerMTok, current.outputPricePerMTok)}
        </p>
      )}
    </Field>
  );
}

function BudgetForm({ bot }: { bot: Bot }) {
  const update = useUpdateBot(bot.id);
  const [budget, setBudget, dirty] = useSyncedDraft(bot.dailyBudgetUsd === null ? "" : String(bot.dailyBudgetUsd));
  const [localError, setLocalError] = useState<string | null>(null);
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    const t = budget.trim().replace(",", ".");
    if (t === "") return update.mutate({ dailyBudgetUsd: null });
    const n = Number(t);
    if (!Number.isFinite(n) || n <= 0) return setLocalError("Ange ett belopp större än 0, eller lämna tomt för ingen gräns.");
    update.mutate({ dailyBudgetUsd: n });
  };
  const share = bot.dailyBudgetUsd ? Math.min(1, bot.spentTodayUsd / bot.dailyBudgetUsd) : 0;
  return (
    <form onSubmit={save} className="flex flex-col gap-3">
      <div className="rounded-lg border border-line bg-surface-2 px-3 py-2.5">
        <div className="flex items-baseline justify-between text-[13px]">
          <span className="text-text-2">Kostnad idag</span>
          <span className="tabular font-semibold" data-testid="spent-today">
            {formatUsd(bot.spentTodayUsd)}
            {bot.dailyBudgetUsd !== null && <span className="font-normal text-text-3"> av {formatUsd(bot.dailyBudgetUsd)}</span>}
          </span>
        </div>
        {bot.dailyBudgetUsd !== null && (
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-3" aria-hidden>
            <div className={`h-full rounded-full ${share >= 1 ? "bg-danger" : "bg-accent"}`} style={{ width: `${share * 100}%` }} />
          </div>
        )}
      </div>
      <Field
        label="Dagsbudget (USD)"
        htmlFor="bot-budget"
        hint="När budgeten är nådd startar boten inga fler uppdrag i dag. Tomt = ingen gräns."
        error={localError ?? (update.error ? errorMessage(update.error) : null)}
      >
        <div className="flex gap-2">
          <TextInput id="bot-budget" inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} placeholder="Ingen gräns" />
          <Button type="submit" disabled={!dirty || update.isPending}>
            Spara
          </Button>
        </div>
      </Field>
    </form>
  );
}

export function DetailsTab({ bot }: { bot: Bot }) {
  const shell = useShell();
  const update = useUpdateBot(bot.id);
  const action = useBotAction();
  const toast = useToast();
  const act = (a: "pause" | "resume" | "archive" | "unarchive") =>
    action.mutate({ botId: bot.id, action: a }, { onError: (err) => toast.error(err) });

  return (
    <div className="flex flex-col gap-7">
      <section className="flex flex-col gap-4">
        <SectionTitle>Profil</SectionTitle>
        <ProfileForm bot={bot} />
      </section>
      <section className="flex flex-col gap-4">
        <SectionTitle>Modell och kostnad</SectionTitle>
        <ModelPicker bot={bot} />
        <BudgetForm bot={bot} />
      </section>
      <section className="flex flex-col gap-3">
        <SectionTitle>Notiser</SectionTitle>
        <label className="flex items-center justify-between gap-3 text-[13.5px]" htmlFor="bot-notifications">
          <span>
            Notiser från {bot.name}
            <span className="block text-xs text-text-3">Om du vill få notiser när boten skriver eller behöver dig.</span>
          </span>
          <Switch
            id="bot-notifications"
            label="Notiser"
            checked={bot.notifications}
            disabled={update.isPending}
            onCheckedChange={(v) => update.mutate({ notifications: v }, { onError: (err) => toast.error(err) })}
          />
        </label>
      </section>
      <section className="flex flex-col gap-3">
        <SectionTitle>Drift</SectionTitle>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => act(bot.paused ? "resume" : "pause")} disabled={action.isPending} data-testid="pause-toggle">
            {bot.paused ? "Återuppta" : "Pausa"}
          </Button>
          <Button onClick={() => act(bot.archived ? "unarchive" : "archive")} disabled={action.isPending}>
            {bot.archived ? "Ta fram ur arkivet" : "Arkivera"}
          </Button>
          <Button variant="ghost" className="text-danger hover:text-danger" onClick={() => shell.openDelete(bot)}>
            Radera …
          </Button>
        </div>
        <p className="text-xs text-text-3">
          En pausad bot startar inga uppdrag; ett pågående stoppas. Arkiverade bots syns under ”Arkiverade”.
        </p>
      </section>
    </div>
  );
}
