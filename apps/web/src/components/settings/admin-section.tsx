"use client";

import { proxyChatFamily, isCliProxy, modelDisplayName, type Settings, type SettingsResponse } from "@redaktionen/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { OctagonAlert } from "lucide-react";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { qk, useSettings } from "@/lib/queries";
import { Button } from "../ui/button";
import { ErrorText, Field, Select, TextInput } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { useSyncedDraft } from "../details/use-synced-draft";
import { BlockedDomainsAdmin } from "./blocked-domains-admin";
import { ProvidersAdmin } from "./providers-admin";
import { ModelStatus } from "./model-status";
import { SlackWorkspaceAdmin } from "./slack-workspace-admin";
import { DefaultReviewModelField } from "./review-settings";
import { ToolWishesAdmin } from "./tool-wishes-admin";

function setSettingsCache(qc: ReturnType<typeof useQueryClient>, response: SettingsResponse) {
  qc.setQueryData(qk.admin.settings, response);
  qc.setQueryData(qk.settings, response);
}

function EmergencyStop({ active }: { active: boolean }) {
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const flip = async (next: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.admin.emergencyStop(next);
      setSettingsCache(qc, res);
      setConfirming(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className={`rounded-xl border p-4 ${active ? "border-danger/50 bg-danger-soft" : "border-line"}`}
      aria-labelledby="estop-title"
      data-testid="emergency-stop"
    >
      <div className="flex items-start gap-3">
        <OctagonAlert className={`mt-0.5 size-5 shrink-0 ${active ? "text-danger" : "text-text-2"}`} aria-hidden />
        <div className="flex-1">
          <h3 id="estop-title" className="text-[14.5px] font-semibold">
            Nödstopp {active ? "är aktivt" : ""}
          </h3>
          <p className="mt-0.5 text-[13.5px] text-text-2">
            {active
              ? "Alla uppdrag är stoppade och inga nya startar. Alla ser en banner om det."
              : "Stoppar alla pågående och väntande uppdrag för alla användare direkt, och hindrar nya tills du stänger av det."}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {active ? (
              <Button variant="primary" onClick={() => void flip(false)} disabled={busy} data-testid="estop-deactivate">
                Stäng av nödstoppet
              </Button>
            ) : confirming ? (
              <>
                <span className="text-[13.5px] font-medium">Stoppa allt nu?</span>
                <Button variant="danger" onClick={() => void flip(true)} disabled={busy} data-testid="estop-confirm">
                  Ja, aktivera nödstopp
                </Button>
                <Button onClick={() => setConfirming(false)}>Avbryt</Button>
              </>
            ) : (
              <Button variant="danger" size="lg" onClick={() => setConfirming(true)} data-testid="estop-activate">
                <OctagonAlert className="size-4" aria-hidden />
                Aktivera nödstopp
              </Button>
            )}
          </div>
          {error && <div className="mt-2"><ErrorText error={error} /></div>}
        </div>
      </div>
    </section>
  );
}

function GeneralAdmin({ settings }: { settings: Settings }) {
  const qc = useQueryClient();
  const models = useQuery({ queryKey: qk.admin.models, queryFn: api.admin.models });
  const providers = useQuery({ queryKey: qk.admin.providers, queryFn: api.admin.providers });
  // Image models make pictures (create_image); they are never a bot's model or a reviewer.
  const chatModels = (models.data?.models ?? []).filter((m) => m.purpose === "chat");
  const imageModels = (models.data?.models ?? []).filter((m) => m.purpose === "image");
  const activeProxies = new Set(providers.data?.providers
    .filter(p => p.enabled && p.kind === "openai-compatible" && isCliProxy(p.name))
    .map(p => p.id));
  const backups = chatModels.filter(m => activeProxies.has(m.providerId) && proxyChatFamily(m));
  const fallbackId = settings.defaultFallbackModelId;
  const unavailable = !backups.some(m => m.id === fallbackId);
  const loading = models.isPending || providers.isPending;
  const [cap, setCap, capDirty] = useSyncedDraft(String(settings.botCapPerUser));
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [savingFallback, setSavingFallback] = useState(false);

  const save = async (body: Parameters<typeof api.admin.updateSettings>[0]) => {
    setError(null);
    setSaved(false);
    if ("defaultFallbackModelId" in body) setSavingFallback(true);
    try {
      const res = await api.admin.updateSettings(body);
      setSettingsCache(qc, res);
      setSaved(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      if ("defaultFallbackModelId" in body) setSavingFallback(false);
    }
  };

  return (
    <section className="flex flex-col gap-4">
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const n = Number(cap);
          if (!Number.isInteger(n) || n < 1 || n > 1000) return setError("Taket måste vara ett heltal mellan 1 och 1000.");
          void save({ botCapPerUser: n });
        }}
      >
        <div className="w-48">
          <Field label="Max antal bots per person" htmlFor="bot-cap">
            <TextInput id="bot-cap" inputMode="numeric" value={cap} onChange={(e) => setCap(e.target.value)} />
          </Field>
        </div>
        <Button type="submit" disabled={!capDirty}>
          Spara
        </Button>
      </form>
      <div className="max-w-md">
        <Field label="Standardmodell för nya bots" htmlFor="default-model">
          <Select
            id="default-model"
            value={settings.defaultModelId ?? ""}
            onChange={(e) => void save({ defaultModelId: e.target.value || null })}
          >
            <option value="">Ingen (demomodellen används)</option>
            {chatModels
              .filter((m) => m.enabled)
              .map((m) => (
                <option key={m.id} value={m.id}>
                  {modelDisplayName(m)} – {m.providerName}
                </option>
              ))}
          </Select>
        </Field>
      </div>
      <div className="max-w-md">
        <Field label="Gemensam reserv för GPT och Claude" htmlFor="default-fallback-model"
          hint="Välj GPT som reserv för Claude eller tvärtom. Med båda som standard och reserv på samma CLIProxy kan de ersätta varandra. Egna reservval och modellås gäller först.">
          <Select id="default-fallback-model" data-testid="default-fallback-model"
            value={fallbackId ?? ""} disabled={loading || savingFallback}
            onChange={(e) => void save({ defaultFallbackModelId: e.target.value || null })}>
            <option value="">Ingen reserv</option>
            {fallbackId && unavailable && <option value={fallbackId} disabled>
              {loading ? "Hämtar modeller …" : "Den valda reservmodellen är inte tillgänglig"}
            </option>}
            {backups.map(m => (
              <option key={m.id} value={m.id}>{modelDisplayName(m)} – {m.providerName}</option>
            ))}
          </Select>
        </Field>
        {!loading && !backups.length && !models.error && !providers.error && (
          <p className="mt-1.5 text-xs text-text-2">
            {activeProxies.size ? "Hämta modeller under Modelleverantörer → CLIProxy och aktivera GPT eller Claude."
              : "Lägg till eller aktivera CLIProxy under Modelleverantörer och hämta modeller."}
          </p>
        )}
        <ModelStatus models={chatModels} />
      </div>
      <DefaultReviewModelField value={settings.defaultReviewModelId} models={chatModels} onChange={(id) => void save({ defaultReviewModelId: id })} />
      <div className="flex max-w-md flex-col gap-1" data-testid="image-model-field">
        <label htmlFor="image-model" className="text-[13.5px] font-medium">
          Bildmodell
        </label>
        <Select
          id="image-model"
          value={settings.imageModelId ?? ""}
          onChange={(e) => void save({ imageModelId: e.target.value || null })}
          data-testid="image-model"
        >
          <option value="">Ingen (bots kan inte skapa bilder)</option>
          {imageModels
            .filter((m) => m.enabled || m.id === settings.imageModelId)
            .map((m) => (
              <option key={m.id} value={m.id}>
                {m.displayName} – {m.providerName}
              </option>
            ))}
        </Select>
        <p className="text-xs text-text-3">
          {imageModels.length
            ? "Med en bildmodell vald får alla bots verktyget Skapa bild. Bilderna sparas i ägarens arbetsyta."
            : "Ingen modell är märkt som bildmodell. Märk en under Modelleverantörer → Avancerat."}
        </p>
      </div>
      <ErrorText error={error} />
      {saved && !error && (
        <p role="status" className="text-[13.5px] text-text-3">
          Sparat
        </p>
      )}
    </section>
  );
}

export function AdminSection() {
  const settings = useQuery({ queryKey: qk.admin.settings, queryFn: api.admin.settings });
  // The public settings are kept live by the realtime socket.
  const live = useSettings();
  if (settings.isPending) return <Spinner className="size-4 text-text-3" label="Laddar" />;
  if (settings.error) return <p role="alert" className="text-sm text-danger">{errorMessage(settings.error)}</p>;
  return (
    <div className="flex flex-col gap-8">
      <EmergencyStop active={live.data?.emergencyStop ?? settings.data.settings.emergencyStop} />
      <GeneralAdmin settings={settings.data.settings} />
      <ProvidersAdmin />
      <SlackWorkspaceAdmin />
      <BlockedDomainsAdmin />
      <ToolWishesAdmin />
    </div>
  );
}
