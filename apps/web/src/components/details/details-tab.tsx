"use client";

import {
  sharedProxyFallback, proxyChatFamily, modelDisplayName,
  type Bot, type Model, type ModelTier, type SelfCheckMode, type UpdateBotRequest,
} from "@redaktionen/shared";
import { useState } from "react";
import { errorMessage } from "@/lib/api";
import { formatUsd } from "@/lib/format";
import { SELF_CHECK_MODE_HINTS, SELF_CHECK_MODE_LABELS, TIER_HINTS, TIER_LABELS, TIER_ORDER } from "@/lib/labels";
import { useModels, useSettings, useUpdateBot } from "@/lib/queries";
import { AvatarPicker } from "../ui/avatar-picker";
import { Button } from "../ui/button";
import { ErrorText, Field, Select, TextArea, TextInput } from "../ui/field";
import { Segmented } from "../ui/segmented";
import { Spinner } from "../ui/spinner";
import { useSyncedDraft } from "./use-synced-draft";

function priceText(input: number, output: number): string {
  if (input === 0 && output === 0) return "inget pris angivet";
  return `${input.toLocaleString("sv-SE")} $ in / ${output.toLocaleString("sv-SE")} $ ut per miljon tokens`;
}

export function ProfileForm({ bot, onDone }: { bot: Bot; onDone?: () => void }) {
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
    update.mutate(body, {
      onSuccess: () => {
        setSaved(true);
        onDone?.();
      },
    });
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
        <span className="text-[13.5px] font-medium">Utseende</span>
        <AvatarPicker value={avatar} onChange={setAvatar} name={name} />
      </div>
      <ErrorText error={update.error ? errorMessage(update.error) : null} />
      <div className="flex items-center gap-3">
        <Button type="submit" variant="primary" disabled={!dirty || update.isPending} data-testid="save-profile">
          Spara ändringar
        </Button>
        {saved && !dirty && (
          <span role="status" className="text-[13.5px] text-text-3">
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
          {modelDisplayName(m)} – {m.providerName}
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

type SharedReserve = { id: string | null; model?: Model; standard?: Model };

/** B-06/B-07: a model and a fallback model per tier. */
function TierRow({ bot, tier, models, update, shared }: {
  bot: Bot; tier: ModelTier; models: ModelList; update: ReturnType<typeof useUpdateBot>; shared?: SharedReserve;
}) {
  const modelId = bot[MODEL_FIELD[tier]];
  const fallbackId = bot[FALLBACK_FIELD[tier]];
  const known = (id: string | null) => id === null || models.some((m) => m.id === id);
  const current = models.find((m) => m.id === modelId);
  const isStandard = tier === "standard";
  const id = isStandard ? "bot-model" : `bot-model-${tier}`;
  // The tier can inherit the primary model as well as a manually selected reserve.
  // The shared reserve only applies to the actual model used on this tier.
  const primary = modelId ? current : models.find(m => m.id === bot.modelId);
  const eligible = sharedProxyFallback(primary, shared?.model, shared?.standard);
  const optOut = isStandard && shared && bot.useDefaultFallback === false;
  let inherited = isStandard ? "Ingen reserv" : "Samma reserv som Standard";
  if (shared && (isStandard || (!bot.standardFallbackModelId && bot.useDefaultFallback !== false))) {
    if (eligible) inherited = "Gemensam · " + modelDisplayName(eligible);
    else if (!isStandard) inherited = "Ingen gemensam reserv för nivån";
    else if (!proxyChatFamily(primary)) inherited = "Följ gemensamt val för GPT och Claude";
    else inherited = shared.id ? "Gemensam · inte tillgänglig" : "Gemensam · ingen vald";
  }
  const chooseFallback = (value: string) => {
    if (!isStandard) return update.mutate({ [FALLBACK_FIELD[tier]]: value || null });
    const none = value === "none" || (!value && !shared);
    update.mutate({ standardFallbackModelId: none ? null : value || null, useDefaultFallback: !none });
  };
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-line p-3" data-testid="tier-row" data-tier={tier}>
      <div>
        <p className="text-[14px] font-semibold">{TIER_LABELS[tier]}</p>
        <p className="text-[13px] text-text-3">{TIER_HINTS[tier]}</p>
      </div>
      <div className="grid gap-2">
        <label className="flex flex-col gap-1 text-[13px] text-text-2" htmlFor={id}>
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
        <label className="flex flex-col gap-1 text-[13px] text-text-2" htmlFor={`${id}-fallback`}>
          Reservmodell
          <Select
            id={`${id}-fallback`}
            value={fallbackId ?? (optOut ? "none" : "")}
            disabled={update.isPending}
            onChange={(e) => chooseFallback(e.target.value)}
            data-testid="tier-fallback"
          >
            <option value="">{inherited}</option>
            {isStandard && shared && <option value="none">Ingen reserv</option>}
            {!known(fallbackId) && <option disabled value={fallbackId ?? ""}>Modellen är inte längre tillgänglig</option>}
            <ModelOptions models={models} />
          </Select>
        </label>
        {isStandard && shared && !fallbackId && !optOut && !eligible && (
          <p className="text-xs text-text-3">
            {!shared.id
              ? "En administratör kan välja en gemensam reserv under Inställningar → Admin."
              : "Gemensam reserv kräver en aktiv modell från den andra modellfamiljen på samma CLIProxy-anslutning."}
          </p>
        )}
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
      <span className="text-[13.5px] font-medium">Lås</span>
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
            : "Boten använder den låsta modellen. Ta bort modellåset för att tillåta en reservmodell."}
      </p>
    </div>
  );
}

/** L-01: self-check before delivery. */
function SelfCheckPicker({ bot, update }: { bot: Bot; update: ReturnType<typeof useUpdateBot> }) {
  return (
    <div className="flex flex-col gap-2" data-testid="self-check" data-mode={bot.selfCheck}>
      <span className="text-[13.5px] font-medium">Självgranskning</span>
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

export function ModelSettings({ bot }: { bot: Bot }) {
  const models = useModels();
  const settings = useSettings();
  const update = useUpdateBot(bot.id);
  if (models.isPending) return <Spinner className="size-4 text-text-3" label="Laddar modeller" />;
  if (models.error)
    return (
      <p role="alert" className="text-sm text-danger">
        {errorMessage(models.error)}
      </p>
    );
  const defaultId = settings.data?.defaultFallbackModelId;
  const hasProxy = [bot.modelId, bot.lightModelId, bot.heavyModelId].some(id => proxyChatFamily(models.data.find(m => m.id === id)));
  const shared = hasProxy && !bot.lockedModelId && defaultId !== undefined
    ? { id: defaultId, model: models.data.find(m => m.id === defaultId), standard: models.data.find(m => m.id === settings.data?.defaultModelId) }
    : undefined;
  return (
    <div className="flex flex-col gap-4" data-testid="model-settings">
      <p className="text-[13px] text-text-3">Reservmodellen tar över om nivåns modell inte svarar.</p>
      {TIER_ORDER.map((t) => (
        <TierRow key={t} bot={bot} tier={t} models={models.data} update={update} shared={shared} />
      ))}
      <LockPicker bot={bot} models={models.data} update={update} />
      <SelfCheckPicker bot={bot} update={update} />
      <ErrorText error={update.error ? errorMessage(update.error) : null} />
    </div>
  );
}

export function BudgetForm({ bot }: { bot: Bot }) {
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
        <div className="flex items-baseline justify-between text-[13.5px]">
          <span className="text-text-2">Kostnad idag</span>
          <span className="tabular font-semibold" data-testid="spent-today">
            {formatUsd(bot.spentTodayUsd)}
            {bot.dailyBudgetUsd !== null && <span className="font-normal text-text-3"> av {formatUsd(bot.dailyBudgetUsd)}</span>}
          </span>
        </div>
        {bot.dailyBudgetUsd !== null && (
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-3" aria-hidden>
            <div className={`h-full rounded-full ${share >= 1 ? "bg-danger" : "bg-text-3"}`} style={{ width: `${share * 100}%` }} />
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
