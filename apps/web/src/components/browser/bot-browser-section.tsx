"use client";

import type { Bot, BotTool } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Globe, MonitorPlay, Trash2, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { upsertSiteRule, useBrowserStatus, useSiteRules } from "@/lib/browser-queries";
import { formatWhen } from "@/lib/format";
import { qk, refresh, useUpdateBot } from "@/lib/queries";
import { IconButton } from "../ui/button";
import { ErrorText } from "../ui/field";
import { Spinner } from "../ui/spinner";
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
      <h4 className="text-[13px] font-semibold">Tillåtna sajter</h4>
      <p className="text-[12.5px] leading-relaxed text-text-2">
        På en tillåten sajt klickar, skriver och trycker {bot.name} utan att fråga dig först. Ta bort sajten så frågar boten igen.
      </p>
      {rules.isPending ? (
        <Spinner className="size-4 text-text-3" label="Laddar sajter" />
      ) : rules.error ? (
        <ErrorText error={errorMessage(rules.error)} />
      ) : rules.data.length === 0 ? (
        <p className="text-[12.5px] text-text-3" data-testid="site-rules-empty">
          Inga tillåtna sajter. Du tillåter en sajt med ”Tillåt alltid på …” på ett kort.
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-line rounded-lg border border-line" aria-label="Tillåtna sajter">
          {rules.data.map((r) => (
            <li key={r.id} className="flex items-center gap-2 px-3 py-2" data-testid="site-rule" data-domain={r.domain}>
              <Globe className="size-3.5 shrink-0 text-text-3" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium">{r.domain}</span>
                <span className="block text-xs text-text-3">Tillåten {formatWhen(r.createdAt)}</span>
              </span>
              <IconButton
                size="sm"
                label={`Ta bort ${r.domain}`}
                disabled={busy !== null}
                onClick={() => void remove(r.id)}
                data-testid="site-rule-remove"
              >
                <Trash2 className="size-3.5" aria-hidden />
              </IconButton>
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
 * reason is shown instead of the controls.
 */
export function BotBrowserSection({ bot, tools, renderTool }: { bot: Bot; tools: BotTool[]; renderTool: (t: BotTool) => React.ReactNode }) {
  const qc = useQueryClient();
  const status = useBrowserStatus();
  const update = useUpdateBot(bot.id);
  const toggle = (on: boolean) =>
    update.mutate({ browserEnabled: on }, { onSettled: () => void refresh(qc, { queryKey: qk.tools(bot.id) }) });

  return (
    <section aria-labelledby="browser-tools" data-testid="bot-browser" className="flex flex-col gap-3 border-t border-line pt-4">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 id="browser-tools" className="text-[14px] font-semibold">
            Webbläsare
          </h3>
          <p className="mt-1 text-[12.5px] leading-relaxed text-text-2">
            {bot.name} kan öppna och läsa webbsidor i din webbläsare, och frågar dig innan varje klick och allt den skriver – om du
            inte har tillåtit sajten.
          </p>
        </div>
        {status.data?.available !== false && (
          <Switch
            label={`Webbläsare för ${bot.name}`}
            checked={bot.browserEnabled}
            disabled={update.isPending || status.isPending}
            onCheckedChange={toggle}
          />
        )}
      </div>
      {status.data?.available === false ? (
        <p
          role="status"
          className="flex items-start gap-2 rounded-lg border border-attention-line/60 bg-attention-soft px-3 py-2 text-[13px] text-attention"
          data-testid="browser-unavailable"
        >
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>{status.data.unavailableReason ?? "Webbläsaren finns inte på hubben."}</span>
        </p>
      ) : (
        <>
          <ErrorText error={update.error ? errorMessage(update.error) : null} />
          {bot.browserEnabled && (
            <>
              <Link
                href="/webblasare"
                className="inline-flex h-8 items-center gap-1.5 self-start rounded-lg border border-line-strong px-3 text-[13px] font-medium hover:bg-surface-2"
                data-testid="open-live-view"
              >
                <MonitorPlay className="size-3.5" aria-hidden />
                Öppna live-vyn
              </Link>
              <SiteRules bot={bot} />
              {tools.length > 0 && (
                <ul className="divide-y divide-line" aria-label="Webbläsarens verktyg">
                  {tools.map(renderTool)}
                </ul>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
