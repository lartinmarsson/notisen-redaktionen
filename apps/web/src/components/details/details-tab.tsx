"use client";

import type { Bot, ModelTier, SelfCheckMode, UpdateBotRequest } from "@redaktionen/shared";
import { useState } from "react";
import { errorMessage } from "@/lib/api";
import { formatUsd } from "@/lib/format";
import { SELF_CHECK_MODE_HINTS, SELF_CHECK_MODE_LABELS, TIER_HINTS, TIER_LABELS, TIER_ORDER } from "@/lib/labels";
import { useBotAction, useModels, useUpdateBot } from "@/lib/queries";
import { useShell } from "../shell/shell-context";
import { AvatarPicker } from "../ui/avatar-picker";
import { Button } from "../ui/button";
import { ErrorText, Field, Select, TextArea, TextInput } from "../ui/field";
import { Segmented } from "../ui/segmented";
import { Spinner } from "../ui/spinner";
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

type ModelList = NonNullable<ReturnType<typeof useModels>["data"]>;

function ModelOptions({ models }: { models: ModelList }) {
  return (
    <>
      {models.map((m) => (
        <option key={m.id} value={m.id}>
          {m.displayName} – {m.providerName}
        </option>
      ))}
    </>
  );
}

const MODEL_FIELD: Record<ModelTier, "lightModelId" | "modelId" | "heavyModelId"> = {
  light: "lightModelId",
  standard: "modelId",
  heavy: "heavyModelId",
};
const FALLBACK_FIELD: Record<ModelTier, "lightFallbackModelId" | "standardFallbackModelId" | "heavyFallbackModelId"> = {
  light: "lightFallbackModelId",
  standard: "standardFallbackModelId",
  heavy: "heavyFallbackModelId",
};

/** B-06/B-07: a model and a fallback model per tier. */
function TierRow({ bot, tier, models, update }: { bot: Bot; tier: ModelTier; models: ModelList; update: ReturnType<typeof useUpdateBot> }) {
  const modelId = bot[MODEL_FIELD[tier]];
  const fallbackId = bot[FALLBACK_FIELD[tier]];
  const known = (id: string | null) => id === null || models.some((m) => m.id === id);
  const current = models.find((m) => m.id === modelId);
  const isStandard = tier === "standard";
  const id = isStandard ? "bot-model" : `bot-model-${tier}`;
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-line p-3" data-testid="tier-row" data-tier={tier}>
      <div>
        <p className="text-[13.5px] font-semibold">{TIER_LABELS[tier]}</p>
        <p className="text-[12.5px] text-text-3">{TIER_HINTS[tier]}</p>
      </div>
      <div className="grid gap-2">
        <label className="flex flex-col gap-1 text-[12.5px] text-text-2" htmlFor={id}>
          Modell
          <Select
            id={id}
            value={modelId ?? ""}
            disabled={update.isPending}
            onChange={(e) => {
              const v = e.target.value || null;
              if (isStandard) {
                if (v) update.mutate({ modelId: v });
              } else update.mutate({ [MODEL_FIELD[tier]]: v });
            }}
            data-testid="tier-model"
          >
            {isStandard ? (
              !current && <option value="">{modelId ? "Modellen är inte längre tillgänglig" : "Ingen modell vald"}</option>
            ) : (
              <option value="">Samma som Standard</option>
            )}
            {!isStandard && !known(modelId) && <option value={modelId ?? ""}>Modellen är inte längre tillgänglig</option>}
            <ModelOptions models={models} />
          </Select>
        </label>
        <label className="flex flex-col gap-1 text-[12.5px] text-text-2" htmlFor={`${id}-fallback`}>
          Reservmodell
          <Select
            id={`${id}-fallback`}
            value={fallbackId ?? ""}
            disabled={update.isPending}
            onChange={(e) => update.mutate({ [FALLBACK_FIELD[tier]]: e.target.value || null })}
            data-testid="tier-fallback"
          >
            <option value="">{isStandard ? "Ingen reserv" : "Samma reserv som Standard"}</option>
            {!known(fallbackId) && <option value={fallbackId ?? ""}>Modellen är inte längre tillgänglig</option>}
            <ModelOptions models={models} />
          </Select>
        </label>
      </div>
      {current && (
        <p className="text-xs text-text-3">
          {current.providerName} · {priceText(current.inputPricePerMTok, current.outputPricePerMTok)}
        </p>
      )}
    </div>
  );
}

type LockKind = "none" | "tier" | "model";

/** B-08: lock every task of the bot on one tier or one model. */
function LockPicker({ bot, models, update }: { bot: Bot; models: ModelList; update: ReturnType<typeof useUpdateBot> }) {
  const kind: LockKind = bot.lockedModelId ? "model" : bot.lockedTier ? "tier" : "none";
  const setKind = (k: LockKind) => {
    if (k === "none") update.mutate({ lockedTier: null, lockedModelId: null });
    else if (k === "tier") update.mutate({ lockedModelId: null, lockedTier: "standard" });
    else {
      const first = bot.modelId ?? models[0]?.id;
      if (first) update.mutate({ lockedTier: null, lockedModelId: first });
    }
  };
  return (
    <div className="flex flex-col gap-2" data-testid="tier-lock" data-lock={kind}>
      <span className="text-[13px] font-medium">Lås</span>
      <Segmented<LockKind>
        label="Lås"
        value={kind}
        disabled={update.isPending}
        onChange={setKind}
        testId="tier-lock-kind"
        options={[
          { value: "none", label: "Välj själv" },
          { value: "tier", label: "Låst nivå" },
          { value: "model", label: "Låst modell" },
        ]}
      />
      {kind === "tier" && (
        <Select
          aria-label="Låst nivå"
          value={bot.lockedTier ?? "standard"}
          disabled={update.isPending}
          onChange={(e) => update.mutate({ lockedTier: e.target.value as ModelTier })}
          data-testid="tier-lock-tier"
        >
          {TIER_ORDER.map((t) => (
            <option key={t} value={t}>
              {TIER_LABELS[t]}
            </option>
          ))}
        </Select>
      )}
      {kind === "model" && (
        <Select
          aria-label="Låst modell"
          value={bot.lockedModelId ?? ""}
          disabled={update.isPending}
          onChange={(e) => e.target.value && update.mutate({ lockedModelId: e.target.value })}
          data-testid="tier-lock-model"
        >
          <ModelOptions models={models} />
        </Select>
      )}
      <p className="text-xs text-text-3">
        {kind === "none"
          ? "Boten väljer nivå efter uppgiften: Lätt för enkla frågor, Tung för svåra. Du kan välja nivå för ett enskilt meddelande."
          : kind === "tier"
            ? "Alla uppgifter körs på den här nivån, utom när du väljer en annan för ett enskilt meddelande eller en rutin."
            : "Alla uppgifter körs på den här modellen, oavsett nivå. Reservmodellen för Standard används om den inte svarar."}
      </p>
    </div>
  );
}

/** L-01: self-check before delivery. */
function SelfCheckPicker({ bot, update }: { bot: Bot; update: ReturnType<typeof useUpdateBot> }) {
  return (
    <div className="flex flex-col gap-2" data-testid="self-check" data-mode={bot.selfCheck}>
      <span className="text-[13px] font-medium">Självgranskning</span>
      <Segmented<SelfCheckMode>
        label="Självgranskning"
        value={bot.selfCheck}
        disabled={update.isPending}
        onChange={(v) => update.mutate({ selfCheck: v })}
        testId="self-check-mode"
        options={(Object.keys(SELF_CHECK_MODE_LABELS) as SelfCheckMode[]).map((m) => ({ value: m, label: SELF_CHECK_MODE_LABELS[m] }))}
      />
      <p className="text-xs text-text-3">
        Boten läser igenom sitt svar mot uppgiften och rättar det innan det levereras. {SELF_CHECK_MODE_HINTS[bot.selfCheck]}
      </p>
    </div>
  );
}

function ModelSettings({ bot }: { bot: Bot }) {
  const models = useModels();
  const update = useUpdateBot(bot.id);
  if (models.isPending) return <Spinner className="size-4 text-text-3" label="Laddar modeller" />;
  if (models.error)
    return (
      <p role="alert" className="text-sm text-danger">
        {errorMessage(models.error)}
      </p>
    );
  return (
    <div className="flex flex-col gap-4" data-testid="model-settings">
      <p className="text-[13px] text-text-2">
        Tre nivåer med var sin modell. Reservmodellen tar över om nivåns modell inte svarar. Byter du modell behåller boten sitt minne och sin historik.
      </p>
      {TIER_ORDER.map((t) => (
        <TierRow key={t} bot={bot} tier={t} models={models.data} update={update} />
      ))}
      <LockPicker bot={bot} models={models.data} update={update} />
      <SelfCheckPicker bot={bot} update={update} />
      <ErrorText error={update.error ? errorMessage(update.error) : null} />
    </div>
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
        <ModelSettings bot={bot} />
        <BudgetForm bot={bot} />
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
