"use client";

import { autonomyLevel, type Bot, browsesFreely, type NotificationKind, type NotificationKindToggles } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Bell, Brain, Cpu, Gauge, Globe, Hash, Lightbulb, Users, Wallet, Wrench } from "lucide-react";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { useBrowserStatus, useSiteRules } from "@/lib/browser-queries";
import { formatUsd } from "@/lib/format";
import { ASK_POLICY_LABELS, AUTONOMY_HELP, AUTONOMY_LABELS, AUTONOMY_LEVELS, AUTONOMY_RISK, autonomyLimits, NOTIFICATION_KIND_LABELS, TIER_LABELS } from "@/lib/labels";
import { setNotificationSettings, useNotificationSettings } from "@/lib/proactive-queries";
import { useAskAccess, useModels, useTools, useUpdateBot } from "@/lib/queries";
import { ErrorText, Select } from "../ui/field";
import { Segmented } from "../ui/segmented";
import { SettingsGroup } from "../ui/settings-group";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { ReflectionSettingsSection, useReflectionSummary } from "../improvement/reflection-settings";
import { SlackSettingsSection, useSlackSummary } from "../slack/slack-settings";
import { CollaborationTab } from "./collaboration-tab";
import { BudgetForm, ModelSettings } from "./details-tab";
import { BrowserSettings, ToolsTab } from "./tools-tab";

const ICON = "size-4 text-text-2";

function modelSummary(bot: Bot, models: { id: string; displayName: string }[] | undefined): string {
  const name = (id: string | null) => (id ? (models?.find((m) => m.id === id)?.displayName ?? "okänd modell") : null);
  if (bot.lockedModelId) return `Låst på ${name(bot.lockedModelId)}`;
  if (bot.lockedTier) return `Låst på ${TIER_LABELS[bot.lockedTier]} · ${name(bot.modelId) ?? "ingen modell"}`;
  return `Standard: ${name(bot.modelId) ?? "ingen modell"} · väljer nivå själv`;
}

type Override = "inherit" | "on" | "off";

/** Notiser for this bot: all on/off, and per kind (the person's choice unless set here). */
function BotNotifications({ bot }: { bot: Bot }) {
  const qc = useQueryClient();
  const update = useUpdateBot(bot.id);
  const settings = useNotificationSettings();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (settings.isPending) return <Spinner className="size-4 text-text-3" label="Laddar" />;
  if (settings.error) return <ErrorText error={errorMessage(settings.error)} />;
  const own = settings.data.bots.find((b) => b.botId === bot.id)?.kinds ?? {};
  const optional = (Object.keys(NOTIFICATION_KIND_LABELS) as NotificationKind[]).filter((k) => !settings.data.mandatoryKinds.includes(k));
  const save = async (kinds: NotificationKindToggles) => {
    setBusy(true);
    setError(null);
    try {
      setNotificationSettings(qc, (await api.botNotificationSettings(bot.id, { kinds })).settings);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-3" data-testid="bot-notifications">
      <div className="flex items-center justify-between gap-3 text-[13.5px]">
        <label htmlFor={`bot-notifications-${bot.id}`}>Notiser från {bot.name}</label>
        <Switch
          id={`bot-notifications-${bot.id}`}
          label={`Notiser från ${bot.name}`}
          checked={bot.notifications}
          disabled={update.isPending}
          onCheckedChange={(v) => update.mutate({ notifications: v })}
        />
      </div>
      {bot.notifications && (
        <div className="flex flex-col gap-1.5">
          {optional.map((k) => {
            const v: Override = own[k] === undefined ? "inherit" : own[k] ? "on" : "off";
            return (
              <label key={k} className="flex flex-wrap items-center justify-between gap-2 text-[13.5px]">
                <span>{NOTIFICATION_KIND_LABELS[k]}</span>
                <Select
                  className="w-auto min-w-44"
                  value={v}
                  disabled={busy}
                  onChange={(e) => {
                    const next: NotificationKindToggles = { ...own };
                    const choice = e.target.value as Override;
                    if (choice === "inherit") delete next[k];
                    else next[k] = choice === "on";
                    void save(next);
                  }}
                  data-testid="bot-notification-kind"
                  data-kind={k}
                >
                  <option value="inherit">Som för alla ({settings.data.kinds[k] ? "på" : "av"})</option>
                  <option value="on">På</option>
                  <option value="off">Av</option>
                </Select>
              </label>
            );
          })}
          <p className="text-xs text-text-3">Godkännanden och fel kommer alltid.</p>
        </div>
      )}
      <ErrorText error={error ?? (update.error ? errorMessage(update.error) : null)} />
    </div>
  );
}

/**
 * Självständighet: one choice for how often the bot asks, instead of a switch per kind of card. Only the owner
 * sets it. The old Fri surfning switch is part of it ("Självständig"), so choosing a level clears the switch.
 */
function AutonomySettings({ bot }: { bot: Bot }) {
  const update = useUpdateBot(bot.id);
  const level = autonomyLevel(bot);
  const risk = AUTONOMY_RISK[level];
  return (
    <div className="flex flex-col gap-2" data-testid="autonomy">
      <Segmented
        value={level}
        label={`Självständighet för ${bot.name}`}
        options={AUTONOMY_LEVELS.map((v) => ({ value: v, label: AUTONOMY_LABELS[v] }))}
        onChange={(v) => update.mutate({ autonomy: v, freeBrowsing: false })}
        disabled={update.isPending}
        className="self-start"
        testId="autonomy-level"
      />
      <p className="text-[13px] text-text-2" data-testid="autonomy-help">
        {AUTONOMY_HELP[level](bot.name)}
      </p>
      {risk && (
        <p className="text-[13px] text-attention" data-testid="autonomy-risk">
          {risk}
        </p>
      )}
      <p className="text-xs text-text-3">{autonomyLimits(level)}</p>
      <ErrorText error={update.error ? errorMessage(update.error) : null} />
    </div>
  );
}

/** M1: the owner's switch for the background memory extraction. */
function AutoMemorySettings({ bot }: { bot: Bot }) {
  const update = useUpdateBot(bot.id);
  return (
    <div className="flex flex-col gap-2" data-testid="auto-memory">
      <div className="flex items-center justify-between gap-3 text-[13.5px]">
        <label htmlFor={`auto-memory-${bot.id}`}>Spara minnen automatiskt</label>
        <Switch
          id={`auto-memory-${bot.id}`}
          label="Spara minnen automatiskt"
          checked={bot.autoMemory}
          disabled={update.isPending}
          onCheckedChange={(v) => update.mutate({ autoMemory: v })}
        />
      </div>
      <p className="text-xs text-text-3">
        {!bot.autoMemory
          ? <>Automatiskt sparande är avstängt. Be {bot.name} komma ihåg något när du vill spara det.</>
          : bot.autonomy === "free"
            ? <>{bot.name} kan minnas tydliga instruktioner och återkommande önskemål från dina egna meddelanden utan att fråga. Skrivråd stannar hos {bot.name} om du inte ber om delning. Du kan ändra eller ta bort minnen under Kunskap.</>
            : <>Efter uppdraget kan {bot.name} spara varaktiga önskemål från dina egna meddelanden. Om boten använder Kom ihåg under arbetet kan dina regler kräva godkännande.</>}
      </p>
      <ErrorText error={update.error ? errorMessage(update.error) : null} />
    </div>
  );
}

/** Inställningar: everything that is set once, as groups with a summary line that open to edit. */
export function SettingsTab({ bot }: { bot: Bot }) {
  const models = useModels();
  const tools = useTools(bot.id);
  const access = useAskAccess(bot.id);
  const browser = useBrowserStatus();
  const rules = useSiteRules(bot.id, bot.browserEnabled);
  const settings = useNotificationSettings();
  const reflectionSummary = useReflectionSummary(bot);
  const slackSummary = useSlackSummary(bot);

  const connected = tools.data?.connectors.filter((c) => c.access !== "off").length ?? 0;
  const builtin = tools.data?.tools.filter((t) => !t.name.startsWith("browser_")).length ?? 0;
  const own = settings.data?.bots.find((b) => b.botId === bot.id)?.kinds ?? {};
  const overrides = Object.keys(own).length;
  // "Öppna Webbläsare" under Verktyg och appar opens that group and brings it into view.
  const [browserOpen, setBrowserOpen] = useState(false);
  const openBrowser = () => {
    setBrowserOpen(true);
    requestAnimationFrame(() => document.querySelector('[data-testid="group-browser"]')?.scrollIntoView({ block: "start", behavior: "smooth" }));
  };

  return (
    <div className="flex flex-col" data-testid="settings-tab">
      <SettingsGroup
        title="Självständighet"
        icon={<Gauge className={ICON} aria-hidden />}
        summary={AUTONOMY_LABELS[autonomyLevel(bot)]}
        testId="group-autonomy"
      >
        <AutonomySettings bot={bot} />
      </SettingsGroup>
      <SettingsGroup title="Modell och nivåer" icon={<Cpu className={ICON} aria-hidden />} summary={modelSummary(bot, models.data)} testId="group-model">
        <ModelSettings bot={bot} />
      </SettingsGroup>
      <SettingsGroup
        title="Verktyg och appar"
        icon={<Wrench className={ICON} aria-hidden />}
        summary={
          !tools.data
            ? "…"
            : tools.data.toolLoading?.effective === "search"
              ? `Verktyg laddas vid behov (sökning) · ${connected === 1 ? "1 app" : `${connected} appar`}`
              : `${builtin} inbyggda · ${connected === 0 ? "inga appar" : connected === 1 ? "1 app" : `${connected} appar`}`
        }
        testId="group-tools"
      >
        <ToolsTab key={bot.id} bot={bot} onOpenBrowser={openBrowser} />
      </SettingsGroup>
      <SettingsGroup
        title="Webbläsare"
        icon={<Globe className={ICON} aria-hidden />}
        summary={
          browser.data?.available === false
            ? "Finns inte på hubben"
            : bot.browserEnabled
              ? browsesFreely(bot)
                ? "På · frågar inte på någon sajt"
                : `På · ${rules.data?.length ? rules.data.length === 1 ? "1 tillåten sajt" : `${rules.data.length} tillåtna sajter` : "frågar före varje klick"}`
              : "Av"
        }
        testId="group-browser"
        open={browserOpen}
        onOpenChange={setBrowserOpen}
      >
        <BrowserSettings bot={bot} />
      </SettingsGroup>
      <SettingsGroup
        title="Minne"
        icon={<Brain className={ICON} aria-hidden />}
        summary={bot.autoMemory ? "Sparar automatiskt" : "Bara när du ber om det"}
        testId="group-memory"
      >
        <AutoMemorySettings bot={bot} />
      </SettingsGroup>
      <SettingsGroup title="Veckoreflektion" icon={<Lightbulb className={ICON} aria-hidden />} summary={reflectionSummary} testId="group-reflection">
        <ReflectionSettingsSection bot={bot} />
      </SettingsGroup>
      <SettingsGroup
        title="Samarbete"
        icon={<Users className={ICON} aria-hidden />}
        summary={access.data ? ASK_POLICY_LABELS[access.data.policy] : "…"}
        testId="group-collaboration"
      >
        <CollaborationTab bot={bot} />
      </SettingsGroup>
      <SettingsGroup title="Slack" icon={<Hash className={ICON} aria-hidden />} summary={slackSummary} testId="group-slack">
        <SlackSettingsSection bot={bot} />
      </SettingsGroup>
      <SettingsGroup
        title="Notiser"
        icon={<Bell className={ICON} aria-hidden />}
        summary={!bot.notifications ? "Av" : overrides === 0 ? "Som för alla bots" : `${overrides} egna val`}
        testId="group-notifications"
      >
        <BotNotifications bot={bot} />
      </SettingsGroup>
      <SettingsGroup
        title="Budget"
        icon={<Wallet className={ICON} aria-hidden />}
        summary={bot.dailyBudgetUsd === null ? "Ingen gräns" : `${formatUsd(bot.dailyBudgetUsd)} per dag`}
        testId="group-budget"
      >
        <BudgetForm bot={bot} />
      </SettingsGroup>
    </div>
  );
}
