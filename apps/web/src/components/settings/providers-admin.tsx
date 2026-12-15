"use client";

import { isClaudeChatModel, isCliProxy, KNOWN_MODEL_VENDORS, type Model, type Provider, type ReasoningEffort } from "@redaktionen/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, KeyRound, Plus, RefreshCw } from "lucide-react";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { qk } from "@/lib/queries";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ErrorText, Field, Select, TextInput } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { useToast } from "../ui/toast";

function useRefreshAdmin() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: qk.admin.providers });
    void qc.invalidateQueries({ queryKey: qk.admin.models });
    void qc.invalidateQueries({ queryKey: qk.models });
  };
}

/** Add or edit. The API key is write-only: we only ever show whether one is set. */
function ProviderForm({ provider, onDone }: { provider?: Provider; onDone: () => void }) {
  const refresh = useRefreshAdmin();
  const [name, setName] = useState(provider?.name ?? "");
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? "");
  const [apiKey, setApiKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const idp = provider?.id ?? "new";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (provider) {
        await api.admin.updateProvider(provider.id, {
          name: name.trim(),
          baseUrl: baseUrl.trim(),
          ...(clearKey ? { apiKey: null } : apiKey ? { apiKey } : {}),
        });
      } else {
        await api.admin.createProvider({ name: name.trim(), baseUrl: baseUrl.trim(), apiKey: apiKey || null });
      }
      refresh();
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-3 rounded-lg border border-line bg-surface-2 p-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Namn" htmlFor={`p-name-${idp}`}>
          <TextInput id={`p-name-${idp}`} value={name} onChange={(e) => setName(e.target.value)} placeholder="t.ex. OpenRouter" />
        </Field>
        <Field label="Bas-URL" htmlFor={`p-url-${idp}`} hint="Adressen före /chat/completions, oftast …/v1">
          <TextInput
            id={`p-url-${idp}`}
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://api.example.com/v1"
          />
        </Field>
      </div>
      <Field
        label="API-nyckel"
        htmlFor={`p-key-${idp}`}
        hint={
          provider?.hasApiKey
            ? "En nyckel är inlagd. Skriv en ny för att byta den; lämna tomt för att behålla."
            : "Lämna tomt om leverantören inte kräver nyckel."
        }
      >
        <TextInput
          id={`p-key-${idp}`}
          type="password"
          autoComplete="off"
          value={apiKey}
          disabled={clearKey}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder={provider?.hasApiKey ? "••••••••" : ""}
        />
      </Field>
      {provider?.hasApiKey && (
        <label className="flex items-center gap-2 text-[13.5px]">
          <input type="checkbox" checked={clearKey} onChange={(e) => setClearKey(e.target.checked)} />
          Ta bort den inlagda nyckeln
        </label>
      )}
      <ErrorText error={error} />
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={busy || !name.trim() || !baseUrl.trim()}>
          {provider ? "Spara" : "Lägg till"}
        </Button>
        <Button onClick={onDone}>Avbryt</Button>
      </div>
    </form>
  );
}

/**
 * Avancerat for a model: its maker (what the independent review compares; the hub guesses it from
 * the name until an admin sets it), prompt caching and the price of cached input.
 */
function ModelAdvanced({ model, save }: { model: Model; save: (body: Parameters<typeof api.admin.updateModel>[1]) => Promise<void> }) {
  const toast = useToast();
  const [vendor, setVendor] = useState(model.vendor ?? "");
  const [cached, setCached] = useState(model.cachedInputPricePerMTok === null ? "" : String(model.cachedInputPricePerMTok));
  const vendorDirty = vendor.trim() !== (model.vendor ?? "");
  const cachedDirty = cached.trim() !== (model.cachedInputPricePerMTok === null ? "" : String(model.cachedInputPricePerMTok));
  const listId = `vendors-${model.id}`;
  const saveVendor = (e: React.FormEvent) => {
    e.preventDefault();
    void save({ vendor: vendor.trim() || null });
  };
  const saveCached = (e: React.FormEvent) => {
    e.preventDefault();
    const v = cached.trim();
    if (!v) return void save({ cachedInputPricePerMTok: null });
    const n = Number(v.replace(",", "."));
    if (!Number.isFinite(n) || n < 0) {
      toast.info("Priset måste vara ett tal, 0 eller större.");
      return;
    }
    void save({ cachedInputPricePerMTok: n });
  };
  return (
    <div className="flex w-full flex-col gap-3 rounded-lg bg-surface-2 px-3 py-2.5 text-[13.5px]" data-testid="model-advanced">
      <form onSubmit={saveVendor} className="flex flex-col gap-1">
        <label htmlFor={`vendor-${model.id}`} className="flex items-center gap-2 font-medium">
          Tillverkare
          {model.vendorGuessed && model.vendor && (
            <span className="text-[12px] font-normal text-text-3" data-testid="model-vendor-guessed">
              gissad
            </span>
          )}
        </label>
        <div className="flex flex-wrap items-center gap-1.5">
          <TextInput
            id={`vendor-${model.id}`}
            className="h-8 w-44 text-[13.5px]"
            list={listId}
            maxLength={40}
            placeholder="Okänd"
            value={vendor}
            onChange={(e) => setVendor(e.target.value)}
            data-testid="model-vendor"
          />
          <datalist id={listId}>
            {KNOWN_MODEL_VENDORS.map((v) => (
              <option key={v} value={v} />
            ))}
          </datalist>
          {vendorDirty && (
            <Button size="sm" type="submit" data-testid="model-vendor-save">
              Spara
            </Button>
          )}
          {!model.vendorGuessed && (
            <Button size="sm" variant="ghost" onClick={() => void save({ vendor: "auto" })} data-testid="model-vendor-auto">
              Gissa från namnet
            </Button>
          )}
        </div>
        <p className="text-xs text-text-3">Den oberoende granskningen väljer en modell från en annan tillverkare. Tomt betyder okänd.</p>
      </form>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-medium">Bildmodell</p>
          <p className="text-xs text-text-3">Modellen skapar bilder i stället för att svara i trådar. Den kan väljas som bildmodell men aldrig som en bots modell.</p>
        </div>
        <Switch
          label={`${model.displayName} är en bildmodell`}
          checked={model.purpose === "image"}
          onCheckedChange={(v) => void save({ purpose: v ? "image" : "chat" })}
        />
      </div>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-medium">Cachning av prompt</p>
          <p className="text-xs text-text-3">Upprepade delar av prompten kan läsas billigare från leverantörens cache. Skickas bara till OpenRouter.</p>
        </div>
        <Switch label={`Cachning av prompt för ${model.displayName}`} checked={model.promptCaching} onCheckedChange={(v) => void save({ promptCaching: v })} />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={`effort-${model.id}`} className="font-medium">
          Tänkande
        </label>
        <Select
          id={`effort-${model.id}`}
          className="h-8 w-56 text-[13.5px]"
          value={model.reasoningEffort ?? ""}
          onChange={(e) => {
            const v = e.target.value;
            void save({ reasoningEffort: v === "" ? null : (v as ReasoningEffort) });
          }}
          data-testid="model-reasoning-effort"
        >
          <option value="">Leverantörens standard</option>
          <option value="minimal">Minimalt</option>
          <option value="low">Lågt</option>
          <option value="medium">Medel</option>
          <option value="high">Högt</option>
        </Select>
        <p className="text-xs text-text-3">
          Hur mycket modellen tänker innan den svarar. Lägre går fortare. Alla modeller stöder inte inställningen; den som inte gör det
          får frågan utan den.
        </p>
      </div>
      <form onSubmit={saveCached} className="flex flex-col gap-1">
        <label htmlFor={`cached-${model.id}`} className="font-medium">
          Pris för cachad input
        </label>
        <div className="flex items-center gap-1.5 text-xs text-text-3">
          <TextInput
            id={`cached-${model.id}`}
            className="h-8 w-20 text-right text-[13.5px]"
            inputMode="decimal"
            placeholder={String(model.inputPricePerMTok)}
            value={cached}
            onChange={(e) => setCached(e.target.value)}
            data-testid="model-cached-price"
          />
          <span>$/Mtok</span>
          {cachedDirty && (
            <Button size="sm" type="submit" data-testid="model-cached-save">
              Spara
            </Button>
          )}
        </div>
        <p className="text-xs text-text-3">Tomt: samma som vanlig input.</p>
      </form>
    </div>
  );
}

function ModelRow({ model }: { model: Model }) {
  const refresh = useRefreshAdmin();
  const toast = useToast();
  const [input, setInput] = useState(String(model.inputPricePerMTok));
  const [output, setOutput] = useState(String(model.outputPricePerMTok));
  const dirty = input !== String(model.inputPricePerMTok) || output !== String(model.outputPricePerMTok);
  const [advanced, setAdvanced] = useState(false);

  const save = async (body: Parameters<typeof api.admin.updateModel>[1]) => {
    try {
      await api.admin.updateModel(model.id, body);
      refresh();
    } catch (err) {
      toast.error(err);
    }
  };

  const savePrices = (e: React.FormEvent) => {
    e.preventDefault();
    const i = Number(input.replace(",", "."));
    const o = Number(output.replace(",", "."));
    if (!Number.isFinite(i) || !Number.isFinite(o) || i < 0 || o < 0) {
      toast.info("Priserna måste vara tal, 0 eller större.");
      return;
    }
    void save({ inputPricePerMTok: i, outputPricePerMTok: o });
  };

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5" data-testid="admin-model" data-model={model.name}>
      <div className="min-w-40 flex-1">
        <p className="text-[13.5px] font-medium">{model.displayName}</p>
        <p className="text-xs text-text-3">
          {model.name}
          <span data-testid="model-vendor-summary">
            {" · "}
            {model.vendor ? `${model.vendor}${model.vendorGuessed ? " (gissad)" : ""}` : "okänd tillverkare"}
          </span>
          {model.purpose === "image" && <span data-testid="model-purpose-image"> · bildmodell</span>}
        </p>
      </div>
      <form onSubmit={savePrices} className="flex items-center gap-1.5 text-xs text-text-3">
        <label className="sr-only" htmlFor={`in-${model.id}`}>Pris in per miljon tokens (USD)</label>
        <TextInput id={`in-${model.id}`} className="h-8 w-20 text-right text-[13.5px]" inputMode="decimal" value={input} onChange={(e) => setInput(e.target.value)} />
        <span>in</span>
        <label className="sr-only" htmlFor={`out-${model.id}`}>Pris ut per miljon tokens (USD)</label>
        <TextInput id={`out-${model.id}`} className="h-8 w-20 text-right text-[13.5px]" inputMode="decimal" value={output} onChange={(e) => setOutput(e.target.value)} />
        <span>ut $/Mtok</span>
        {dirty && (
          <Button size="sm" type="submit">
            Spara
          </Button>
        )}
      </form>
      {/* Browser screenshots reach a model as images only when it can see them (milestone 5). */}
      <span className="flex items-center gap-1.5 text-xs text-text-3" title="Webbläsarens skärmbilder skickas som bilder till modellen">
        <Switch
          label={`${model.displayName} ser bilder`}
          checked={model.supportsImages}
          onCheckedChange={(v) => void save({ supportsImages: v })}
        />
        Ser bilder
      </span>
      <Switch label={`${model.displayName} aktiv`} checked={model.enabled} onCheckedChange={(v) => void save({ enabled: v })} />
      <button
        type="button"
        aria-expanded={advanced}
        onClick={() => setAdvanced(!advanced)}
        className="inline-flex items-center gap-1 rounded px-1 text-xs font-medium text-text-2 hover:bg-surface-2 hover:text-text"
        data-testid="model-advanced-toggle"
      >
        <ChevronRight className={`size-3 transition-transform ${advanced ? "rotate-90" : ""}`} aria-hidden />
        Avancerat
      </button>
      {advanced && <ModelAdvanced key={`${model.vendor}-${model.cachedInputPricePerMTok}`} model={model} save={save} />}
    </li>
  );
}

function ProviderCard({ provider, models }: { provider: Provider; models: Model[] }) {
  const refresh = useRefreshAdmin();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [syncing, setSyncing] = useState<"all" | "claude" | null>(null);
  const [claudeIds, setClaudeIds] = useState<Set<string>>();
  const builtIn = provider.kind === "mock";
  const cliProxy = !builtIn && isCliProxy(provider.name);
  const claude = cliProxy ? models.filter(m => isClaudeChatModel(m.name) && (!claudeIds || claudeIds.has(m.id))) : [];
  const claudeHelp = !provider.enabled
    ? "Aktivera leverantören för att hämta Claude."
    : claudeIds?.size === 0
      ? "CLIProxy erbjuder inga Claude-modeller för den här anslutningen. Kontrollera åtkomsten i CLIProxy och försök igen."
      : claude.length && !claude.some(m => m.enabled && m.purpose === "chat")
        ? "Ingen Claude-modell är aktiv för chatt. Aktivera en chattmodell i listan nedan."
        : null;

  const sync = async (family?: "claude") => {
    setSyncing(family ?? "all");
    setClaudeIds(undefined);
    try {
      const res = await api.admin.syncModels(provider.id, family);
      if (family) {
        setClaudeIds(new Set(res.models.map(m => m.id)));
        if (res.added) {
          toast.info(`${res.added} ${res.added === 1 ? "ny Claude-modell" : "nya Claude-modeller"}. Ange priserna för att följa kostnaden.`);
        } else if (res.existing) {
          toast.info("Alla tillgängliga Claude-modeller finns redan i listan.");
        }
      } else {
        toast.info(`${res.added} nya modeller, ${res.existing} fanns redan. Nya modeller har priset 0 – sätt priserna.`);
      }
      refresh();
    } catch (err) {
      toast.error(err);
    } finally {
      setSyncing(null);
    }
  };

  const remove = async () => {
    try {
      await api.admin.deleteProvider(provider.id);
      refresh();
    } catch (err) {
      toast.error(err);
    }
  };

  return (
    <li className="rounded-xl border border-line p-4" data-testid="provider">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-[14.5px] font-semibold">{provider.name}</h4>
            {builtIn ? (
              <Badge>Inbyggd</Badge>
            ) : provider.hasApiKey ? (
              <Badge tone="ok">
                <KeyRound className="size-2.5" aria-hidden />
                Nyckel inlagd
              </Badge>
            ) : (
              <Badge>Ingen nyckel</Badge>
            )}
          </div>
          {provider.baseUrl && <p className="mt-0.5 truncate text-xs text-text-3">{provider.baseUrl}</p>}
        </div>
        <Switch
          label={`${provider.name} aktiv`}
          checked={provider.enabled}
          disabled={builtIn || !!syncing}
          onCheckedChange={(v) =>
            void api.admin
              .updateProvider(provider.id, { enabled: v })
              .then(refresh)
              .catch((err: unknown) => toast.error(err))
          }
        />
      </div>
      {!builtIn && !editing && (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" onClick={() => { setClaudeIds(undefined); setEditing(true); }} disabled={!!syncing}>
            Ändra
          </Button>
          <Button size="sm" onClick={() => void sync()} disabled={!!syncing}>
            {syncing === "all" ? <Spinner className="size-3" /> : <RefreshCw className="size-3" aria-hidden />}
            Hämta modeller
          </Button>
          {cliProxy && (
            <Button size="sm" onClick={() => void sync("claude")} disabled={!provider.enabled || !!syncing}
              title="Lägg bara till Claude-modeller som saknas. Dina befintliga inställningar behålls.">
              {syncing === "claude" ? <Spinner className="size-3" /> : <Plus className="size-3" aria-hidden />}
              Hämta Claude
            </Button>
          )}
          {confirmDelete ? (
            <>
              <Button size="sm" variant="danger" onClick={() => void remove()} disabled={!!syncing}>
                Ta bort leverantören och dess modeller
              </Button>
              <Button size="sm" onClick={() => setConfirmDelete(false)}>
                Avbryt
              </Button>
            </>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(true)}>
              Ta bort
            </Button>
          )}
        </div>
      )}
      {cliProxy && !editing && claudeHelp && (
        <p role="status" className="mt-2 text-[13px] text-text-2">{claudeHelp}</p>
      )}
      {editing && (
        <div className="mt-3">
          <ProviderForm provider={provider} onDone={() => setEditing(false)} />
        </div>
      )}
      {models.length > 0 ? (
        <ul className="mt-3 divide-y divide-line border-t border-line">
          {models.map((m) => (
            <ModelRow key={`${m.id}-${m.inputPricePerMTok}-${m.outputPricePerMTok}`} model={m} />
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-xs text-text-3">Inga modeller. Hämta dem från leverantören.</p>
      )}
    </li>
  );
}

export function ProvidersAdmin() {
  const providers = useQuery({ queryKey: qk.admin.providers, queryFn: api.admin.providers });
  const models = useQuery({ queryKey: qk.admin.models, queryFn: api.admin.models });
  const [adding, setAdding] = useState(false);

  return (
    <section className="flex flex-col gap-3" aria-labelledby="providers-title">
      <div className="flex items-center justify-between gap-2">
        <h3 id="providers-title" className="text-[14.5px] font-semibold">
          Modelleverantörer
        </h3>
        {!adding && (
          <Button size="sm" onClick={() => setAdding(true)}>
            <Plus className="size-3.5" aria-hidden />
            Lägg till
          </Button>
        )}
      </div>
      <p className="text-[13.5px] text-text-2">
        Alla leverantörer med ett OpenAI-kompatibelt API fungerar. Priser anges i USD per miljon tokens och används för
        kostnad och dagsbudget.
      </p>
      {adding && <ProviderForm onDone={() => setAdding(false)} />}
      {providers.isPending || models.isPending ? (
        <Spinner className="size-4 text-text-3" label="Laddar" />
      ) : providers.error || models.error ? (
        <p role="alert" className="text-sm text-danger">{errorMessage(providers.error ?? models.error)}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {providers.data.providers.map((p) => (
            <ProviderCard key={p.id} provider={p} models={models.data.models.filter((m) => m.providerId === p.id)} />
          ))}
        </ul>
      )}
    </section>
  );
}
