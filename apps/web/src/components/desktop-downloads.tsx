"use client";

import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Download, Globe, Laptop, Monitor, ShieldAlert } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import type { DesktopFile } from "@/lib/desktop-downloads";
import { safeReturnTo } from "@/lib/return-to";
import { Button } from "./ui/button";
import { Spinner } from "./ui/spinner";
import { StringerMark } from "./ui/stringer-mark";

const platforms = {
  windows: { name: "Windows", format: "EXE · x64", Icon: Monitor },
  "mac-arm64": { name: "Mac med Apple-chip", format: "DMG · arm64", Icon: Laptop },
  "mac-x64": { name: "Mac med Intel", format: "DMG · x64", Icon: Laptop },
};

type Release = { version: string; preview: true; files: DesktopFile[] };
const fileSize = new Intl.NumberFormat("sv-SE", { maximumFractionDigits: 1 });

async function readRelease({ signal }: { signal: AbortSignal }): Promise<Release> {
  const response = await fetch("/desktop/version", {
    cache: "no-store", credentials: "omit", redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
  });
  if (!response.ok) throw new Error("Nedladdningen är inte tillgänglig.");
  const release: Release = await response.json();
  if (typeof release.version !== "string" || !release.preview || !Array.isArray(release.files)) {
    throw new Error("Okänd version.");
  }
  // The server determines which assets are published and builds their URLs.
  const files = release.files.filter((file) => file && Object.hasOwn(platforms, file.platform)
    && file.size > 0 && file.url?.startsWith("https://github.com/"));
  return { ...release, files };
}

export function DesktopDownloads() {
  const params = useSearchParams();
  const returnTo = safeReturnTo(params.get("returnTo"));
  // The sign-in page immediately resumes the original view if there's already a session.
  const web = returnTo === "/" ? "/logga-in" : "/logga-in?" + new URLSearchParams({ returnTo });
  const release = useQuery({
    queryKey: ["desktop-release"], queryFn: readRelease, retry: false, networkMode: "always", gcTime: 0,
  });
  const files = release.data?.files;
  return (
    <div className="w-full max-w-[448px] rounded-[22px] border border-line bg-surface px-5 py-6 shadow-[0_20px_65px_-12px_rgba(0,0,0,0.5)] sm:px-8 sm:py-8 dark:border-white/15">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-2 text-xl font-bold tracking-tight">
          <StringerMark size={30} />Stringer
        </div>
        <span className="rounded-full bg-attention-soft px-2.5 py-1 text-[12px] font-medium text-attention">
          Testversion {release.data?.version}
        </span>
      </div>
      <h1 className="mt-5 text-[22px] leading-tight font-bold tracking-[-0.035em] sm:text-[26px]">Ladda ner till desktop</h1>
      {release.isFetching ? (
        <p role="status" className="my-7 flex items-center justify-center gap-2 text-sm text-text-2">
          <Spinner /> Hämtar nedladdningar …
        </p>
      ) : release.isError || !files?.length ? (
        <div className="my-5 rounded-xl bg-surface-2 p-4 text-sm">
          <p role={release.isError ? "alert" : "status"}>
            {release.isError ? "Kunde inte hämta nedladdningarna." : "Nedladdningen är inte klar än."} Du kan använda Stringer i webbläsaren så länge.
          </p>
          <Button className="mt-3 min-h-11" onClick={() => void release.refetch()}>Försök igen</Button>
        </div>
      ) : (
        <>
          <p className="mt-1.5 text-sm text-text-2">Samma bots och chattar som på webben.</p>
          <ul aria-label="Nedladdningar" className="mt-5 space-y-2">
            {files.map((file) => {
              const { name, format, Icon } = platforms[file.platform];
              return (
                <li key={file.platform}>
                  <a href={file.url} rel="noreferrer" aria-describedby="preview-notice"
                    className="group flex min-h-14 items-center gap-3 rounded-xl border border-line-strong px-3 py-2 transition-colors hover:border-accent hover:bg-accent-soft sm:px-4">
                    <Icon className="size-5 shrink-0 text-text-2" aria-hidden />
                    <span className="flex-1">
                      <span className="block text-sm font-semibold"><span className="sr-only">Ladda ner för </span>{name}</span>
                      <span className="block text-xs text-text-2">{format} · {fileSize.format(file.size / 1_000_000)} MB</span>
                    </span>
                    <Download className="size-[18px] shrink-0 text-accent-text" aria-hidden />
                  </a>
                </li>
              );
            })}
          </ul>
          {files.some((file) => file.platform !== "windows") && (
            <details className="group text-[13px] text-text-2">
              <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1 font-medium hover:text-text">
                Vilken Mac har jag?
                <ChevronDown className="size-4 group-open:rotate-180" aria-hidden />
              </summary>
              <p className="pb-3">Välj <strong>Om den här datorn</strong> i Apple-menyn. Står det Apple vid Chip väljer du Apple-chip. Står det Intel vid Processor väljer du Intel.</p>
            </details>
          )}
          <div className="mt-2 flex items-start gap-2 rounded-xl bg-attention-soft px-3 py-2.5 text-[13px] leading-5">
            <ShieldAlert className="mt-0.5 size-4 shrink-0 text-attention" aria-hidden />
            <p id="preview-notice">Testversionen saknar verifierad utgivarsignatur. Om datorn varnar eller blockerar appen, fortsätt i webbläsaren.</p>
          </div>
        </>
      )}
      <Link href={web} prefetch={false}
        className="mt-4 flex min-h-12 items-center justify-center gap-2 rounded-xl bg-surface-2 px-2 text-center text-sm font-semibold hover:bg-surface-3">
        <Globe className="size-[17px] shrink-0" aria-hidden />
        Fortsätt i webbläsaren
      </Link>
    </div>
  );
}
