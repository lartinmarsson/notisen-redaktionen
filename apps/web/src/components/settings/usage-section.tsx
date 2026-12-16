"use client";

import { modelDisplayName, type Model } from "@redaktionen/shared";
import { useQuery } from "@tanstack/react-query";
import { ArrowRightLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { api, type AdminBotUsage, type UsageDays } from "@/lib/api";
import { qk, useSettings } from "@/lib/queries";
import { useShell } from "../shell/shell-context";
import { Button } from "../ui/button";
import { Segmented } from "../ui/segmented";
import { Spinner } from "../ui/spinner";
import { ModelStatus } from "./model-status";

const number = new Intl.NumberFormat("sv-SE");
const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm", day: "numeric", month: "long" });
const periods = { "1": 1, "7": 7, "30": 30 } as const;
const tokens = (b: Pick<AdminBotUsage, "tokensIn" | "tokensOut">) => b.tokensIn + b.tokensOut;

function Reserve({ models, loading }: { models: Model[]; loading: boolean }) {
  const { openSettings } = useShell();
  const settings = useSettings();
  const id = settings.data?.defaultFallbackModelId;
  const model = models.find(m => m.id === id);
  const label = loading || settings.isPending ? "Hämtar …" : !settings.data ? "Okänt"
    : !id ? "Ingen vald" : model ? modelDisplayName(model) + (model.enabled ? "" : " (avstängd)") : "Inte tillgänglig";
  return (
    <button type="button" onClick={() => openSettings("admin")}
      className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs text-text-2 hover:bg-surface-2">
      <ArrowRightLeft className="size-4 shrink-0" aria-hidden />
      <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        Gemensam reserv för GPT och Claude
        <span className="font-medium text-text [overflow-wrap:anywhere]">{label}</span>
      </span>
      <ChevronRight className="size-4 shrink-0" aria-hidden />
    </button>
  );
}

function TokenCounts({ row }: { row: Pick<AdminBotUsage, "tokensIn" | "tokensOut"> }) {
  return (
    <span className="flex flex-wrap gap-x-3 text-xs leading-5 text-text-2">
      <span className="inline-flex items-center gap-1"><span className="size-2 rounded-full bg-accent" aria-hidden />{number.format(row.tokensIn)} in</span>
      <span className="inline-flex items-center gap-1"><span className="size-2 rounded-full bg-text-3" aria-hidden />{number.format(row.tokensOut)} ut</span>
    </span>
  );
}

function BotRanking({ bots }: { bots: AdminBotUsage[] }) {
  const [limit, setLimit] = useState(8);
  if (!bots.length) return <p className="rounded-xl border border-dashed border-line p-4 text-sm text-text-2">Inga körningar under den här perioden.</p>;
  const ranked = [...bots].sort((a, b) => tokens(b) - tokens(a) || b.runs - a.runs || a.name.localeCompare(b.name, "sv"));
  const total = bots.reduce((sum, b) => ({
    tokensIn: sum.tokensIn + b.tokensIn, tokensOut: sum.tokensOut + b.tokensOut,
    runs: sum.runs + b.runs, fallbacks: sum.fallbacks + b.fallbacks,
  }), { tokensIn: 0, tokensOut: 0, runs: 0, fallbacks: 0 });
  const largest = Math.max(1, tokens(ranked[0]!));
  return (
    <div className="min-w-0 tabular-nums">
      <dl className="grid grid-cols-2 gap-3 rounded-xl bg-surface-2 p-3 text-xs text-text-2 min-[840px]:grid-cols-[2fr_1fr_1fr]" data-testid="usage-totals">
        <div className="col-span-2 min-w-0 min-[840px]:col-span-1">
          <dt>Tokens totalt</dt>
          <dd className="mt-1 text-lg font-semibold leading-6 tracking-tight text-text [overflow-wrap:anywhere]">{number.format(tokens(total))}</dd>
          <dd><TokenCounts row={total} /></dd>
        </div>
        <div>
          <dt>Körningar</dt>
          <dd className="mt-1 text-lg font-semibold leading-6 tracking-tight text-text">{number.format(total.runs)}</dd>
        </div>
        <div>
          <dt>Reservbyten</dt>
          <dd className="mt-1 text-lg font-semibold leading-6 tracking-tight text-text">{number.format(total.fallbacks)}</dd>
        </div>
      </dl>
      <ol aria-label="Bots med flest tokens först" className="divide-y divide-line">
        {ranked.slice(0, limit).map(bot => (
          <li key={bot.botId} className="space-y-1.5 py-3" data-testid="usage-bot">
            <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
              <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{bot.name}</span>
              <span className="text-[13px] font-semibold">{number.format(tokens(bot))} tokens</span>
            </div>
            <div className="flex h-1.5 overflow-hidden rounded-full bg-surface-2" aria-hidden>
              <span className="bg-accent" style={{ width: bot.tokensIn / largest * 100 + "%" }} />
              <span className="bg-text-3" style={{ width: bot.tokensOut / largest * 100 + "%" }} />
            </div>
            <div className="flex flex-wrap justify-between gap-x-2 text-xs leading-5 text-text-2">
              <TokenCounts row={bot} />
              <span>{number.format(bot.runs)} {bot.runs === 1 ? "körning" : "körningar"} · {number.format(bot.fallbacks)} {bot.fallbacks === 1 ? "reservbyte" : "reservbyten"}</span>
            </div>
          </li>
        ))}
      </ol>
      {limit < ranked.length && (
        <Button className="w-full" onClick={() => setLimit(count => count + 8)}>Visa fler bots ({ranked.length - limit} kvar)</Button>
      )}
    </div>
  );
}

function BotUsage() {
  const { me } = useShell();
  const [period, setPeriod] = useState<keyof typeof periods>("1");
  const days: UsageDays = periods[period];
  const usage = useQuery({
    queryKey: ["admin", "usage", me.id, days],
    queryFn: () => api.admin.usage(days),
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: false,
  });
  return (
    <section aria-labelledby="usage-bots-heading" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 id="usage-bots-heading" className="text-sm font-semibold">Användning per bot</h3>
          {usage.data && <p className="text-xs leading-5 text-text-3">Från {date.format(Date.parse(usage.data.since))} till nu · svensk tid</p>}
        </div>
        <Segmented<keyof typeof periods> label="Period för bots" value={period} onChange={setPeriod}
          options={[{ value: "1", label: "Idag" }, { value: "7", label: "7 dagar" }, { value: "30", label: "30 dagar" }]}
          className="max-sm:w-full max-sm:[&>button]:h-10 max-sm:[&>button]:flex-1" />
      </div>
      {usage.isPending ? <Spinner label="Hämtar användning" /> : usage.isError ? (
        <div className="flex flex-wrap items-center gap-2 text-sm text-text-2">
          <p role="alert">Det gick inte att hämta användningen.</p>
          <Button size="sm" onClick={() => void usage.refetch()}>Försök igen</Button>
        </div>
      ) : <BotRanking key={days} bots={usage.data.bots} />}
    </section>
  );
}

export function UsageSection() {
  const models = useQuery({ queryKey: qk.admin.models, queryFn: api.admin.models });
  const chat = models.data?.models.filter(m => m.purpose === "chat") ?? [];
  return (
    <div className="space-y-4" data-testid="usage-section">
      <div>
        <ModelStatus models={chat} showQuota />
        <Reserve models={chat} loading={models.isPending} />
      </div>
      <BotUsage />
    </div>
  );
}
