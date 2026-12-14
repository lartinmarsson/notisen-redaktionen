"use client";

import type { Bot, BotTool } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { MonitorPlay, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { upsertSiteRule, useBrowserStatus, useSiteRules } from "@/lib/browser-queries";
import { formatWhen } from "@/lib/format";
import { qk, refresh, useUpdateBot } from "@/lib/queries";
import { ErrorText } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { RowMenu } from "../ui/row-menu";
import { TypeIcon } from "../ui/status";
import { Switch } from "../ui/switch";

/** "Tillåtna sajter" (W-07): where the bot clicks and types without asking. Remove to be asked again. */
function SiteRules({ bot }: { bot: Bot }) {
  const qc = useQueryClient();
  const rules = useSiteRules(bot.id);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const remove = async (ruleId: string) => {
    setBusy(ruleId);
    setError(null);
    try {
      await api.deleteSiteRule(bot.id, ruleId);
      const rule = rules.data?.find((r) => r.id === ruleId);
      if (rule) upsertSiteRule(qc, rule, true);
    } catch (err) {
      setError(errorMessage(err));
      void refresh(qc, { queryKey: qk.siteRules(bot.id) });
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="flex flex-col gap-2" data-testid="site-rules">
      <h4 className="text-[13.5px] font-semibold">Tillåtna sajter</h4>
      <p className="text-[13px] text-text-2">På en tillåten sajt klickar och skriver {bot.name} utan att fråga dig.</p>
      {bot.freeBrowsing && (
        <p className="text-[13px] text-attention" data-testid="site-rules-free-browsing">
          Fri surfning är på och gäller över listan: {bot.name} frågar inte på någon sajt, utom där du loggat in med BankID eller kod.
        </p>
      )}
      {rules.isPending ? (
        <Spinner className="size-4 text-text-3" label="Laddar sajter" />
      ) : rules.error ? (
        <ErrorText error={errorMessage(rules.error)} />
      ) : rules.data.length === 0 ? (
        <p className="text-[13px] text-text-3" data-testid="site-rules-empty">
          Inga än. ”Tillåt alltid på …” på ett kort lägger till sajten här.
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-line rounded-lg border border-line" aria-label="Tillåtna sajter">
          {rules.data.map((r) => (
            <li key={r.id} className="group flex min-h-12 items-center gap-2 px-3 py-1.5" data-testid="site-rule" data-domain={r.domain}>
              <TypeIcon type="browser" className="size-3.5 shrink-0 text-text-3" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-medium">{r.domain}</span>
                <span className="block text-xs text-text-3">Tillåten {formatWhen(r.createdAt)}</span>
              </span>
              {busy === r.id ? (
                <Spinner className="size-4 text-text-3" label="Tar bort" />
              ) : (
                <RowMenu
                  label={`Fler val för ${r.domain}`}
                  items={[
                    {
                      key: "remove",
                      label: "Ta bort …",
                      onSelect: () => void remove(r.id),
                      confirm: { title: `Ta bort ${r.domain}?`, text: `${bot.name} frågar dig igen innan den klickar eller skriver där.`, action: "Ta bort" },
                    },
                  ]}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      <ErrorText error={error} />
    </div>
  );
}

/**
 * Webbläsare (W-02): off by default; only the owner turns it on. When the hub has no browser its
 * reason is shown instead of the controls. Fri surfning (owner only) sits below it.
 */
export function BotBrowserSection({ bot, tools, renderTool }: { bot: Bot; tools: BotTool[]; renderTool: (t: BotTool) => React.ReactNode }) {
  const qc = useQueryClient();
  const status = useBrowserStatus();
  const update = useUpdateBot(bot.id);
  const toggle = (on: boolean) =>
    update.mutate({ browserEnabled: on }, { onSettled: () => void refresh(qc, { queryKey: qk.tools(bot.id) }) });
  const toggleFree = (on: boolean) => update.mutate({ freeBrowsing: on });
  // The leak guard covers web_fetch too, so Fri surfning is shown even when the browser is off.
  const browserOn = bot.browserEnabled && status.data?.available !== false;

  return (
    <div data-testid="bot-browser" className="flex flex-col gap-4">
      {status.data?.available === false ? (
        <p
          role="status"
          className="flex items-start gap-2 rounded-lg border border-attention-line/60 bg-attention-soft px-3 py-2 text-[13.5px] text-attention"
          data-testid="browser-unavailable"
        >
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>{status.data.unavailableReason ?? "Webbläsaren finns inte på hubben."}</span>
        </p>
      ) : (
        <div className="flex items-start gap-3">
          <p className="min-w-0 flex-1 text-[13px] text-text-2">
            {bot.name} kan läsa webbsidor och frågar dig innan den klickar eller skriver.
          </p>
          <Switch
            label={`Webbläsare för ${bot.name}`}
            checked={bot.browserEnabled}
            disabled={update.isPending || status.isPending}
            onCheckedChange={toggle}
          />
        </div>
      )}
      <div className="flex items-start gap-3" data-testid="free-browsing">
        <div className="min-w-0 flex-1">
          <h4 className="text-[13.5px] font-semibold">Fri surfning</h4>
          <p className="text-[13px] text-text-2">
            {browserOn
              ? `${bot.name} öppnar adresser och klickar och skriver på alla sajter utan att fråga dig – också adresser den själv byggt efter att ha läst sidor. Sajter där du loggat in med BankID eller kod frågar fortfarande.`
              : `${bot.name} öppnar adresser utan att fråga dig – också adresser den själv byggt efter att ha läst sidor.`}{" "}
            En sida kan då lura boten att föra ut uppgifter ur samtalet, så slå bara på det för uppdrag där det är värt det.
          </p>
        </div>
        <Switch label={`Fri surfning för ${bot.name}`} checked={bot.freeBrowsing} disabled={update.isPending} onCheckedChange={toggleFree} />
      </div>
      <ErrorText error={update.error ? errorMessage(update.error) : null} />
      {browserOn && (
        <>
          <Link
            href="/webblasare"
            className="inline-flex h-8 items-center gap-1.5 self-start rounded-lg border border-line-strong px-3 text-[13.5px] font-medium hover:bg-surface-2"
            data-testid="open-live-view"
          >
            <MonitorPlay className="size-3.5" aria-hidden />
            Öppna live-vyn
          </Link>
          <SiteRules bot={bot} />
          {tools.length > 0 && (
            <div className="flex flex-col gap-1">
              <h4 className="text-[13.5px] font-semibold">Regler per åtgärd</h4>
              <p className="text-xs text-text-3" data-testid="tool-per-site">
                {bot.freeBrowsing
                  ? "Fri surfning är på och gäller över reglerna nedan, men en spärr stoppar fortfarande verktyget."
                  : "Klicka, skriva och trycka tangenter tillåts per sajt, aldrig för alla sajter (under Tillåtna sajter ovan)."}
              </p>
              <ul className="divide-y divide-line" aria-label="Webbläsarens verktyg">
                {tools.map(renderTool)}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}
