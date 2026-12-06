"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { setReviewSettings, useReviewSettings } from "@/lib/improvement-queries";
import { useModels } from "@/lib/queries";
import { ErrorText, Select } from "../ui/field";
import { Spinner } from "../ui/spinner";

/**
 * Granskning (L-02): which model gives important answers their independent review. The person's own
 * choice, else the admin's default. The hub refuses a choice it cannot use (400): its words are shown.
 */
export function ReviewSettingsSection() {
  const qc = useQueryClient();
  const settings = useReviewSettings();
  const models = useModels();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (settings.isPending) return <Spinner className="size-4 text-text-3" label="Laddar" />;
  if (settings.error) return <ErrorText error={errorMessage(settings.error)} />;
  const s = settings.data;
  const choose = async (id: string | null) => {
    setBusy(true);
    setError(null);
    try {
      setReviewSettings(qc, (await api.updateReviewSettings(id)).settings);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const defaultLabel = s.defaultReviewModelName ? `Standard (${s.defaultReviewModelName})` : "Välj automatiskt";
  // The chosen model stays listed even when it is no longer offered, so the choice is visible.
  const listed = models.data ?? [];
  const chosenMissing = s.reviewModelId && !listed.some((m) => m.id === s.reviewModelId);
  return (
    <section className="flex flex-col gap-1.5" data-testid="review-settings" aria-labelledby="review-settings-title">
      <h3 id="review-settings-title" className="text-[13.5px] font-semibold">
        Granskning
      </h3>
      <p className="text-[12.5px] text-text-3">Svar du märker Viktigt läses av en modell från en annan tillverkare innan du får dem.</p>
      <label htmlFor="review-model" className="sr-only">
        Modell för oberoende granskning
      </label>
      <Select
        id="review-model"
        className="max-w-md"
        value={s.reviewModelId ?? ""}
        disabled={busy}
        onChange={(e) => void choose(e.target.value || null)}
        data-testid="review-model"
      >
        <option value="">{defaultLabel}</option>
        {chosenMissing && <option value={s.reviewModelId!}>{s.reviewModelName ?? "Okänd modell"}</option>}
        {listed.map((m) => (
          <option key={m.id} value={m.id}>
            {m.displayName} – {m.providerName}
          </option>
        ))}
      </Select>
      {!s.reviewModelId && !s.defaultReviewModelId && (
        <p className="text-xs text-text-3" data-testid="review-auto">
          Väljer den billigaste modellen från en annan tillverkare än den som svarade.
        </p>
      )}
      <ErrorText error={error} />
    </section>
  );
}

/** For admins: the review model for everyone who has not chosen their own. */
export function DefaultReviewModelField({
  value,
  models,
  onChange,
}: {
  value: string | null;
  models: { id: string; displayName: string; providerName: string; enabled: boolean }[];
  onChange: (id: string | null) => void;
}) {
  return (
    <div className="flex max-w-md flex-col gap-1" data-testid="default-review-model-field">
      <label htmlFor="default-review-model" className="text-[13px] font-medium">
        Standardmodell för oberoende granskning
      </label>
      <Select id="default-review-model" value={value ?? ""} onChange={(e) => onChange(e.target.value || null)} data-testid="default-review-model">
        <option value="">Välj automatiskt</option>
        {models
          .filter((m) => m.enabled || m.id === value)
          .map((m) => (
            <option key={m.id} value={m.id}>
              {m.displayName} – {m.providerName}
            </option>
          ))}
      </Select>
      <p className="text-xs text-text-3">Gäller alla som inte valt en egen. Automatiskt: den billigaste modellen från en annan tillverkare än svarets.</p>
    </div>
  );
}
