"use client";

import { modelDisplayName, QUOTA_REVIEW_HOURS, type Model, type ModelQuotaPlan } from "@redaktionen/shared";
import { useQuery } from "@tanstack/react-query";
import { Clock3 } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type ModelQuota } from "@/lib/api";
import { Spinner } from "../ui/spinner";

const cooldownTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Stockholm", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit",
});
const visibleTime = () => typeof document !== "undefined" && !document.hidden ? Date.now() : null;
const QUOTA_MAX_AGE = 40 * 60_000;
const quotaReset = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Stockholm", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
});
const percent = new Intl.NumberFormat("sv-SE", { maximumFractionDigits: 2 });

function QuotaCell({ value, now }: { value: ModelQuota["accounts"][number]["week"]; now: number }) {
  if (!value || !Number.isFinite(value.remaining) || value.remaining < 0 || value.remaining > 100) {
    return <td className="py-2 pl-3 align-top text-text-3">Okänt</td>;
  }
  const reset = value.resetAt ? Date.parse(value.resetAt) : null;
  if (reset !== null && !(reset > now)) return <td className="py-2 pl-3 align-top text-text-3">Inväntar ny mätning</td>;
  return (
    <td className="py-2 pl-3 align-top tabular-nums">
      <span className={value.remaining === 0 ? "font-medium text-attention" : "font-medium text-text"}>
        {percent.format(value.remaining)} %
      </span>
      <div aria-hidden className="my-1 h-1.5 overflow-hidden rounded-full bg-surface-3">
        <div className={value.remaining <= 10 ? "h-full rounded-full bg-attention" : "h-full rounded-full bg-ok"}
          style={{ width: value.remaining + "%" }} />
      </div>
      {reset !== null && value.resetAt && <time dateTime={value.resetAt} className="text-[11px] leading-4 text-text-3">
        <span className="sr-only">Planerad återställning </span>{quotaReset.format(reset)}
      </time>}
    </td>
  );
}

function QuotaSummary({ quota, now }: { quota: ModelQuota; now: number }) {
  const stale = now - Date.parse(quota.measuredAt) >= QUOTA_MAX_AGE;
  return (
    <section aria-label="Delad kvot hos CLIProxy" className="mt-2 rounded-xl border border-line p-3 text-xs leading-5 text-text-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <h3 className="text-sm font-semibold text-text">Delad kvot hos CLIProxy</h3>
        <p>Mätt <time dateTime={quota.measuredAt}>{cooldownTime.format(Date.parse(quota.measuredAt))}</time> · svensk tid</p>
      </div>
      {stale ? (
        <p className="mt-1 text-attention">Mätningen är minst 40 minuter gammal. Väntar på nya kvotuppgifter.</p>
      ) : (
        <>
          <table className="mt-2 w-full table-fixed text-left">
            <caption className="sr-only">Andel kvar vid mätningen och planerad återställning</caption>
            <thead>
              <tr>
                <th scope="col" className="w-[30%] pb-1 font-medium">Konto</th>
                <th scope="col" className="pb-1 pl-3 font-medium">5 timmar</th>
                <th scope="col" className="pb-1 pl-3 font-medium">Vecka</th>
              </tr>
            </thead>
            <tbody>
              {quota.accounts.map(a => (
                <tr key={a.provider + a.slot} className="border-t border-line">
                  <th scope="row" className="py-2 align-top font-medium text-text">
                    <span className="inline-flex items-center gap-2">
                      <span className={`hidden size-2 rounded-full min-[840px]:block ${a.provider === "codex" ? "bg-teal-500" : "bg-orange-400"}`} aria-hidden />
                      {a.provider === "codex" ? "Codex" : "Claude"} {a.slot}
                    </span>
                  </th>
                  <QuotaCell value={a.fiveHour} now={now} />
                  <QuotaCell value={a.week} now={now} />
                </tr>
              ))}
            </tbody>
          </table>
          <p>Andel kvar vid mätningen. Tiderna under staplarna visar planerad återställning.</p>
        </>
      )}
    </section>
  );
}

const reviewTime = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm", hour: "2-digit", minute: "2-digit" });
const quotaText: Record<ModelQuotaPlan["reason"], string> = {
  normal: "Ordinarie modellval gäller.",
  week: "Claude tar nya bakgrundsjobb för att spara GPT:s veckokvot.",
  protect: "Högst 10 % av GPT:s veckokvot återstår. Claude tar även frågor mellan botar.",
  fiveHour: "Claude tar nya bakgrundsjobb tills GPT:s femtimmarskvot fylls på eller planen ändras.",
  reserve: "Claude har också lite utrymme. Ordinarie modellval gäller.",
  unknown: "Aktuella kvoter saknas. Ordinarie modellval gäller.",
};

function QuotaPlan({ plan, now }: { plan: ModelQuotaPlan; now: number }) {
  const next = new Date(plan.nextCheckAt);
  if (!(next.getTime() > now)) return null;
  return (
    <details className="mt-2 min-w-0 text-xs leading-5 text-text-2">
      <summary className="cursor-pointer rounded-lg px-2 py-1 hover:bg-surface-2">
        <span className="font-medium text-text">{quotaText[plan.reason]}</span>{" "}
        Nästa kontroll kl. <time dateTime={plan.nextCheckAt}>{reviewTime.format(next)}</time>
      </summary>
      <p className="px-2 py-1">
        Avstämning kl. {QUOTA_REVIEW_HOURS.map(h => String(h).padStart(2, "0")).join(", ")} svensk tid.
        {" "}Senast {cooldownTime.format(new Date(plan.checkedAt))}. Gäller botar med GPT och egen Claude-reserv hos samma CLIProxy.
        {" "}Direktchattar, viktiga uppdrag och låsta modeller behåller sina vanliga val. Reserven kan fortfarande ta över vid fel.
      </p>
    </details>
  );
}

export function ModelStatus({ models, showQuota = false }: { models: Model[]; showQuota?: boolean }) {
  const [now, setNow] = useState(visibleTime);
  useEffect(() => {
    const refresh = () => setNow(visibleTime());
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, []);
  const { data, dataUpdatedAt, isPending } = useQuery({
    queryKey: ["admin", "model-cooldowns"],
    // An unavailable status is not a reason to show stale warnings or retry on every tab switch.
    queryFn: () => api.admin.modelCooldowns().catch(() => null),
    enabled: now !== null,
    staleTime: 30_000,
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
    refetchOnReconnect: false,
    retry: false,
  });
  const time = Math.max(now ?? 0, dataUpdatedAt);
  const active = (data?.cooldowns ?? []).flatMap(({ modelId, until }) => {
    const end = Date.parse(until);
    const model = models.find(m => m.id === modelId);
    return model && now !== null && end > time ? [{ model, until, end }] : [];
  }).sort((a, b) => a.end - b.end);
  const measured = showQuota && data?.quota ? Date.parse(data.quota.measuredAt) : NaN;
  const quota = now !== null && data?.quota?.accounts.length && measured <= time + 60_000 ? data.quota : null;
  // Hide expired windows and stale measurements locally, even between polls.
  let next = active[0]?.end ?? Infinity;
  if (quota && measured + QUOTA_MAX_AGE > time) {
    next = Math.min(next, measured + QUOTA_MAX_AGE);
    for (const account of quota.accounts) {
      for (const period of [account.fiveHour, account.week]) {
        const reset = period?.resetAt && Date.parse(period.resetAt);
        if (reset && reset > time) next = Math.min(next, reset);
      }
    }
  }
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => setNow(visibleTime()), Math.min(2_147_483_647, Math.max(1, next - Date.now())));
    return () => clearTimeout(timer);
  }, [next, now]);
  return (
    <>
      {active.length > 0 && (
        <div role="status" data-testid="model-cooldowns" className="mt-2 flex gap-2 rounded-lg bg-surface-2 p-3 text-xs leading-5 text-text-2">
          <Clock3 className="mt-0.5 size-4 shrink-0" aria-hidden />
          <div className="min-w-0">
            <p className="font-medium text-text">Tillfällig spärr · Nytt försök tidigast</p>
            <ul className="mt-1 space-y-1">
              {active.map(({ model, until, end }) => (
                <li key={model.id} className="flex flex-wrap justify-between gap-x-2">
                  <span className="font-medium text-text [overflow-wrap:anywhere]">{modelDisplayName(model)}</span>
                  <time dateTime={until} className="tabular-nums">{cooldownTime.format(end)}</time>
                </li>
              ))}
            </ul>
            <p className="mt-1">Tiderna visas i svensk tid. En reserv kan ta över om botens reservval och modellås tillåter det.</p>
          </div>
        </div>
      )}
      {showQuota && now !== null && (isPending ? <Spinner label="Hämtar kvoter" /> : quota ? (
        <QuotaSummary quota={quota} now={time} />
      ) : <p className="text-xs text-text-3">Inga kvotuppgifter från CLIProxy just nu.</p>)}
      {showQuota && now !== null && data?.plan && <QuotaPlan plan={data.plan} now={time} />}
    </>
  );
}
