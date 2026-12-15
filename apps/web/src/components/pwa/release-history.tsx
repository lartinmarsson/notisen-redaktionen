"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowDownToLine } from "lucide-react";
import { isRelease, type Release } from "@/lib/release";
import { newerPackage, type DesktopStatus } from "@/lib/desktop-updates";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { Spinner } from "../ui/spinner";

const date = new Intl.DateTimeFormat("sv-SE", { dateStyle: "long", timeZone: "UTC" });

async function readHistory({ signal }: { signal: AbortSignal }): Promise<Release[]> {
  const response = await fetch("/version/history", {
    cache: "no-store", credentials: "omit", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  });
  if (!response.ok) throw new Error("Versionshistoriken är inte tillgänglig");
  const { releases } = await response.json();
  if (!Array.isArray(releases) || !releases.length || !releases.every(isRelease)) {
    throw new Error("Versionshistoriken kunde inte läsas");
  }
  return releases;
}

export function ReleaseHistory({ build, open, onOpenChange, desktop, update }: {
  build?: string; open: boolean; onOpenChange: (open: boolean) => void;
  desktop?: DesktopStatus;
  update?: { label: string; action: React.ReactNode; message: string | null };
}) {
  const history = useQuery({
    queryKey: ["stringer-history", build], queryFn: readHistory, enabled: open && !!build,
    staleTime: 60_000, gcTime: 120_000, retry: false, networkMode: "always",
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Nytt i Stringer" width="max-w-[530px]" blockUpdate={false}>
      {update && <div className="mb-4 rounded-xl border border-line bg-surface-2 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[13px] font-semibold">{update.label}</span>
          {update.action}
        </div>
        {update.message && <p role="status" className="mt-2 text-[13px] text-attention">{update.message}</p>}
      </div>}
      {desktop?.installed && <p className="mb-3 text-xs text-text-3">Installerad datorapp · {desktop.installed}</p>}
      {history.isPending && <Spinner label="Hämtar ändringar" />}
      {history.isError && <div role="alert" className="space-y-3 text-sm">
        <p>Det gick inte att hämta ändringarna.</p>
        <Button onClick={() => void history.refetch()}>Försök igen</Button>
      </div>}
      <ol className="divide-y divide-line">
        {history.data?.map((release, index) => (
          <li key={release.version} className="py-5 first:pt-1 last:pb-0">
            <div className="flex flex-wrap items-center gap-2 text-xs text-text-3">
              <span className={`rounded-md px-2 py-1 font-semibold ${index ? "bg-surface-2" : "bg-accent-soft text-accent-text"}`}>
                Version {release.version}
              </span>
              <time dateTime={release.date}>{date.format(new Date(release.date))}</time>
            </div>
            <h3 className="mt-2 text-[15px] leading-5 font-semibold">{release.title}</h3>
            <ul className="mt-2 list-disc space-y-1.5 pl-4 text-[13.5px] leading-5 text-text-2 marker:text-text-3">
              {release.changes.map((change) => <li key={change}>{change}</li>)}
            </ul>
            {index === 0 && (!desktop || (!desktop.signed && (!desktop.installed || newerPackage(release.desktopVersion, desktop.installed)))) && (
              <>
              {desktop && <p className="mt-3 text-[13px] leading-5 text-text-2">
                Arbetsytan uppdateras vid omstart. Själva datorappen är en testversion och installeras separat.
              </p>}
              <a className="mt-3 inline-flex items-center gap-1.5 text-[13px] font-medium text-accent-text hover:underline"
                target="_blank" rel="noopener noreferrer" href="/desktop">
                <ArrowDownToLine className="size-4" aria-hidden /> {desktop ? "Hämta datorappen" : "Datorappen"} · {release.desktopVersion}
              </a>
              </>
            )}
          </li>
        ))}
      </ol>
    </Dialog>
  );
}
